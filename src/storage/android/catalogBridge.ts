/** Android WebMessage binary frames carry a big-endian header length and UTF-8 request. */
import { Requests } from "./Requests";
import type { CatalogBridge } from "../sqlite/protocol";

declare global {
  interface Window {
    VAssistCatalog?: {
      postMessage(message: ArrayBuffer): void;
      addEventListener(
        type: "message",
        listener: (event: MessageEvent<string | ArrayBuffer>) => void,
      ): void;
    };
  }
}

export function androidCatalogBridge(
  port: Window["VAssistCatalog"],
): CatalogBridge {
  if (!port)
    return async () => {
      throw Error("Catalog storage requires an updated Android WebView");
    };
  const requests = new Requests<unknown>(60000, "catalog");
  port.addEventListener("message", ({ data }) => {
    const response =
      typeof data === "string"
        ? JSON.parse(data)
        : { seq: new DataView(data).getUint32(0), result: data.slice(4) };
    requests.settle(response.seq, () => {
      if (response.error) throw Error("Catalog operation failed");
      return response.result;
    });
  });
  return (request, bytes) =>
    requests.send((seq) => {
      const header = new TextEncoder().encode(
        JSON.stringify({ seq, ...request }),
      );
      const frame = new ArrayBuffer(
        4 + header.length + (bytes?.byteLength ?? 0),
      );
      new DataView(frame).setUint32(0, header.length);
      new Uint8Array(frame, 4).set(header);
      if (bytes)
        new Uint8Array(frame, 4 + header.length).set(new Uint8Array(bytes));
      port.postMessage(frame);
    });
}
