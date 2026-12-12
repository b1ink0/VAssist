import fs from "node:fs";
import os from "node:os";
import { normalizeModelSafety } from "../../../src/config/modelSafety";
import type { ModelSafetyMode } from "../../../src/config/modelSafety";

const MiB = 1024 ** 2;
let mode: ModelSafetyMode = "safe";

export function configureModelSafety(value: unknown) {
  mode = normalizeModelSafety(value);
}

interface LoadEstimate {
  weights: number;
  context: number;
  batch: number;
}

// Provisional working-set estimate. Treat weights and projector as host-backed
// until the backend reports actual offload. Never add GPU RAM to free RAM.
export function checkModelMemory(
  load: LoadEstimate,
  available: number,
  policy: ModelSafetyMode,
) {
  if (!Number.isSafeInteger(load.weights) || load.weights <= 0)
    throw new Error("Model weights are missing or empty");
  for (const size of [load.context, load.batch]) {
    if (!Number.isSafeInteger(size) || size < 0 || size > 2147483647)
      throw new Error("Invalid context or batch size");
  }
  checkInferenceMemory(available);
  if (policy === "expert") return;
  const cache = (load.context || 4096) * 128 * 1024;
  const workspace = 256 * MiB + (load.batch || 512) * 256 * 1024;
  const reserve = policy === "safe" ? 1024 * MiB : 256 * MiB;
  const needed = load.weights + cache + workspace + reserve;
  if (needed > available) {
    throw new Error(
      `${policy === "safe" ? "Safe" : "Balanced"} loading estimates ${Math.ceil(needed / MiB)} MiB including reserve. ${Math.floor(available / MiB)} MiB available. Reduce context or batch size, unload another model or choose a smaller model.`,
    );
  }
}

export function checkModelLoad(
  modelPath: string,
  context = 0,
  batch = 0,
  projector?: string,
) {
  const size = (file: string) => {
    const stat = fs.statSync(file);
    if (!stat.isFile() || !stat.size)
      throw new Error("Missing or empty model file");
    return stat.size;
  };
  const weights = size(modelPath) + (projector ? size(projector) : 0);
  checkModelMemory({ weights, context, batch }, os.freemem(), mode);
}

// The node runtime, chat server and decision server share host memory.
let pending = Promise.resolve();
export function serializeModelLoad<T>(load: () => Promise<T>): Promise<T> {
  const result = pending.then(load);
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function checkInferenceMemory(available = os.freemem()) {
  if (!Number.isFinite(available) || available < 256 * MiB)
    throw new Error(
      "Insufficient available system memory. Free memory and retry.",
    );
}
