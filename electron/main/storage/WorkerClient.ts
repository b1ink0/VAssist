import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { CatalogBridge } from "../../../src/storage/sqlite/protocol";

export class WorkerClient {
  constructor(
    private readonly directory: string,
    private readonly entry: string,
  ) {}
  // A replacement worker must preserve in-flight saves from this app session.
  private readonly session = randomUUID();
  private worker: Worker | undefined;
  private next = 0;
  private closing?: Promise<void>;

  close(): Promise<void> {
    const worker = this.worker;
    return (this.closing ??= new Promise<void>((resolve, reject) => {
      if (!worker) return resolve();
      worker.ref();
      worker.once("exit", (code) => {
        if (code === 0) resolve();
        else reject(Error("Storage worker exited with code " + code));
      });
      worker.postMessage({ close: true });
    }));
  }
  private readonly pending = new Map<
    number,
    { resolve: (data: unknown) => void; reject: (e: Error) => void }
  >();
  readonly send: CatalogBridge = (request, bytes) =>
    new Promise((resolve, reject) => {
      if (this.closing) return reject(Error("Catalog closed"));
      if (!this.worker) {
        const current = new Worker(this.entry, {
          workerData: { directory: this.directory, session: this.session },
        });
        this.worker = current;
        current.on("message", ({ id, error, result }) => {
          const call = this.pending.get(id);
          this.pending.delete(id);
          if (error) call?.reject(Error("Catalog operation failed"));
          else call?.resolve(result);
        });
        current.on("error", (error) =>
          console.error("Storage worker failed", error),
        );
        current.once("exit", () => {
          this.worker = undefined;
          for (const call of this.pending.values())
            call.reject(Error("Storage worker stopped"));
          this.pending.clear();
        });
        current.unref();
      }
      const id = ++this.next;
      this.worker.postMessage({ id, request, bytes }, bytes ? [bytes] : []);
      this.pending.set(id, { resolve, reject });
    });
}
