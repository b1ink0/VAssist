import type { LLMParameters } from "../../config/llmParameters";

type Message = {
  role?: string;
  content?: unknown;
  images?: unknown[];
  audios?: unknown[];
};

// Scheduling estimates only. Each engine owns tokenization and actual usage.
export function estimateTextTokens(text: string): number {
  let units = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    units += code < 128 ? 1 : code <= 0xffff ? 4 : 8;
  }
  return Math.ceil(units / 3);
}

function estimateInput(message: Message): number {
  const media = (message.images?.length ?? 0) + (message.audios?.length ?? 0);
  return 8 + estimateTextTokens(message.content as string) + media * 512;
}

/** Keep the system prefix and a contiguous suffix starting at a user turn. */
export function budgetLocalContext<T extends Message>(
  messages: T[],
  config: Pick<LLMParameters, "contextSize" | "maxTokens">,
) {
  const { contextSize, maxTokens } = config;
  const original = { messages, maxTokens };
  if (!contextSize || !maxTokens || messages.at(-1)?.role !== "user")
    return original;

  let prefix = 0;
  let required = 16;
  while (messages[prefix]?.role === "system") {
    const system = messages[prefix++]!;
    if (typeof system.content !== "string") return original;
    required += estimateInput(system);
  }
  // Tool calls and preformatted multipart inputs have their own grouping rules.
  for (let i = prefix; i < messages.length; i++) {
    const message = messages[i]!;
    if (
      (message.role !== "user" && message.role !== "assistant") ||
      typeof message.content !== "string"
    )
      return original;
  }

  let start = messages.length - 1;
  required += estimateInput(messages[start]!);
  const available = contextSize - required;
  if (available < 1) {
    throw new Error(
      "The latest message and system prompt may exceed the local context window. Shorten the prompt, reduce attachments or increase context size.",
    );
  }
  // A large output ceiling should still leave space for recent conversation.
  // Give any unused history allowance back to generation.
  const reserved = Math.min(maxTokens, Math.ceil(available / 2));
  let remaining = available - reserved;
  let reply = Math.min(maxTokens, available);
  for (let i = start - 1; i >= prefix; i--) {
    const message = messages[i]!;
    remaining -= estimateInput(message);
    if (remaining < 0) break;
    if (message.role === "user") {
      start = i;
      reply = Math.min(maxTokens, reserved + remaining);
    }
  }
  return {
    messages:
      start === prefix
        ? messages
        : [...messages.slice(0, prefix), ...messages.slice(start)],
    maxTokens: reply,
  };
}
