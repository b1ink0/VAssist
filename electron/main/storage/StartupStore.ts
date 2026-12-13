import { migrateDatabase } from "./sqlite/migrate";
import {
  isProfileKey,
  type ProfileCommand,
  type ProfileValues,
  type ProfileReply,
} from "../../../src/storage/profile/settings";
import { CONFIG_VALIDATORS } from "../../../src/storage/profile/validators";
import { serialize, deserialize } from "node:v8";
import { isDeepStrictEqual } from "node:util";
import type { UIConfig } from "../../../src/config/uiConfig";

import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  desktopListenerConfig,
  desktopProxyPlan,
} from "../../../src/config/desktopProxy";
import type {
  AIConfig,
  STTConfig,
  TTSConfig,
} from "../../../src/config/aiConfig";
import { validateDesktopServicePorts } from "../../../src/config/serviceEndpoints";
import { validateLLMParameters } from "../../../src/config/llmParameters";
import { isModelSafetyMode } from "../../../src/config/modelSafety";

type Listener = ReturnType<typeof desktopListenerConfig>;
type Intent =
  | { action: "off" }
  | { action: "start"; checkBackend: string | null; config: Listener };

function validate(intent: Intent) {
  if (intent.action === "off") return;
  if (intent.action !== "start") throw Error("Unknown startup action");
  const c = intent.config;
  if (
    c.shareOnNetwork !== false ||
    c.customModelsPath != null ||
    typeof c.model !== "string" ||
    /[/\\:]/.test(c.model) ||
    c.model === ".." ||
    !isModelSafetyMode(c.modelSafety) ||
    (intent.checkBackend !== null && intent.checkBackend !== c.backend) ||
    typeof c.backend !== "string" ||
    !c.internalPorts ||
    typeof c.tts?.enabled !== "boolean" ||
    typeof c.stt?.model !== "string" ||
    validateDesktopServicePorts(c.serverPort, c.internalPorts).length ||
    validateLLMParameters(c).length
  )
    throw Error("Unsupported or invalid desktop startup configuration");
}

export interface DesktopSettings {
  uiConfig: UIConfig;
  aiConfig: AIConfig;
  ttsConfig: TTSConfig;
  sttConfig: STTConfig;
}

type Vault = Pick<
  typeof import("electron").safeStorage,
  | "encryptString"
  | "decryptString"
  | "isEncryptionAvailable"
  | "getSelectedStorageBackend"
>;

function project(settings: DesktopSettings): Intent {
  const {
    aiConfig: ai,
    ttsConfig: tts,
    sttConfig: stt,
    uiConfig: ui,
  } = settings;
  if (!ui?.toolbar || !ai?.provider || !tts?.provider || !stt?.provider)
    throw Error("Incomplete desktop settings");
  const plan = desktopProxyPlan(ai, tts, stt, ui.toolbar);
  const intent: Intent = plan.needed
    ? {
        action: "start",
        checkBackend: plan.checkBackend,
        config: desktopListenerConfig(ai, tts, stt),
      }
    : { action: "off" };
  validate(intent);
  return intent;
}

export class StartupStore {
  private readonly db: DatabaseSync;
  private readonly vault: Vault;
  constructor(directory: string, vault: Vault) {
    this.vault = vault;
    this.db = new DatabaseSync(join(directory, "startup.sqlite"));
    try {
      migrateDatabase(this.db, "startup");
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close() {
    this.db.close();
  }
  static available(vault: Vault) {
    return (
      vault.isEncryptionAvailable() &&
      (process.platform !== "linux" ||
        vault.getSelectedStorageBackend() !== "basic_text")
    );
  }
  private checkVault() {
    if (!StartupStore.available(this.vault))
      throw Error("Secure desktop storage unavailable");
  }
  read() {
    const row = this.db
      .prepare("SELECT revision,version,intent FROM startup WHERE id=1")
      .get();
    if (!row) return null;
    if (
      row.version !== 2 ||
      typeof row.revision !== "number" ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 1 ||
      !(row.intent instanceof Uint8Array)
    )
      throw Error("Invalid desktop settings record");
    this.checkVault();
    const data = deserialize(
      Buffer.from(this.vault.decryptString(Buffer.from(row.intent)), "base64"),
    );
    if (data.version !== 2 || data.revision !== row.revision)
      throw Error("Desktop settings revision mismatch");
    const settings: ProfileValues = data.settings;
    if (
      !settings ||
      typeof settings !== "object" ||
      Array.isArray(settings) ||
      Object.keys(settings).some((key) => !isProfileKey(key))
    )
      throw Error("Invalid profile records");
    return { revision: row.revision, settings };
  }
  handle(command: ProfileCommand): ProfileReply {
    if (
      command.op === "read" &&
      command.knownRevision !== undefined &&
      command.knownRevision ===
        this.db
          .prepare(
            "SELECT COALESCE(MAX(revision),0) AS revision FROM startup WHERE version=2",
          )
          .get()?.revision
    )
      return "unchanged";
    const current = this.read() ?? { revision: 0, settings: {} };
    if (command.op === "write") {
      const { key, value, revision, previous } = command;
      if (
        !isProfileKey(key) ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        revision > current.revision
      )
        throw Error("Invalid profile update");
      if (
        revision !== current.revision &&
        !isDeepStrictEqual(current.settings[key], previous)
      )
        throw Error(
          "Settings changed in another window. Reopen before saving.",
        );
      const next = { ...current.settings };
      if (value === undefined) delete next[key];
      else {
        if (!CONFIG_VALIDATORS[key]?.(value))
          throw Error("Invalid " + key + " settings");
        next[key] = value;
      }
      return { revision: this.commit(current.revision, next), values: next };
    } else if (command.op === "clear")
      return { revision: this.commit(command.revision, {}), values: {} };
    if (command.op !== "read") throw Error("Unexpected profile command");
    return { revision: current.revision, values: current.settings };
  }
  commit(expected: number, settings: ProfileValues) {
    this.checkVault();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (
        (this.db.prepare("SELECT revision FROM startup WHERE id=1").get()
          ?.revision ?? 0) !== expected
      )
        throw Error("Stale startup revision");
      const revision = expected + 1;
      const bytes = this.vault.encryptString(
        serialize({ version: 2, revision, settings }).toString("base64"),
      );
      this.db
        .prepare(
          "INSERT OR REPLACE INTO startup(id,revision,version,intent) VALUES(1,?,2,?)",
        )
        .run(revision, bytes);
      const saved = this.read();
      if (
        saved?.revision !== revision ||
        !isDeepStrictEqual(saved.settings, settings)
      )
        throw Error("Desktop settings verification failed");
      this.db.exec("COMMIT");
      return revision;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
export async function startFromProfile(
  directory: string,
  vault: Vault,
  installed: (backend: string) => boolean,
  start: (config: Listener) => Promise<{ success: boolean }>,
) {
  const store = new StartupStore(directory, vault);
  let snapshot;
  try {
    snapshot = store.read();
  } finally {
    store.close();
  }
  if (!snapshot) return "fresh";
  let intent: Intent;
  try {
    intent = project(snapshot.settings as unknown as DesktopSettings);
  } catch {
    return "deferred";
  }
  if (intent.action === "off") return "off";
  if (intent.checkBackend && !installed(intent.checkBackend)) return "deferred";
  return (await start(intent.config)).success ? "running" : "failed";
}
