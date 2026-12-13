import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, lstatSync } from "node:fs";
import { open, link, lstat, readdir, unlink, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chunkSize } from "../../../src/storage/sqlite/protocol";
import type { AssetComponent } from "../../../src/storage/files/components";
/** Only hashes ever become filenames. The caller supplies a private, profile-owned directory. */
export class ObjectStore {
  constructor(private readonly root: string) {
    mkdirSync(root, { recursive: true });
    if (!lstatSync(root).isDirectory()) throw Error("Invalid asset directory");
  }

  private path(hash: string) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw Error("Invalid asset key");
    return join(this.root, hash);
  }

  private async verify(path: string, hash: string, size: number) {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== size) throw Error("Invalid asset file");
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(path)) digest.update(chunk);
    if (digest.digest("hex") !== hash) throw Error("Asset checksum mismatch");
  }

  async chunk(hash: string, offset: number, size: number) {
    const path = this.path(hash);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== size) throw Error("Invalid asset file");
    const handle = await open(path);
    try {
      const bytes = new ArrayBuffer(Math.min(chunkSize, size - offset));
      const result = await handle.read(
        new Uint8Array(bytes),
        0,
        bytes.byteLength,
        offset,
      );
      if (result.bytesRead !== bytes.byteLength) throw Error("Short file read");
      return bytes;
    } finally {
      await handle.close();
    }
  }
  async publish(temp: string, hash: string, size: number) {
    await this.verify(temp, hash, size);
    const path = this.path(hash);
    try {
      await link(temp, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await this.verify(path, hash, size);
    }
  }
  async open({ hash, size, mime }: AssetComponent) {
    const path = this.path(hash);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== size) throw Error("Invalid asset file");
    const bytes = await readFile(path);
    if (createHash("sha256").update(bytes).digest("hex") !== hash)
      throw Error("Asset checksum mismatch");
    return new Blob([bytes], { type: mime });
  }

  async reclaim(referenced: Set<string>) {
    for (const name of await readdir(this.root)) {
      if (
        !(
          /^[a-f0-9]{64}$/.test(name) ||
          /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.part$/.test(name)
        ) ||
        referenced.has(name)
      )
        continue;
      const path = join(this.root, name);
      if ((await lstat(path)).isFile()) await unlink(path);
    }
  }
}
