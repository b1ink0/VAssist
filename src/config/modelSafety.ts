export const modelSafetyModes = ["safe", "balanced", "expert"] as const;
export type ModelSafetyMode = (typeof modelSafetyModes)[number];

export function isModelSafetyMode(value: unknown): value is ModelSafetyMode {
  return modelSafetyModes.some((mode) => mode === value);
}

export function normalizeModelSafety(value: unknown): ModelSafetyMode {
  return isModelSafetyMode(value) ? value : "safe";
}
