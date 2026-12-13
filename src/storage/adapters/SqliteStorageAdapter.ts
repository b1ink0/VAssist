/** Structured records share the worker with the asset catalog. */
import { ChatRepository } from "../chat/Repository";
import { encode, decode } from "../sqlite/codec";
import { AssetRepository } from "../files/Repository";
import type { CatalogBridge, Row } from "../sqlite/protocol";
import type {
  StorageAdapterLike,
  StorageTableName,
  StorageRecord,
} from "./types";

function unpack(payload: string) {
  return decode(JSON.parse(payload)) as StorageRecord;
}
function row(key: string, value: unknown, metadata: StorageRecord = {}): Row {
  const now = new Date().toISOString();
  const record = { key, value, createdAt: now, updatedAt: now, ...metadata };
  return {
    key,
    payload: encode(record),
    category: typeof metadata.category === "string" ? metadata.category : null,
    expires: typeof metadata.expiresAt === "string" ? metadata.expiresAt : null,
  };
}
export class SqliteStorageAdapter implements StorageAdapterLike {
  readonly files;
  readonly chats: ChatRepository;
  constructor(private send: CatalogBridge) {
    this.files = new AssetRepository(send);
    this.chats = new ChatRepository(send);
  }
  private async read(table: StorageTableName, keys: string[]) {
    const items = (await this.send({
      op: "records",
      action: "get",
      table,
      keys,
    })) as (string | null)[];
    return Promise.all(
      items.map((item) => {
        if (item === null) return undefined;
        const record = unpack(item);
        return table === "chat" ? this.chats.restore(record, true) : record;
      }),
    );
  }
  async getRecord(table: StorageTableName, key: string) {
    if (table === "files") {
      const value = await this.files.load(key);
      return value === undefined ? undefined : { fileId: key, value };
    }
    return (await this.read(table, [key]))[0];
  }
  async get<T>(table: StorageTableName, key: string) {
    const record = await this.getRecord(table, key);
    return table === "chat" ? record : (record?.value as T | undefined);
  }
  async getMultiple<T>(table: StorageTableName, keys: string[]) {
    const rows =
      table === "files"
        ? await Promise.all(keys.map((key) => this.getRecord(table, key)))
        : await this.read(table, keys);
    return Object.fromEntries(
      keys.map((key, i) => [key, rows[i]?.value as T | undefined]),
    );
  }
  async set<T>(
    table: StorageTableName,
    key: string,
    value: T,
    metadata: StorageRecord = {},
  ) {
    if (table === "chat")
      return this.chats.save(
        [[key, value as StorageRecord]],
        metadata.expectedWriteId as string | null | undefined,
        typeof metadata.prefix === "string" ? metadata.prefix : "",
        metadata.changedNodes as StorageRecord[] | undefined,
      );
    if (table === "files")
      return this.files.save(
        key,
        value,
        typeof metadata.category === "string" ? metadata.category : "general",
      );
    await this.send({
      op: "records",
      action: "put",
      table,
      rows: [row(key, value, metadata)],
    });
    return true;
  }
  async setMultiple<T>(table: StorageTableName, items: Record<string, T>) {
    if (table === "chat")
      return this.chats.save(
        Object.entries(items) as [string, StorageRecord][],
      );
    if (table === "files") throw Error("File writes require a category");
    await this.send({
      op: "records",
      action: "put",
      table,
      rows: Object.entries(items).map(([k, v]) => row(k, v)),
    });
    return true;
  }
  async remove(table: StorageTableName, key: string) {
    if (table === "chat") this.chats.forget(key);
    if (table === "files") return this.files.remove(key);
    await this.send({ op: "records", action: "remove", table, key });
    return true;
  }
  async exists(table: StorageTableName, key: string) {
    if (table === "files") return this.files.exists(key);
    return Boolean(
      await this.send({ op: "records", action: "exists", table, key }),
    );
  }
  async clear(table: StorageTableName) {
    if (table === "chat") this.chats.forget();
    if (table === "files") return this.files.clear();
    await this.send({ op: "records", action: "clear", table });
    return true;
  }
  async query(table: StorageTableName, filter: StorageRecord) {
    const category =
      typeof filter.category === "string" ? filter.category : null;
    if (typeof filter.key === "string") {
      const record = await this.getRecord(table, filter.key);
      return record ? [record] : [];
    }
    if (table === "files") {
      const items =
        category === null
          ? await this.files.getAll()
          : await this.files.getByCategory(category);
      return Object.entries(items).map(([fileId, value]) => ({
        fileId,
        value,
        category,
      }));
    }
    const records: StorageRecord[] = [];
    let after: string | null = null;
    for (;;) {
      const page = (await this.send({
        op: "records",
        action: "scan",
        table,
        category,
        after,
      })) as { items: string[]; next: string | null };
      for (const payload of page.items) {
        const record = unpack(payload);
        if (table === "chat") await this.chats.restore(record, false);
        if (Object.entries(filter).every(([k, v]) => record[k] === v))
          records.push(record);
      }
      if (page.next === null) return records;
      after = page.next;
    }
  }
  getAll(table: StorageTableName) {
    return this.query(table, {});
  }
  async count(table: StorageTableName) {
    return Number(await this.send({ op: "records", action: "count", table }));
  }
  async cleanupExpiredCache() {
    return Number(
      await this.send({
        op: "records",
        action: "expire",
        table: "cache",
        now: new Date().toISOString(),
      }),
    );
  }
  async getStats() {
    const tables: StorageTableName[] = [
      "chat",
      "files",
      "config",
      "settings",
      "cache",
      "sessions",
      "data",
    ];
    return Object.fromEntries(
      await Promise.all(
        tables.map(async (table) => [table, await this.count(table)]),
      ),
    );
  }
}
