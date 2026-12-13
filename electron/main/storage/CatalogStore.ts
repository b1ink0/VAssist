import { migrateDatabase } from "./sqlite/migrate";
import { CatalogSql, sql } from "./sqlite/statements";
import { ObjectStore } from "./ObjectStore";
import { RecordStore } from "./RecordStore";
import {
  chunkSize,
  type AttachmentWrite,
  type CatalogRequest,
} from "../../../src/storage/sqlite/protocol";
import { AssetRepository } from "../../../src/storage/files/Repository";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { appendFile, statfs, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type AssetEntry,
  type AssetKind,
  type AssetComponent,
  type AssetRole,
} from "../../../src/storage/files/components";

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

/** One owner per profile. Keep synchronous SQLite work in the host worker. */
export class CatalogStore {
  private readonly records: RecordStore;
  private readonly queries: CatalogSql;
  private readonly db: DatabaseSync;
  private tail: Promise<void> = Promise.resolve();
  private closing = false;

  private readonly files: ObjectStore;
  constructor(
    private readonly directory: string,
    private readonly session: string = randomUUID(),
  ) {
    const objects = join(directory, "objects");
    this.files = new ObjectStore(objects);
    this.db = new DatabaseSync(join(directory, "assets.sqlite"));
    this.queries = new CatalogSql(this.db);
    this.records = new RecordStore(this.queries);
    try {
      this.db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA locking_mode=EXCLUSIVE;
      `);
      migrateDatabase(this.db, "catalog", () => {
        if (readdirSync(objects).length)
          throw Error("Asset catalog recovery required");
      });
      this.queries.prepare(sql.discardPending).run(this.session);
      this.queries.prepare(sql.listAssets + " LIMIT 0").all();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private run<T>(task: () => Promise<T>) {
    if (this.closing) return Promise.reject<T>(Error("Asset catalog closed"));
    const pending = this.tail.then(task);
    this.tail = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }

  save(
    id: string,
    kind: AssetKind,
    value: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    return this.run(async () => {
      if (!id || id.includes("\0")) throw Error("Invalid asset ID");
      const files = new AssetRepository((request, bytes) => {
        if (request.op !== "abort") signal?.throwIfAborted();
        return this.handle(request, bytes);
      });
      await files.save(id, value, kind);
    });
  }
  private readonly activity = new Map<string, number>();
  private readonly uploads = new Map<
    string,
    Map<
      AssetRole,
      {
        path: string;
        size: number;
        mime: string;
        written: number;
        digest: ReturnType<typeof createHash>;
      }
    >
  >();
  private readonly reads = new Map<
    string,
    { touched: number; offset: number; digest: ReturnType<typeof createHash> }
  >();
  private async abort(token: string) {
    const parts = this.uploads.get(token);
    this.uploads.delete(token);
    this.activity.delete(token);
    if (parts)
      for (const part of parts.values())
        await unlink(part.path).catch((error) => {
          // The next sweep retries locked staging files. A committed save stays successful.
          if (!missing(error)) console.warn("Asset staging cleanup deferred");
        });
  }
  async handle(req: CatalogRequest, bytes?: ArrayBuffer) {
    switch (req.op) {
      case "records":
        return this.records.handle(req);
      case "list":
        return this.list(req.kind, req.id);
      case "remove":
        return this.remove(req.id);
      case "clear":
        return this.run(async () => {
          this.queries.prepare(sql.clearAssets).run();
        });
      case "abort":
        return this.abort(req.token);
      case "write": {
        try {
          if (
            !(bytes instanceof ArrayBuffer) ||
            !bytes.byteLength ||
            bytes.byteLength > chunkSize ||
            !Number.isSafeInteger(req.size) ||
            req.offset + bytes.byteLength > req.size
          )
            throw Error("Invalid file chunk");
          const parts = this.uploads.get(req.token) ?? new Map();
          this.uploads.set(req.token, parts);
          this.activity.set(req.token, Date.now());
          let part = parts.get(req.role);
          if (!part) {
            const disk = await statfs(this.directory, { bigint: true });
            if (disk.bavail * disk.bsize < BigInt(req.size))
              throw Error("Insufficient disk space for asset");
            part = {
              path: join(this.directory, "objects", randomUUID() + ".part"),
              size: req.size,
              mime: req.mime,
              written: 0,
              digest: createHash("sha256"),
            };
            parts.set(req.role, part);
          }
          if (part.written !== req.offset || part.size !== req.size)
            throw Error("Out of order asset chunk");
          const data = new Uint8Array(bytes);
          await appendFile(part.path, data, {
            flag: req.offset ? "a" : "wx",
            flush: req.offset + bytes.byteLength === req.size,
          });
          part.digest.update(data);
          part.written += bytes.byteLength;
        } catch (error) {
          await this.abort(req.token);
          throw error;
        }
        return;
      }
      case "save": {
        const parts = this.uploads.get(req.token);
        try {
          const components: AssetComponent[] = [];
          if (
            req.roles.length !== (parts?.size ?? 0) ||
            req.roles.some((role) => !parts?.has(role))
          )
            throw Error("Upload interrupted");
          if (parts)
            for (const [role, part] of parts) {
              if (part.size !== part.written) throw Error("Incomplete asset");
              const hash = part.digest.digest("hex");
              await this.files.publish(part.path, hash, part.size);
              components.push({ role, hash, size: part.size, mime: part.mime });
            }
          if (
            !req.id ||
            req.id.includes("\0") ||
            !req.kind ||
            !JSON.parse(req.metadata)
          )
            throw Error("Invalid asset record");
          this.commit(
            req.id,
            req.kind,
            req.metadata,
            components,
            req.attachment,
          );
        } finally {
          await this.abort(req.token);
        }
        return;
      }
      case "release":
        this.reads.delete(req.reader);
        return;
      case "read": {
        const row = this.queries
          .prepare(sql.componentSize)
          .get(req.id, req.role, req.hash);
        if (!row || row.size !== req.size)
          throw Error("Asset changed during read");
        const size = Number(row.size);
        const key = req.reader;
        const state =
          req.offset === 0
            ? { touched: Date.now(), offset: 0, digest: createHash("sha256") }
            : this.reads.get(key);
        this.reads.delete(key);
        if (!state || state.offset !== req.offset || req.offset >= size)
          throw Error("Invalid read offset");
        const bytes = await this.files.chunk(req.hash, req.offset, size);
        state.digest.update(new Uint8Array(bytes));
        state.offset += bytes.byteLength;
        state.touched = Date.now();
        if (state.offset === size) {
          if (state.digest.digest("hex") !== req.hash)
            throw Error("Asset checksum mismatch");
        } else this.reads.set(key, state);
        return bytes;
      }
      default:
        throw Error("Invalid asset operation");
    }
  }
  private commit(
    id: string,
    kind: string,
    metadata: string,
    components: AssetComponent[],
    attachment?: AttachmentWrite,
  ) {
    this.queries.transaction(() => {
      if (!attachment) this.queries.prepare(sql.replaceAsset).run(id, kind);
      this.queries.prepare(sql.insertAsset).run(id, kind, metadata);
      if (attachment)
        this.queries
          .prepare(sql.stageAttachment)
          .run(id, attachment.chat, attachment.operation, this.session);
      const insert = this.queries.prepare(sql.insertComponent);
      for (const part of components)
        insert.run(id, part.role, part.hash, part.size, part.mime);
    });
  }

  list(kind?: string, idFilter?: string) {
    return this.run(async () => {
      const entries = new Map<string, AssetEntry>();
      const rows = this.queries
        .prepare(
          sql.listAssets +
            (idFilter !== undefined
              ? sql.assetById
              : kind !== undefined
                ? sql.assetsByKind
                : "") +
            sql.assetOrder,
        )
        .all(
          ...(idFilter !== undefined
            ? [idFilter]
            : kind !== undefined
              ? [kind]
              : []),
        );
      for (const row of rows) {
        const id = String(row.id);
        const entry: AssetEntry = entries.get(id) ?? {
          id,
          kind: String(row.kind),
          fields: JSON.parse(String(row.fields)),
          components: [],
        };
        if (row.role !== null)
          entry.components.push({
            role: row.role as AssetRole,
            hash: String(row.hash),
            size: Number(row.size),
            mime: String(row.mime),
          });
        entries.set(id, entry);
      }
      return [...entries.values()];
    });
  }

  open(id: string, role: AssetRole) {
    return this.run(async () => {
      const row = this.queries.prepare(sql.component).get(id, role);
      if (!row) throw Error("Missing asset component");
      return this.files.open({
        role,
        hash: String(row.hash),
        size: Number(row.size),
        mime: String(row.mime),
      });
    });
  }

  remove(id: string) {
    return this.run(
      async () => this.queries.prepare(sql.removeAsset).run(id).changes !== 0,
    );
  }

  get needsCollection() {
    return this.records.needsCollection;
  }
  get hasTransfers() {
    return this.uploads.size > 0 || this.reads.size > 0;
  }
  private async expireTransfers() {
    const cutoff = Date.now() - 120000;
    for (const [id, reader] of this.reads)
      if (reader.touched < cutoff) this.reads.delete(id);
    for (const [token, time] of this.activity)
      if (time < cutoff) await this.abort(token);
  }
  // Run on an idle, exclusively owned profile after imports or recovery.
  collect() {
    return this.run(async () => {
      await this.expireTransfers();
      const rows = this.queries.prepare(sql.referencedHashes).all();
      const keep = new Set(rows.map((row) => String(row.hash)));
      for (const parts of this.uploads.values())
        for (const part of parts.values()) keep.add(basename(part.path));
      await this.files.reclaim(keep);
      this.records.needsCollection = false;
    });
  }

  async close() {
    if (this.closing) return this.tail;
    this.closing = true;
    await this.tail;
    this.db.close();
  }
}
