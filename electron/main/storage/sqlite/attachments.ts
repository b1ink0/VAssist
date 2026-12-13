import type { DatabaseSync } from "node:sqlite";
import { CatalogSql, sql } from "./statements";

// The empty node key owns flat messages. Normal tree nodes have nonempty IDs.
export function claimMedia(
  db: CatalogSql,
  chat: string,
  node: string,
  payload: string,
  prefix?: string,
) {
  if (!payload.includes("FileIds")) return;
  const record = JSON.parse(payload);
  const pending = node
    ? [record]
    : [
        record.messageTree?.tree,
        ...(Array.isArray(record.messages) ? record.messages : []),
      ];
  // Older headers did not persist the embed namespace. Try only prefixes of
  // the chat key and require an exact match on both asset ID and category.
  const prefixes =
    prefix === undefined
      ? [
          "",
          ...Array.from(chat.matchAll(/:/g), (m) => chat.slice(0, m.index + 1)),
        ]
      : [prefix];
  const claim = db.prepare(sql.claimAttachment);
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== "object") continue;
    for (const field of ["imageFileIds", "audioFileIds"]) {
      if (!Array.isArray(item[field])) continue;
      for (const id of item[field]) {
        if (typeof id !== "string" || !id) continue;
        for (const scope of prefixes)
          claim.run(chat, node, scope + id, scope + "image", scope + "audio");
      }
    }
    if (!node && Array.isArray(item.branches))
      for (const child of item.branches) pending.push(child);
  }
}

export function indexExistingMedia(connection: DatabaseSync) {
  const db = new CatalogSql(connection);
  const rows = db.prepare(sql.scanNodes);
  const next = db.prepare(sql.nextChat);
  const get = db.prepare(sql.getRecord);
  let cursor = db.prepare(sql.firstChat).get();
  while (cursor) {
    const key = String(cursor.key);
    claimMedia(db, key, "", String(get.get("chat", key)?.payload));
    for (const row of rows.iterate(key))
      claimMedia(db, key, String(row.key), String(row.payload));
    cursor = next.get(key);
  }
}
