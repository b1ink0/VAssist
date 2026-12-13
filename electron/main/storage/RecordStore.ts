import { claimMedia } from "./sqlite/attachments";
import { ChatConflict } from "../../../src/storage/chat/Conflict";
import { type CatalogSql, sql } from "./sqlite/statements";
import type { RecordRequest } from "../../../src/storage/sqlite/protocol";

export class RecordStore {
  constructor(private readonly db: CatalogSql) {}
  needsCollection = false;
  private prune() {
    if (this.db.prepare(sql.pruneAttachments).run().changes)
      this.needsCollection = true;
    this.db.prepare(sql.resetReleased).run();
  }

  handle(request: RecordRequest) {
    const { db } = this;
    const { table } = request;
    if (table === "chat" && request.action === "put")
      throw Error("Chat writes require a revision");
    switch (request.action) {
      case "history":
        return db
          .prepare(sql.chatPage)
          .all(request.limit, request.offset)
          .map((row) => row.summary);
      case "commit": {
        const receipts: number[] = [];
        db.transaction(() => {
          for (const patch of request.patches) {
            const {
              key,
              operation,
              updated,
              summary,
              payload,
              expected,
              digest,
            } = patch;
            const receipt = db.prepare(sql.chatReceipt).get(key, operation);
            if (receipt) {
              if (receipt.digest !== digest)
                throw Error("Reused chat operation");
              receipts.push(Number(receipt.sequence));
              continue;
            }
            const head = db.prepare(sql.chatHead).get(key)?.revision ?? null;
            if (head !== expected) throw new ChatConflict();
            if (head === null) {
              db.prepare(sql.newChat).run(key, operation, updated, summary);
              db.prepare(sql.putRecord).run("chat", key, payload, null, null);
            } else {
              db.prepare(sql.advanceChat).run(operation, updated, summary, key);
              db.prepare(sql.saveChat).run(payload, key);
            }
            if (!key.startsWith(patch.prefix))
              throw Error("Invalid chat namespace");
            const release = db.prepare(sql.releaseNode);
            if (patch.reset) {
              db.prepare(sql.releaseChat).run(key);
              db.prepare(sql.resetNodes).run(key);
            } else {
              release.run(key, "");
              for (const id of patch.removed) release.run(key, id);
            }
            for (const id of patch.removed)
              db.prepare(sql.removeNode).run(key, id);
            const insert = db.prepare(sql.putNode);
            for (const [id, data] of patch.changes) insert.run(key, id, data);
            const seq = db
              .prepare(sql.recordChatCommit)
              .run(key, operation, digest).lastInsertRowid;
            // Recording the receipt publishes pending media in this transaction.
            claimMedia(db, key, "", payload, patch.prefix);
            for (const [id, data] of patch.changes) {
              if (!id) throw Error("Invalid node ID");
              if (!patch.reset) release.run(key, id);
              claimMedia(db, key, id, data, patch.prefix);
            }
            receipts.push(Number(seq));
          }
          this.prune();
        });
        return receipts;
      }
      case "nodes": {
        const head = db.prepare(sql.chatHead).get(request.chat);
        if (head?.revision !== request.revision)
          throw Error("Chat changed during load");
        return scan(db, request.chat, null, request.after, true);
      }
      case "put": {
        const insert = db.prepare(sql.putRecord);
        db.transaction(() => {
          for (const { key, payload, category, expires } of request.rows)
            insert.run(table, key, payload, category, expires);
        });
        return true;
      }
      case "get": {
        const get = db.prepare(sql.getRecord);
        return request.keys.map((key) => get.get(table, key)?.payload ?? null);
      }
      case "scan":
        return scan(db, table, request.category, request.after);
      case "exists":
        return Boolean(db.prepare(sql.hasRecord).get(table, request.key));
      case "remove":
      case "clear": {
        const remove = () => {
          if (request.action === "remove")
            db.prepare(sql.removeRecord).run(table, request.key);
          else db.prepare(sql.clearRecords).run(table);
        };
        if (table === "chat")
          db.transaction(() => {
            remove();
            this.prune();
          });
        else remove();
        return true;
      }
      case "count":
        return table === "files"
          ? db.prepare(sql.countAssets).get()?.n
          : db.prepare(sql.countRecords).get(table)?.n;
      case "expire":
        return db.prepare(sql.expireCache).run(request.now).changes;
      default:
        throw Error("Unknown record operation");
    }
  }
}
function scan(
  db: CatalogSql,
  table: string,
  category: string | null,
  after: string | null,
  nodes = false,
) {
  const args: string[] = [table];
  let query = nodes ? sql.scanNodes : sql.scanRecords;
  if (category !== null) {
    query += sql.inCategory;
    args.push(category);
  }
  if (after !== null) {
    query += sql.afterKey;
    args.push(after);
  }
  const items: string[] = [];
  let total = 0;
  for (const item of db.prepare(query + sql.recordOrder).iterate(...args)) {
    const payload = String(item.payload);
    items.push(payload);
    total += payload.length;
    if (total >= 524288) return { items, next: String(item.key) };
  }
  return { items, next: null };
}
