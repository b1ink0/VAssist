/** Chat headers keep the selected leaf. Each node owns its ordered child IDs. */
import { ChatConflict } from "./Conflict";
import type { StorageRecord } from "../adapters/types";
import type { CatalogBridge, ChatPatch } from "../sqlite/protocol";
import { encode, decode } from "../sqlite/codec";

import {
  split,
  digestWrite,
  type Node,
  type Tree,
  type Header,
} from "./Snapshot";
type Base = { revision: string; nodes: Map<string, string> };
function join(header: Header, nodes: Map<string, Node>) {
  const { tree, leaf, ...rest } = header;
  const root = nodes.get(tree!);
  if (!root) throw Error("Missing chat root");
  const seen = new Set<string>();
  const parents = new Map<string, string>();
  const queue = [root];
  for (const node of queue) {
    if (seen.has(node.id)) throw Error("Repeated chat node");
    seen.add(node.id);
    if (node.branches)
      node.branches = (node.branches as unknown as string[]).map((id) => {
        const child = nodes.get(id);
        if (!child) throw Error("Missing chat branch");
        parents.set(id, node.id);
        queue.push(child);
        return child;
      });
  }
  if (seen.size !== nodes.size) throw Error("Unreachable chat branch");
  const service: Tree = { ...rest, tree: root };
  if (leaf) {
    if (!seen.has(leaf)) throw Error("Missing selected chat branch");
    const path: string[] = [];
    for (let id: string | undefined = leaf; id; id = parents.get(id))
      path.push(id);
    service.activePath = path.reverse();
  }
  return service;
}

export class ChatRepository {
  // Bound the extra comparison state to one working conversation per renderer.
  private base: { key: string; value: Base } | undefined;
  constructor(private send: CatalogBridge) {}
  forget(key?: string) {
    if (key === undefined || this.base?.key === key) this.base = undefined;
  }
  async history(limit: number, offset: number) {
    const rows = (await this.send({
      op: "records",
      table: "chat",
      action: "history",
      limit,
      offset,
    })) as string[];
    return rows.map((row) => decode(JSON.parse(row)) as StorageRecord);
  }
  async save(
    items: [string, StorageRecord][],
    expected?: string | null,
    prefix = "",
    changedNodes?: StorageRecord[],
  ) {
    const patches: ChatPatch[] = [];
    let last: typeof this.base;
    let incrementalBase: Map<string, string> | undefined;
    for (const [key, input] of items) {
      const base = this.base?.key === key ? this.base.value : undefined;
      const metadata = (input.metadata ?? {}) as StorageRecord;
      const operation =
        expected !== undefined && typeof metadata.writeId === "string"
          ? metadata.writeId
          : crypto.randomUUID();
      const updated = new Date().toISOString();
      const record = {
        ...input,
        metadata: { ...metadata, writeId: operation },
        chatId: key,
        updatedAt: updated,
      };
      const {
        chatService: _service,
        messages: _messages,
        ...summary
      } = record as StorageRecord;

      const previous = expected === undefined ? null : expected;
      const prior = base?.revision === previous ? base.nodes : undefined;
      const delta = prior && items.length === 1 ? changedNodes : undefined;
      const { nodes, payload } = split(record, delta);
      const changes: [string, string][] = [];
      const removed: string[] = [];
      for (const [id, text] of nodes)
        if (prior?.get(id) !== text) changes.push([id, text]);
      if (prior && !delta)
        for (const id of prior.keys()) if (!nodes.has(id)) removed.push(id);
      const patch = {
        prefix,
        key,
        expected: previous,
        operation,
        updated,
        summary: encode(summary),
        payload,
        reset: !prior,
        changes,
        removed,
      };
      patches.push({ ...patch, digest: await digestWrite(patch) });
      if (delta) incrementalBase = prior;
      last = { key, value: { revision: operation, nodes } };
    }
    const receipt = await this.send({
      op: "records",
      table: "chat",
      action: "commit",
      patches,
    });
    if (receipt === "conflict") {
      this.forget();
      throw new ChatConflict();
    }
    if (!Array.isArray(receipt) || receipt.length !== patches.length)
      throw Error("Missing chat receipt");
    if (last && incrementalBase) {
      for (const [id, text] of last.value.nodes) incrementalBase.set(id, text);
      last.value.nodes = incrementalBase;
    }
    if (last) this.base = last;
    return true;
  }
  async restore(record: StorageRecord, remember: boolean) {
    const key = record.chatId as string;
    const revision = (record.metadata as StorageRecord).writeId as string;
    const header = record.chatService as Header | null;
    const nodes = new Map<string, string>();
    if (header?.tree) {
      const decoded = new Map<string, Node>();
      let after: string | null = null;
      do {
        const page = (await this.send({
          op: "records",
          table: "chat",
          action: "nodes",
          chat: key,
          revision,
          after,
        })) as { items: string[]; next: string | null };
        for (const text of page.items) {
          const node = decode(JSON.parse(text)) as Node;
          decoded.set(node.id, node);
          if (remember) nodes.set(node.id, text);
        }
        after = page.next;
      } while (after !== null);
      record.chatService = join(header, decoded);
    }
    if (remember) this.base = { key, value: { revision, nodes } };
    return record;
  }
}
