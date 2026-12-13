import { resolveDesktopInternalPorts } from "./serviceEndpoints";
import {
  AIProviders,
  STTProviders,
  TTSProviders,
  type AIConfig,
  type STTConfig,
  type TTSConfig,
} from "./aiConfig";
import type { ToolbarSettings } from "./toolbarConfig";

// The listener also serves Setup tests before the selected speech provider
// is enabled. Starting an engine is a separate decision.
export function desktopProxyPlan(
  ai: Pick<
    AIConfig,
    "provider" | "remoteProfiles" | "decision" | "desktop-local"
  >,
  tts: Pick<TTSConfig, "provider" | "enabled">,
  stt: Pick<STTConfig, "provider">,
  toolbar: Pick<ToolbarSettings, "enabled" | "backendProfileId">,
) {
  const llm = ai.provider === AIProviders.DESKTOP_LOCAL;
  const speech = tts.provider === TTSProviders.DESKTOP_LOCAL;
  const transcription = stt.provider === STTProviders.DESKTOP_LOCAL;
  const toolbarLocal =
    toolbar.enabled &&
    ai.remoteProfiles.find(({ id }) => id === toolbar.backendProfileId)
      ?.provider === AIProviders.DESKTOP_LOCAL;
  const decision =
    ai.decision.enabled && ai.decision.provider === "desktop-local";
  const backend = ai["desktop-local"]?.backend;
  return {
    needed: llm || speech || transcription || toolbarLocal || decision,
    checkBackend: llm && backend && backend !== "auto" ? backend : null,
    enableTts: Boolean(speech && tts.enabled),
    llm,
    speech,
    transcription,
    toolbarLocal,
    decision,
  };
}

// Only fields consumed by the native listener cross this boundary.
export function desktopListenerConfig(
  ai: AIConfig,
  tts: TTSConfig,
  stt: STTConfig,
) {
  const local = ai["desktop-local"];
  const voice = tts["desktop-local"];
  const recognition = stt["desktop-local"];
  return {
    model: local.model,
    customModelsPath: local.customModelsPath,
    serverPort: local.serverPort,
    shareOnNetwork: local.shareOnNetwork,
    internalPorts: resolveDesktopInternalPorts(local.internalPorts),
    modelSafety: local.modelSafety,
    backend: local.backend,
    llmEngine: local.llmEngine,
    llmBackend: local.llmBackend,
    temperature: local.temperature,
    maxTokens: local.maxTokens,
    contextSize: local.contextSize,
    gpuLayers: local.gpuLayers,
    threads: local.threads,
    batchSize: local.batchSize,
    ubatchSize: local.ubatchSize,
    flashAttention: local.flashAttention,
    cacheTypeK: local.cacheTypeK,
    cacheTypeV: local.cacheTypeV,
    ropeScaling: local.ropeScaling,
    ropeScale: local.ropeScale,
    decisionBackend: ai.decision.backend,
    decisionContextSize: ai.decision.contextSize,
    stt: {
      model: recognition.model,
      language: recognition.language,
      engine: recognition.engine,
    },
    tts: {
      enabled: Boolean(
        tts.enabled && tts.provider === TTSProviders.DESKTOP_LOCAL,
      ),
      pytorchBackend: voice.pytorchBackend || "auto",
      engine: voice.engine === "supertonic" ? "supertonic" : "gpt-sovits",
    },
  };
}
