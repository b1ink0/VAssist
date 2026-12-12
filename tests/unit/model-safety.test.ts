import { expect, test } from "bun:test";
import {
  checkModelMemory,
  serializeModelLoad,
} from "../../electron/main/services/modelSafety";
import { DefaultAIConfig, validateAIConfig } from "../../src/config/aiConfig";
import {
  getSettingsPage,
  settingsSearchFields,
} from "../../src/config/settingsNavigation";
import { getLLMProfileParameters } from "../../src/config/llmParameters";
import {
  modelSafetyModes,
  normalizeModelSafety,
} from "../../src/config/modelSafety";

const MiB = 1024 ** 2;
const load = { weights: 1024 * MiB, context: 4096, batch: 512 };

test("desktop policies preserve critical limits and account for context and batch", () => {
  const free = 2304 * MiB;
  expect(() => checkModelMemory(load, free, "safe")).toThrow(
    "2304 MiB available",
  );
  checkModelMemory(load, free, "balanced");
  expect(() =>
    checkModelMemory({ ...load, context: 8192 }, free, "balanced"),
  ).toThrow();
  expect(() =>
    checkModelMemory({ ...load, batch: 4096 }, free, "balanced"),
  ).toThrow();
  checkModelMemory(load, 512 * MiB, "expert");
  for (const mode of modelSafetyModes) {
    expect(() => checkModelMemory(load, 100 * MiB, mode)).toThrow();
    expect(() => checkModelMemory(load, NaN, mode)).toThrow();
    expect(() =>
      checkModelMemory({ ...load, weights: 0 }, free, mode),
    ).toThrow();
  }
});

test("local generation config validates safety and exposes a searchable target", () => {
  for (const provider of ["android-local", "desktop-local"] as const) {
    const config = structuredClone(DefaultAIConfig);
    expect(config[provider].modelSafety).toBe("safe");
    config[provider].modelSafety = "balanced";
    expect(getLLMProfileParameters(config[provider])).not.toHaveProperty(
      "modelSafety",
    );
    expect(getSettingsPage({ target: `llm.${provider}.modelSafety` })).toBe(
      "generation",
    );
    (config[provider] as any).modelSafety = "unknown";
    expect(validateAIConfig(config as any).errors.join(" ")).toContain(
      "model loading safety",
    );
    expect(normalizeModelSafety(config[provider].modelSafety)).toBe("safe");
  }
  expect(
    settingsSearchFields.find((field) => field.parameter === "modelSafety")
      ?.page,
  ).toBe("generation");
});

test("another desktop engine waits for a failed allocation to release its slot", async () => {
  const events: string[] = [];
  const first = serializeModelLoad(async () => {
    events.push("start");
    await Promise.resolve();
    events.push("release");
    throw new Error("load failed");
  });
  const next = serializeModelLoad(async () => events.push("next"));
  await expect(first).rejects.toThrow("load failed");
  await next;
  expect(events).toEqual(["start", "release", "next"]);
});
