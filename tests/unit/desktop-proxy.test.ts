import { expect, test } from "bun:test";
import {
  DefaultAIConfig,
  DefaultTTSConfig,
  DefaultSTTConfig,
  AIProviders,
  TTSProviders,
  STTProviders,
} from "../../src/config/aiConfig";
import {
  desktopListenerConfig,
  desktopProxyPlan,
} from "../../src/config/desktopProxy";

const remote = { ...DefaultAIConfig, provider: AIProviders.OPENAI };
const tts = { ...DefaultTTSConfig, provider: TTSProviders.OPENAI };
const stt = { ...DefaultSTTConfig, provider: STTProviders.OPENAI };
const toolbar = { enabled: false, backendProfileId: "saved" };

test("saved local profiles alone do not start a desktop proxy", () => {
  const ai = {
    ...remote,
    remoteProfiles: [
      {
        id: "saved",
        name: "Local",
        provider: AIProviders.DESKTOP_LOCAL,
        model: "sample",
      },
    ],
  };
  expect(desktopProxyPlan(ai, tts, stt, toolbar).needed).toBe(false);
  expect(
    desktopProxyPlan(ai, tts, stt, { ...toolbar, enabled: true }),
  ).toMatchObject({ needed: true, toolbarLocal: true, checkBackend: null });
  expect(
    desktopProxyPlan(
      {
        ...ai,
        decision: { ...ai.decision, enabled: true, provider: "desktop-local" },
      },
      tts,
      stt,
      toolbar,
    ).needed,
  ).toBe(true);
});

test("only an explicit active local LLM backend needs an installation check", () => {
  const ai = { ...remote, provider: AIProviders.DESKTOP_LOCAL };
  expect(desktopProxyPlan(ai, tts, stt, toolbar)).toMatchObject({
    needed: true,
    checkBackend: null,
  });
  const local = {
    ...ai,
    "desktop-local": { ...ai["desktop-local"], backend: "cpu" },
  };
  expect(desktopProxyPlan(local, tts, stt, toolbar).checkBackend).toBe("cpu");
  expect(
    desktopProxyPlan({ ...local, provider: remote.provider }, tts, stt, toolbar)
      .checkBackend,
  ).toBeNull();
});

test("setup listener availability is separate from enabling local TTS", () => {
  const speech = {
    ...tts,
    provider: TTSProviders.DESKTOP_LOCAL,
    enabled: false,
  };
  expect(desktopProxyPlan(remote, speech, stt, toolbar)).toMatchObject({
    needed: true,
    enableTts: false,
  });
  expect(
    desktopProxyPlan(remote, { ...speech, enabled: true }, stt, toolbar)
      .enableTts,
  ).toBe(true);
  expect(
    desktopProxyPlan(
      remote,
      tts,
      { ...stt, provider: STTProviders.DESKTOP_LOCAL },
      toolbar,
    ).needed,
  ).toBe(true);
});

test("fresh desktop settings do not select a model file", () => {
  expect(desktopListenerConfig(DefaultAIConfig, tts, stt).model).toBe("");
  expect(DefaultAIConfig["desktop-local"].model).toBe("");
});
