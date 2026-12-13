import { readContextUsage, type ContextUsage } from "../../types/contextUsage";
import { ConversationStates } from "../audio/VoiceConversationService";
import { PromptConfig } from "../../config/promptConfig";
import { ThinkStreamSplitter, stripThinking } from "../../utils/thinking";
import { ReplySpeech, type SpeechOutput } from "./ReplySpeech";
import { runGeneration, type GenerationContext } from "./GenerationRunner";
import type { GenerationKind, ChatService } from "./ChatService";
import type {
  ChatSessionRuntime,
  GenerationCommand,
} from "./ChatSessionRuntime";
import {
  toChatMessageItems,
  type AppStoreState,
} from "../../stores/createAppStore";
import { DefaultAIConfig, DefaultTTSConfig } from "../../config/aiConfig";
import { isAndroid, isDesktop } from "../../utils/PlatformUtils";
import Logger from "../common/LoggerService";
export interface AIMessage {
  role: string;
  content: string;
  images?: string[];
  audios?: string[];
}

export interface AIResult {
  response?: string | null;
  contextUsage?: ContextUsage;
  success: boolean;
  cancelled?: boolean;
  error?: { message?: string } | unknown;
}

export interface AIServiceLike {
  isConfigured: () => boolean | Promise<boolean>;
  ensureConfigured?: () => Promise<void>;
  sendMessage: (
    messages: AIMessage[],
    onStream?: (chunk: string) => void | Promise<void>,
    options?: unknown,
    signal?: AbortSignal,
  ) => Promise<AIResult>;
  isGenerating: () => boolean;
  abortRequest: () => unknown;
}

export interface TTSGenerateResult {
  audio?: Blob | ArrayBuffer;
  bvmdUrl?: string;
}

export interface TTSServiceLike {
  isConfigured: () => boolean | Promise<boolean>;
  ensureConfigured?: () => Promise<void>;
  resumePlayback: () => Promise<void> | void;
  stopPlayback: () => void;
  generateSpeech: (
    text: string,
    withLipSync?: boolean,
  ) => Promise<TTSGenerateResult | null>;
  queueReply: (
    text: string,
    audio: Blob,
    bvmdUrl: string | undefined,
    id: string,
  ) => boolean;
  queueAudio: (
    text: string,
    audioUrl: string,
    bvmdUrl?: string,
    sessionId?: string,
  ) => void;
  getQueueLength: () => number;
  addEventListener: (
    eventName: string,
    callback: (...args: unknown[]) => void,
  ) => void;
  removeEventListener: (
    eventName: string,
    callback: (...args: unknown[]) => void,
  ) => void;
  resetSessionFlags: () => void;
  markSessionComplete: (sessionId: string) => void;
  isStopped?: boolean;
}

export interface StorageServiceLike {
  configLoad: <T>(key: string, defaultValue?: T) => Promise<T>;
}

export interface DocumentInteractionServiceLike {
  getContextForQuery: (
    query: string,
    aiSendMessage: (
      messages: AIMessage[],
      onStream?: (chunk: string) => void | Promise<void>,
      options?: unknown,
    ) => Promise<AIResult>,
    abortSignal?: AbortSignal,
  ) => Promise<string | null>;
}

interface ChatResponseDependencies {
  chatSession: ChatSessionRuntime;
  chatService: ChatService;
  aiService: AIServiceLike;
  ttsService: TTSServiceLike;
  speechOutput: SpeechOutput;
  storageService: StorageServiceLike;
  documentInteractionService: DocumentInteractionServiceLike;
  getSystemPromptFromConfig: (config: Record<string, unknown>) => string;
  canUseAssistant: () => boolean;
  triggerAssistantAction: (action: string) => Promise<void>;
  idleAssistant: () => Promise<void>;
  setChatMessages: AppStoreState["setChatMessages"];
  setIsProcessing: AppStoreState["setIsProcessing"];
  getErrorMessage: (error: unknown) => string;
}

/** Streaming, reasoning and speech queues belong to the session, outside React views. */
function publishDraft(
  chat: ChatService,
  setMessages: AppStoreState["setChatMessages"],
) {
  chat.setResponseState("draft");
  const last = chat.getLastMessage();
  if (!last) return;
  const item = toChatMessageItems([last])[0]!;
  setMessages((previous) => {
    if (previous[previous.length - 1]?.id === item.id) {
      return [...previous.slice(0, -1), item];
    }
    return toChatMessageItems(chat.getMessages());
  });
}

type ConversationState =
  (typeof ConversationStates)[keyof typeof ConversationStates];
export interface VoiceConversationServiceLike {
  setErrorCallback: (callback: ((error: unknown) => void) | null) => void;
  start: () => Promise<void>;
  stop: () => void;
  interrupt: () => void;
  changeState: (state: ConversationState) => void;
  setStateChangeCallback: (
    callback: ((state: ConversationState) => void) | null,
  ) => void;
  setTranscriptionCallback: (
    callback: ((text: string, images?: string[] | null) => void) | null,
  ) => void;
  isConversationActive: () => boolean;
  getState: () => ConversationState;
}

export const getSystemPromptFromConfig = (
  aiConfig: Record<string, unknown> | null | undefined,
): string => {
  if (!aiConfig || !aiConfig.provider) {
    return PromptConfig.systemPrompts.default.prompt;
  }

  const provider =
    typeof aiConfig.provider === "string" ? aiConfig.provider : "";
  const providerKey = provider === "chrome-ai" ? "chromeAi" : provider;
  const providerConfig = aiConfig[providerKey] as
    | {
        selectedSystemPromptProfileId?: string;
        systemPromptProfiles?: Array<{ id?: string; prompt?: string }>;
      }
    | undefined;

  if (!providerConfig) {
    return PromptConfig.systemPrompts.default.prompt;
  }

  const profiles = Array.isArray(providerConfig.systemPromptProfiles)
    ? providerConfig.systemPromptProfiles
    : [];
  const selectedProfileId =
    typeof providerConfig.selectedSystemPromptProfileId === "string"
      ? providerConfig.selectedSystemPromptProfileId
      : "";
  const selectedProfile = profiles.find(
    (profile) => profile?.id === selectedProfileId,
  );
  if (typeof selectedProfile?.prompt === "string") {
    return selectedProfile.prompt;
  }

  if (selectedProfileId in PromptConfig.systemPrompts) {
    return PromptConfig.systemPrompts[
      selectedProfileId as keyof typeof PromptConfig.systemPrompts
    ].prompt;
  }

  return PromptConfig.systemPrompts.default.prompt;
};

type TurnDependencies = ChatResponseDependencies & {
  setAssistantState: (state: string) => Promise<void>;
  voiceConversationService?: VoiceConversationServiceLike;
};

async function prepareMessages(deps: TurnDependencies, signal: AbortSignal) {
  const { chatService, storageService, aiService, documentInteractionService } =
    deps;
  const config = await storageService.configLoad("aiConfig", DefaultAIConfig);
  signal.throwIfAborted();
  const messages = chatService.getFormattedMessages(
    deps.getSystemPromptFromConfig(config),
  );
  const last = messages.at(-1);
  if (
    !isAndroid &&
    !isDesktop &&
    last?.role === "user" &&
    last.content &&
    !last.images?.length &&
    !last.audios?.length
  ) {
    try {
      const context = await documentInteractionService.getContextForQuery(
        last.content,
        (input, stream, options) =>
          aiService.sendMessage(input, stream, options, signal),
        signal,
      );
      if (context) last.content = context + last.content;
    } catch (error) {
      signal.throwIfAborted();
      Logger.warn("ChatResponse", "Page context unavailable", error);
    }
  }
  return messages as AIMessage[];
}

async function startSpeech(
  deps: TurnDependencies,
  turn: GenerationContext,
  voice: boolean,
) {
  const { ttsService, storageService } = deps;
  try {
    const config = await storageService.configLoad(
      "ttsConfig",
      DefaultTTSConfig,
    );
    if (!config.enabled || !turn.isCurrent()) return;
    await ttsService.ensureConfigured?.();
    if (
      !turn.isCurrent() ||
      !(await ttsService.isConfigured()) ||
      !turn.isCurrent()
    )
      return;
    await ttsService.resumePlayback();
    if (!turn.isCurrent()) return;
    ttsService.resetSessionFlags();
    return new ReplySpeech(
      deps.speechOutput,
      (voice ? "voice_" : "auto_") + turn.id,
      turn.signal,
    );
  } catch (error) {
    if (turn.isCurrent())
      Logger.warn("ChatResponse", "Speech unavailable", error);
    return;
  }
}

async function generate(deps: TurnDependencies, kind: GenerationKind) {
  const {
    chatSession,
    chatService,
    aiService,
    ttsService,
    setChatMessages,
    setIsProcessing,
  } = deps;
  const { signal } = chatSession.generation();
  const voice = kind === "voice" ? deps.voiceConversationService : undefined;
  const listen = () => {
    if (!signal.aborted && voice?.isConversationActive())
      voice.changeState(ConversationStates.LISTENING);
  };
  setIsProcessing(true);
  let speech: ReplySpeech | undefined;
  let playing = false;
  try {
    await runGeneration(
      chatService,
      kind,
      signal,
      (phase) => chatSession.checkpoint(phase),
      async (turn) => {
        let content = "";
        let thinking = "";
        let replyId: string | undefined;
        let speaking = false;
        let scheduled = false;
        const splitter = new ThinkStreamSplitter();
        const publish = () => {
          if (!turn.isCurrent() || (!thinking && !content)) return;
          if (!replyId)
            replyId = chatService.addMessage(
              "assistant",
              content,
              null,
              null,
              thinking,
            );
          else chatService.updateLastMessage(content, thinking);
          publishDraft(chatService, setChatMessages);
          turn.draftChanged();
        };
        const push = (text: string) => {
          if (!turn.isCurrent() || !text) return;
          const delta = content ? text : text.trimStart();
          if (!delta) return;
          content += delta;
          publish();
          speech?.push(delta);
          if (
            !speech &&
            !speaking &&
            content.length > 10 &&
            deps.canUseAssistant()
          ) {
            speaking = true;
            void deps
              .triggerAssistantAction("speakWithoutAudio")
              .catch((error) =>
                Logger.warn("ChatResponse", "Animation unavailable", error),
              );
          }
        };
        const reason = (chunk: string) => {
          if (!turn.isCurrent()) return;
          thinking += chunk;
          if (scheduled) return;
          scheduled = true;
          queueMicrotask(() => {
            if (scheduled) publish();
            scheduled = false;
          });
        };

        let result: AIResult;
        try {
          await aiService.ensureConfigured?.();
          if (!turn.isCurrent()) return;
          if (!(await aiService.isConfigured()))
            throw Error(
              "AI not configured. Please configure in Control Panel.",
            );
          if (!turn.isCurrent()) return;
          if (deps.canUseAssistant())
            void deps
              .setAssistantState("BUSY")
              .catch((error) =>
                Logger.warn("ChatResponse", "Assistant unavailable", error),
              );
          const messages = await prepareMessages(deps, signal);
          if (!turn.isCurrent()) return;
          speech = await startSpeech(deps, turn, !!voice);
          if (!turn.isCurrent()) return;
          result = await aiService.sendMessage(
            messages,
            (chunk) => {
              if (turn.isCurrent()) push(splitter.push(chunk).content);
            },
            { onReasoning: reason },
            signal,
          );
          if (!turn.isCurrent()) return;
          scheduled = false;
          push(splitter.finish().content);
          if (
            result.success &&
            !result.cancelled &&
            !content &&
            result.response
          )
            push(stripThinking(result.response));
          if (result.success && !result.cancelled && !content.trim())
            throw Error("The provider returned an empty reply.");
        } catch (error) {
          if (!turn.isCurrent()) return;
          result = { success: false, error };
        }
        if (!turn.isCurrent()) return;
        if (result.cancelled || !result.success) {
          speech?.dispose();
          ttsService.stopPlayback();
          if (!result.cancelled) {
            chatService.finishDraft("failed");
            const message =
              deps.getErrorMessage(result.error) ||
              "The provider failed to reply.";
            chatService.addMessage("assistant", "Error: " + message);
            chatService.setResponseState("failed");
            setChatMessages(toChatMessageItems(chatService.getMessages()));
          }
          await turn.settle(result.cancelled ? "cancelled" : "failed");
          if (!signal.aborted && deps.canUseAssistant())
            await deps.idleAssistant();
          return;
        }
        const usage = readContextUsage(result.contextUsage);
        if (usage) chatService.setLastContextUsage(usage);
        if (thinking || usage) {
          chatService.updateLastMessage(content, thinking);
          publishDraft(chatService, setChatMessages);
        }
        // Commit the final text and usage before draining optional speech.
        await turn.settle("completed");
        if (signal.aborted || !speech) return;
        if (
          voice?.isConversationActive() &&
          voice.getState() !== ConversationStates.SPEAKING
        )
          voice.changeState(ConversationStates.GENERATING_VOICE);
        playing = await speech.finish();
      },
    );
  } finally {
    speech?.dispose();
    if (!signal.aborted) {
      setIsProcessing(false);
      if (!playing) listen();
    }
  }
}

interface ChatHistoryWriter {
  generateChatId: () => string;
}
type SendDependencies = TurnDependencies & {
  appStore: import("../../stores/createAppStore").AppStore;
  historyService: ChatHistoryWriter;
};

export async function executeGeneration(
  dependencies: SendDependencies,
  command: GenerationCommand,
) {
  const kind =
    command.type === "send" ? (command.input ?? "text") : command.type;
  const {
    chatSession,
    chatService,
    aiService,
    ttsService,
    appStore,
    historyService,
    setChatMessages,
  } = dependencies;
  const generation = chatSession.generation();
  if (aiService.isGenerating() || kind === "voice")
    await aiService.abortRequest();
  if (!generation.isCurrent()) return;
  const state = appStore.getState();
  if (!state.currentChatId)
    state.setCurrentChatId(historyService.generateChatId());
  if (kind === "text") state.setIsChatContainerVisible(true);
  ttsService.stopPlayback();
  switch (command.type) {
    case "send":
      chatService.addMessage(
        "user",
        command.text,
        command.images ?? null,
        command.audios ?? null,
      );
      break;
    case "edit":
      chatService.editMessage(
        command.messageId,
        command.text,
        command.images ?? null,
        command.audios ?? null,
      );
      break;
    case "regenerate":
      chatService.createRegenerationBranch(command.messageId);
      break;
  }
  setChatMessages(toChatMessageItems(chatService.getMessages()));
  await generate(dependencies, kind);
}
