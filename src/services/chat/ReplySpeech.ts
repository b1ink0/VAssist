import Logger from "../common/LoggerService";

/** A host may synthesize and play locally without returning audio to the session. */
export interface SpeechOutput {
  available(): boolean;
  enqueue(text: string, id: string, signal: AbortSignal): Promise<boolean>;
  complete(id: string): void;
  subscribe(ready: () => void, stopped: () => void): () => void;
}

/** One synthesis operation at a time. Playback events release queue capacity. */
export class ReplySpeech {
  private buffer = "";
  private pending: string[] = [];
  private busy = false;
  private ended = false;
  private closed = false;
  private queued = false;
  private readonly stop = new AbortController();
  private readonly unsubscribe: () => void;
  private resolve!: (queued: boolean) => void;
  private readonly drained = new Promise<boolean>((resolve) => {
    this.resolve = resolve;
  });

  constructor(
    private readonly output: SpeechOutput,
    private readonly id: string,
    private readonly signal: AbortSignal,
  ) {
    this.unsubscribe = output.subscribe(this.pump, this.dispose);
    signal.addEventListener("abort", this.dispose, { once: true });
  }

  push(text: string) {
    if (this.closed || this.ended) return;
    this.buffer += text;
    let match;
    while ((match = /[.!?:]\s|\n/.exec(this.buffer))) {
      const end = match.index + match[0].length;
      const sentence = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end);
      if (sentence) this.pending.push(sentence);
    }
    this.pump();
  }

  finish() {
    if (!this.closed) {
      if (this.buffer.trim()) this.pending.push(this.buffer.trim());
      this.buffer = "";
      this.ended = true;
      this.pump();
    }
    return this.drained;
  }

  readonly dispose = () => {
    if (this.closed) return;
    this.closed = true;
    this.pending = [];
    if (!this.ended || this.busy || this.signal.aborted) this.stop.abort();
    this.unsubscribe();
    this.signal.removeEventListener("abort", this.dispose);
    this.resolve(this.queued);
  };

  private readonly pump = () => {
    if (this.closed || this.busy) return;
    if (!this.pending.length) {
      if (this.ended) {
        try {
          if (this.queued) this.output.complete(this.id);
        } catch (error) {
          this.queued = false;
          Logger.warn("ReplySpeech", "Could not finish speech session", error);
        } finally {
          this.dispose();
        }
      }
      return;
    }
    if (!this.output.available()) return;
    this.busy = true;
    void this.synthesize(this.pending.shift()!).finally(() => {
      this.busy = false;
      this.pump();
    });
  };

  private async synthesize(text: string) {
    try {
      if (await this.output.enqueue(text, this.id, this.stop.signal))
        this.queued = true;
    } catch (error) {
      if (!this.closed)
        Logger.warn("ReplySpeech", "Could not synthesize reply", error);
    }
  }
}
