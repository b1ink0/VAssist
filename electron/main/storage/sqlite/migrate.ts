/** Apply only an ordered suffix. SQLite rolls back DDL, data and the journal together. */
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import migrations from "../../../../src/storage/sqlite/migrations.json" with { type: "json" };
import { indexExistingMedia } from "./attachments";
import { sql } from "./statements";

export function migrateDatabase(
  db: DatabaseSync,
  kind: "catalog" | "startup",
  checkEmpty?: () => void,
) {
  const steps = migrations[kind];
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = Number(
      db.prepare("PRAGMA user_version").get()?.user_version,
    );
    if (!Number.isInteger(current) || current < 0 || current > steps.length)
      throw Error("Unsupported SQLite schema version");
    const tables = db
      .prepare(sql.tables)
      .all()
      .map((row) => row.name);
    // Only the original catalog used a version before the journal.
    const adopt =
      kind === "catalog" &&
      current === 1 &&
      !tables.includes("schema_migrations") &&
      tables.join(",") === "assets,components,records";
    if (current === 0) {
      if (
        tables.length &&
        !(kind === "startup" && tables.join(",") === "startup")
      )
        throw Error("Unexpected unversioned database");
      checkEmpty?.();
    }
    db.exec(sql.journalCreate);
    const journal = db.prepare(sql.journalList).all();
    if (!adopt && journal.length !== current)
      throw Error("Incomplete SQLite migration history");
    const log = db.prepare(sql.journalInsert);
    for (const [index, step] of steps.entries()) {
      const version = index + 1;
      const checksum = createHash("sha256")
        .update([step.id, ...step.statements].join("\n"))
        .digest("hex");
      const entry = journal[index];
      if (entry) {
        if (
          entry.version !== version ||
          entry.name !== step.id ||
          entry.checksum !== checksum
        )
          throw Error("Changed SQLite migration: " + step.id);
        continue;
      }
      if (version > current) {
        for (const statement of step.statements) db.exec(statement);
        if (step.id === "002_chat_nodes") migrateChatNodes(db);
        if (step.id === "004_attachment_owners") indexExistingMedia(db);
      }
      log.run(version, step.id, checksum, Date.now());
    }
    if (current !== steps.length) {
      if (db.prepare(sql.foreignKeyCheck).get())
        throw Error("Invalid SQLite references after migration");
      db.exec("PRAGMA user_version=" + steps.length);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Version 1 stored a breadth-first array and forward branch indexes inside each record.
function migrateChatNodes(db: DatabaseSync) {
  const next = db.prepare(sql.nextChat);
  const get = db.prepare(sql.getRecord);
  const insert = db.prepare(sql.putNode);
  const head = db.prepare(sql.newChat);
  const save = db.prepare(sql.saveChat);
  let cursor = db.prepare(sql.firstChat).get();
  while (cursor) {
    const key = String(cursor.key);
    const record = JSON.parse(String(get.get("chat", key)?.payload));
    const service = record.chatService;
    const nodes = service?.tree;
    const metadata = (record.metadata ??= {});
    const revision = (metadata.writeId ??= randomUUID());
    const { chatService: _service, messages: _messages, ...summary } = record;
    head.run(key, revision, record.updatedAt, JSON.stringify(summary));
    if (nodes != null) {
      if (!Array.isArray(nodes) || !nodes.length)
        throw Error("Invalid version 1 chat tree");
      const linked = new Set<number>();
      const ids = new Set<string>();
      for (const [index, node] of nodes.entries()) {
        if (
          typeof node.id !== "string" ||
          !node.id ||
          ids.has(node.id) ||
          (index && !linked.has(index))
        )
          throw Error("Invalid version 1 chat node");
        ids.add(node.id);
        if (node.branches)
          node.branches = node.branches.map((i: number) => {
            if (
              !Number.isInteger(i) ||
              i <= index ||
              i >= nodes.length ||
              linked.has(i)
            )
              throw Error("Invalid version 1 branch");
            linked.add(i);
            return nodes[i].id;
          });
        insert.run(key, node.id, JSON.stringify(node));
      }
      service.tree = nodes[0].id;
      if (service.activePath) service.leaf = service.activePath.at(-1);
      delete service.activePath;
    }
    save.run(JSON.stringify(record), key);
    cursor = next.get(key);
  }
}
