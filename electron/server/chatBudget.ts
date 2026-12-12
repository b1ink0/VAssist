import { estimateTextTokens } from "../../src/services/ai/localContext";

// Account for payloads that bypass the renderer. Never truncate tool exchanges
// or count a base64 string as prompt text.
export function limitChatOutput(
  body: Record<string, unknown>,
  context: number,
  defaultOutput: number,
) {
  const output = body.max_tokens ?? body.max_completion_tokens ?? defaultOutput;
  if (
    !Number.isSafeInteger(context) ||
    context < 0 ||
    context > 2147483647 ||
    typeof output !== "number" ||
    !Number.isSafeInteger(output) ||
    output <= 0
  )
    throw new Error("Invalid context or output token limit");
  if (!Array.isArray(body.messages) || !body.messages.length)
    throw new Error("Expected a non-empty messages array");

  let input = 16;
  for (const message of body.messages) {
    if (!message || typeof message.role !== "string")
      throw new Error("Invalid chat message");
    input += 8;
    const content = message.content;
    if (typeof content === "string") input += estimateTextTokens(content);
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (typeof part?.text === "string")
          input += estimateTextTokens(part.text);
        else if (part?.type === "image_url" || part?.type === "input_audio")
          input += 512;
        else throw new Error("Unsupported local message content");
      }
    } else if (content != null) throw new Error("Invalid message content");
    if (message.tool_calls)
      input += estimateTextTokens(JSON.stringify(message.tool_calls));
    if (message.function_call)
      input += estimateTextTokens(JSON.stringify(message.function_call));
  }
  for (const schema of [body.tools, body.functions, body.response_format]) {
    if (schema) input += estimateTextTokens(JSON.stringify(schema));
  }

  // Automatic sizing may be resolved only after model load.
  const remaining = (context || 4096) - input;
  if (remaining < 1)
    throw new Error(
      "Estimated prompt exceeds the local context window. Shorten the chat, reduce attachments or increase context size.",
    );
  return Math.min(output, remaining);
}
