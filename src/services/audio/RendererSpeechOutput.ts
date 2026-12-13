import type { SpeechOutput } from "../chat/ReplySpeech";
import type { TTSServiceLike } from "../chat/ChatResponseService";
import type { ChatSessionRuntime } from "../chat/ChatSessionRuntime";

/** Browser playback and the existing remote speech bridge share this adapter. */
export class RendererSpeechOutput implements SpeechOutput {
  constructor(
    private readonly tts: TTSServiceLike,
    private readonly session: ChatSessionRuntime,
  ) {}

  available() {
    return this.tts.getQueueLength() < 3;
  }

  subscribe(ready: () => void, stopped: () => void) {
    this.tts.addEventListener("audioFinished", ready);
    this.tts.addEventListener("stop", stopped);
    return () => {
      this.tts.removeEventListener("audioFinished", ready);
      this.tts.removeEventListener("stop", stopped);
    };
  }

  async enqueue(text: string, id: string, signal: AbortSignal) {
    const result = await this.tts.generateSpeech(text, true);
    if (signal.aborted || !result?.audio) return false;
    const audio =
      result.audio instanceof Blob
        ? result.audio
        : new Blob([result.audio], { type: "audio/mpeg" });
    if (await this.session.queueSpeech(text, audio, result.bvmdUrl, id))
      return !signal.aborted;
    if (signal.aborted) return false;
    return this.tts.queueReply(text, audio, result.bvmdUrl, id);
  }

  complete(id: string) {
    this.tts.markSessionComplete(id);
    this.session.completeSpeech(id);
  }
}
