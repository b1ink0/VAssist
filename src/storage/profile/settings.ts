export const profileKeys = [
  "uiConfig",
  "aiConfig",
  "ttsConfig",
  "sttConfig",
  "setupState",
] as const;
export type ProfileKey = (typeof profileKeys)[number];
export type ProfileValues = Partial<Record<ProfileKey, unknown>>;
export const isProfileKey = (key: string): key is ProfileKey =>
  profileKeys.some((k) => k === key);

export type ProfileCommand =
  | { op: "read"; knownRevision?: number }
  | {
      op: "write";
      revision: number;
      key: ProfileKey;
      value: unknown;
      previous: unknown;
    }
  | { op: "clear"; revision: number };
export type ProfileSnapshot = { revision: number; values: ProfileValues };
export type ProfileReply = ProfileSnapshot | "unchanged";
export type ProfileBridge = (command: ProfileCommand) => Promise<ProfileReply>;

// One ordered stream per renderer. The host checks revisions across windows.
export class ProfileClient {
  private pending = Promise.resolve();
  private snapshot: ProfileSnapshot | undefined;
  private readonly bridge: ProfileBridge;
  constructor(bridge: ProfileBridge) {
    this.bridge = bridge;
  }
  private enqueue<T>(fn: () => Promise<T>) {
    const next = this.pending.then(fn);
    this.pending = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  private async open() {
    if (this.snapshot) return this.snapshot;
    const result = await this.bridge({ op: "read" });
    if (result === "unchanged") throw Error("Missing initial settings");
    return (this.snapshot = result);
  }
  read() {
    return this.enqueue(async () => {
      const initial = !this.snapshot;
      const current = await this.open();
      if (initial) return structuredClone(current.values);
      const latest = await this.bridge({
        op: "read",
        knownRevision: current.revision,
      });
      if (latest === "unchanged") return structuredClone(current.values);
      return structuredClone(latest.values);
    });
  }
  write(key?: ProfileKey, value?: unknown) {
    return this.enqueue(async () => {
      const current = await this.open();
      const revision = current.revision;
      const saved = await this.bridge(
        key
          ? { op: "write", key, value, revision, previous: current.values[key] }
          : { op: "clear", revision },
      );
      if (saved === "unchanged") throw Error("Profile update failed");
      // Never silently advance the baseline of unrelated settings changed elsewhere.
      if (!key || saved.revision === revision + 1) this.snapshot = saved;
      else {
        if (value === undefined) delete current.values[key];
        else current.values[key] = structuredClone(value);
      }
      return true;
    });
  }
}
