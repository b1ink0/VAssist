import type { StorageRecord } from "../adapters/types";
import { encode } from "../sqlite/codec";

export type Node = StorageRecord & { id: string; branches?: Node[] };
export type Tree = { tree?: Node; activePath?: string[] };
export type Header = { tree?: string; leaf?: string };
export function split(record: StorageRecord, changed?: StorageRecord[]) {
  const service = record.chatService as Tree | null;
  const nodes = new Map<string, string>();
  if (!service?.tree) return { nodes, payload: encode(record) };
  const { tree, activePath, ...fields } = service;
  const pending = changed ? ([...changed] as Node[]) : [tree];
  const parents = new Map<string, string>();
  while (pending.length) {
    const node = pending.pop()!;
    const { branches, ...data } = node;
    if (typeof node.id !== "string" || !node.id || nodes.has(node.id))
      throw Error("Invalid chat node ID");
    const children = branches?.map((child) => {
      if (!changed) {
        pending.push(child);
        parents.set(child.id, node.id);
      }
      return child.id;
    });
    nodes.set(
      node.id,
      encode(children ? { ...data, branches: children } : data),
    );
  }
  if (
    !changed &&
    activePath &&
    (activePath[0] !== tree.id ||
      activePath.some(
        (id, i) => i > 0 && parents.get(id) !== activePath[i - 1],
      ))
  )
    throw Error("Invalid active chat path");
  const header: Header = { ...fields, tree: tree.id };
  if (activePath) header.leaf = activePath[activePath.length - 1]!;
  return { nodes, payload: encode({ ...record, chatService: header }) };
}

export async function digestWrite(value: unknown) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
