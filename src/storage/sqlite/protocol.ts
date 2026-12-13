/** Wire contract shared by the renderer, preload and storage workers. */
import type { StorageTableName } from "../adapters/types";
import type { AssetRole } from "../files/components";
export type AttachmentWrite = { chat: string; operation: string };
export type ChatPatch = {
  prefix: string;
  key: string;
  expected: string | null;
  operation: string;
  updated: string;
  summary: string;
  payload: string;
  reset: boolean;
  changes: [string, string][];
  removed: string[];
  digest: string;
};
export type ChatAction =
  | { action: "commit"; patches: ChatPatch[] }
  | { action: "nodes"; chat: string; revision: string; after: string | null }
  | { action: "history"; limit: number; offset: number };

export type Row = {
  key: string;
  payload: string;
  category: string | null;
  expires: string | null;
};
export type RecordRequest = { op: "records"; table: StorageTableName } & (
  | ChatAction
  | { action: "put"; rows: Row[] }
  | { action: "get"; keys: string[] }
  | { action: "scan"; category: string | null; after: string | null }
  | { action: "remove" | "exists"; key: string }
  | { action: "clear" | "count" }
  | { action: "expire"; now: string }
);

export const chunkSize = 512 * 1024;
export type CatalogRequest =
  | RecordRequest
  | { op: "list"; kind?: string | undefined; id?: string | undefined }
  | {
      op: "read";
      reader: string;
      id: string;
      role: AssetRole;
      hash: string;
      size: number;
      offset: number;
    }
  | {
      op: "write";
      token: string;
      offset: number;
      mime: string;
      role: AssetRole;
      size: number;
    }
  | {
      op: "save";
      attachment?: AttachmentWrite;
      token: string;
      id: string;
      kind: string;
      metadata: string;
      roles: AssetRole[];
    }
  | { op: "release"; reader: string }
  | { op: "abort"; token: string }
  | { op: "remove"; id: string }
  | { op: "clear" };
export type CatalogBridge = (
  request: CatalogRequest,
  bytes?: ArrayBuffer,
) => Promise<unknown>;
