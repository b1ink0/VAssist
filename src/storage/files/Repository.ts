/** Catalogs publish a record only after all its immutable files are complete. */
import { CatalogSource } from "./Source";
import {
  chunkSize,
  type AttachmentWrite,
  type CatalogBridge,
} from "../sqlite/protocol";
import { splitAsset, type AssetEntry } from "./components";

export class AssetRepository {
  readonly source: CatalogSource;
  constructor(private readonly send: CatalogBridge) {
    this.source = new CatalogSource(send);
  }
  private async hydrate({ id, fields, components }: AssetEntry) {
    for (const component of components) {
      const parts: Blob[] = [];
      for await (const bytes of this.source.read(id, component))
        parts.push(new Blob([bytes]));
      fields[component.role] = new Blob(parts, { type: component.mime });
    }
    return fields;
  }
  private async all(kind?: string) {
    const result: Record<string, unknown> = Object.create(null);
    for (const entry of await this.source.list(kind))
      result[entry.id] = await this.hydrate(entry);
    return result;
  }
  async save(
    id: string,
    value: unknown,
    kind = "general",
    attachment?: AttachmentWrite,
  ) {
    const { metadata, files } = splitAsset(
      kind,
      value as Record<string, unknown>,
    );
    const token = crypto.randomUUID();
    try {
      for (const [role, blob] of files) {
        for (let offset = 0; offset < blob.size; offset += chunkSize) {
          await this.send(
            {
              op: "write",
              token,
              role,
              offset,
              size: blob.size,
              mime: blob.type,
            },
            await blob.slice(offset, offset + chunkSize).arrayBuffer(),
          );
        }
      }
      await this.send({
        op: "save",
        ...(attachment ? { attachment } : {}),
        id,
        kind,
        metadata,
        token,
        roles: [...files.keys()],
      });
      return true;
    } catch (error) {
      await this.send({ op: "abort", token }).catch(() => {});
      throw error;
    }
  }
  async load(id: string) {
    const entry = await this.source.describe(id);
    return entry ? this.hydrate(entry) : undefined;
  }
  async exists(id: string) {
    return Boolean(await this.source.describe(id));
  }
  async remove(id: string) {
    await this.send({ op: "remove", id });
    return true;
  }
  async clear() {
    await this.send({ op: "clear" });
    return true;
  }
  getAll() {
    return this.all();
  }
  getByCategory(category: string) {
    return this.all(category);
  }
  async getMetadataByCategory(category: string) {
    return Object.fromEntries(
      (await this.source.list(category)).map(({ id, fields }) => [
        id,
        { fileId: id, category, value: fields },
      ]),
    );
  }
}
