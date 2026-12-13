import type {
  ChatService,
  GenerationKind,
  GenerationOutcome,
} from "./ChatService";

export type GenerationCheckpoint = "accepted" | "draft" | "terminal";

export interface GenerationContext {
  id: string;
  signal: AbortSignal;
  isCurrent(): boolean;
  draftChanged(): void;
  settle(outcome: Exclude<GenerationOutcome, "interrupted">): Promise<void>;
}

/** Own the lifetime of one request. Presentation and speech can outlive its commit. */
export async function runGeneration(
  chat: ChatService,
  kind: GenerationKind,
  signal: AbortSignal,
  checkpoint: (phase: GenerationCheckpoint) => Promise<unknown>,
  execute: (turn: GenerationContext) => Promise<void>,
) {
  if (signal.aborted) return;
  const attempt = chat.beginGeneration(kind);
  let terminal: Promise<unknown> | undefined;
  let accepted = false;
  // Bound storage work even when the provider emits one token at a time.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing = false;
  let dirty = false;
  const draftChanged = () => {
    if (terminal || signal.aborted) return;
    dirty = true;
    if (writing || timer !== undefined) return;
    timer = setTimeout(async () => {
      timer = undefined;
      if (terminal || signal.aborted) return;
      writing = true;
      dirty = false;
      try {
        await checkpoint("draft");
      } catch {
        // The final checkpoint still writes the entire reply and propagates errors.
      } finally {
        writing = false;
        if (dirty) draftChanged();
      }
    }, 3000);
  };
  const settle: GenerationContext["settle"] = async (outcome) => {
    if (timer !== undefined) clearTimeout(timer);
    if (attempt.finish(outcome)) {
      if (outcome === "completed") chat.setResponseState("complete");
      else chat.finishDraft(outcome);
      if (accepted || outcome === "cancelled")
        terminal = checkpoint("terminal");
    }
    await terminal;
  };
  // Cancellation can happen while storage, a provider or speech is pending.
  // Stamp the original turn synchronously before navigation replaces the tree.
  let release!: () => void;
  const cancelled = new Promise<void>((resolve) => {
    release = resolve;
  });
  const cancel = () => {
    release();
    void settle("cancelled").catch(() => {
      // The owner observes the same rejection in finally.
    });
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await checkpoint("accepted");
    accepted = true;
    if (signal.aborted) return;
    // A transport may ignore abort. Only the terminal write can hold up cancellation.
    await Promise.race([
      cancelled,
      execute({
        id: attempt.id,
        draftChanged,
        signal,
        isCurrent: () => !signal.aborted && !terminal,
        settle,
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", cancel);
    await settle(signal.aborted ? "cancelled" : "failed");
  }
}
