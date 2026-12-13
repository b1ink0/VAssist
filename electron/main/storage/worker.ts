import { ChatConflict } from "../../../src/storage/chat/Conflict";
import { parentPort, workerData } from "node:worker_threads";
import { CatalogStore } from "./CatalogStore";
import type { CatalogRequest } from "../../../src/storage/sqlite/protocol";

const catalog = new CatalogStore(workerData.directory, workerData.session);
let queue = catalog
  .collect()
  .catch(() => console.error("Asset cleanup failed"));
let sweep: NodeJS.Timeout | undefined;
function scheduleSweep(delay: number) {
  clearTimeout(sweep);
  sweep = setTimeout(() => {
    sweep = undefined;
    queue = queue
      .then(async () => {
        await catalog.collect();
        if (catalog.hasTransfers) scheduleSweep(125000);
      })
      .catch(() => console.error("Asset cleanup failed"));
  }, delay);
}
parentPort!.on(
  "message",
  (
    message:
      | { close: true }
      | {
          id: number;
          request: CatalogRequest;
          bytes?: ArrayBuffer;
        },
  ) => {
    if ("close" in message) {
      // FIFO delivery puts shutdown behind every accepted catalog operation.
      queue = queue.then(async () => {
        clearTimeout(sweep);
        await catalog.close();
        parentPort!.close();
      });
      return;
    }
    const { id, request, bytes } = message;
    queue = queue
      .then(async () => {
        const result = await catalog.handle(request, bytes);
        parentPort!.postMessage(
          { id, result },
          result instanceof ArrayBuffer ? [result] : [],
        );
      })
      .catch((error) => {
        parentPort!.postMessage(
          error instanceof ChatConflict
            ? { id, result: "conflict" }
            : { id, error: true },
        );
      })
      .finally(() => {
        if (["remove", "clear", "abort", "save"].includes(request.op))
          scheduleSweep(5000);
        else if (catalog.needsCollection && !sweep) scheduleSweep(5000);
        else if (!sweep && catalog.hasTransfers) scheduleSweep(125000);
      });
  },
);
