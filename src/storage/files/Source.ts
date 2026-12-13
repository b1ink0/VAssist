/** Read-only access within one owner. A transport must authorize the asset ID before forwarding reads. */
import type { AssetComponent, AssetEntry } from "./components";
import { chunkSize, type CatalogBridge } from "../sqlite/protocol";

export interface AssetSource {
  describe(id: string): Promise<AssetEntry | undefined>;
  read(
    id: string,
    component: Readonly<AssetComponent>,
    signal?: AbortSignal,
  ): AsyncIterable<ArrayBuffer>;
}

export class CatalogSource implements AssetSource {
  constructor(private readonly send: CatalogBridge) {}
  async list(kind?: string, id?: string) {
    return (await this.send({ op: "list", kind, id })) as AssetEntry[];
  }
  async describe(id: string) {
    return (await this.list(undefined, id))[0];
  }
  // Each pull issues one bounded read. A changed component invalidates the pinned hash.
  async *read(
    id: string,
    { role, hash, size }: Readonly<AssetComponent>,
    signal?: AbortSignal,
  ) {
    if (!Number.isSafeInteger(size) || size <= 0)
      throw Error("Invalid asset size");
    const reader = crypto.randomUUID();
    let offset = 0;
    try {
      while (offset < size) {
        signal?.throwIfAborted();
        const bytes = await this.send({
          op: "read",
          reader,
          id,
          role,
          hash,
          size,
          offset,
        });
        if (
          !(bytes instanceof ArrayBuffer) ||
          bytes.byteLength !== Math.min(chunkSize, size - offset)
        )
          throw Error("Incomplete asset");
        offset += bytes.byteLength;
        signal?.throwIfAborted();
        yield bytes;
      }
    } finally {
      if (offset < size)
        await this.send({ op: "release", reader }).catch(() => {});
    }
  }
}
