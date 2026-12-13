import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateDatabase } from "../../electron/main/storage/sqlite/migrate";
import { CatalogSql, sql } from "../../electron/main/storage/sqlite/statements";
import { RecordStore } from "../../electron/main/storage/RecordStore";
import { SqliteStorageAdapter } from "../../src/storage/adapters/SqliteStorageAdapter";
import migrations from "../../src/storage/sqlite/migrations.json" with { type: "json" };

test("catalog upgrade rolls back malformed branches, preserves siblings and rejects drift", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  for (const stmt of migrations.catalog[0]!.statements) db.exec(stmt);
  db.exec("PRAGMA user_version=1");
  const snapshot = (child: number) =>
    JSON.stringify({
      chatId: "a",
      metadata: { writeId: "before" },
      title: "Branch",
      updatedAt: "2026-01-01",
      chatService: {
        activePath: ["root", "b"],
        tree: [
          { id: "root", branches: [1, child] },
          { id: "a", branches: [] },
          { id: "b", imageFileIds: ["photo"], branches: [] },
        ],
      },
    });
  db.prepare(sql.putRecord).run("chat", "a", snapshot(99), null, null);
  assert.throws(() => migrateDatabase(db, "catalog"), /branch/);
  assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 1);
  assert.equal(
    db.prepare(sql.getRecord).get("chat", "a")?.payload,
    snapshot(99),
  );
  assert.equal(db.prepare(sql.tables).all().length, 3);
  db.prepare(sql.saveChat).run(snapshot(2), "a");
  db.prepare(sql.insertAsset).run("photo", "image", "{}");
  migrateDatabase(db, "catalog");
  migrateDatabase(db, "catalog");
  const records = new RecordStore(new CatalogSql(db));
  const adapter = new SqliteStorageAdapter(async (request) => {
    if (request.op !== "records") throw Error("Unexpected operation");
    return records.handle(request);
  });
  const chat = await adapter.getRecord("chat", "a");
  assert.deepEqual(chat?.chatService, {
    activePath: ["root", "b"],
    tree: {
      id: "root",
      branches: [
        { id: "a", branches: [] },
        { id: "b", imageFileIds: ["photo"], branches: [] },
      ],
    },
  });
  assert.equal((await adapter.chats.history(1, 0))[0]?.title, "Branch");
  await adapter.remove("chat", "a");
  assert.equal(db.prepare(sql.countAssets).get()?.n, 0);
  db.exec("UPDATE schema_migrations SET checksum='wrong' WHERE version=1");
  assert.throws(
    () => migrateDatabase(db, "catalog"),
    /Changed SQLite migration/,
  );
  db.exec("PRAGMA user_version=99999");
  assert.throws(() => migrateDatabase(db, "catalog"), /Unsupported/);
});
