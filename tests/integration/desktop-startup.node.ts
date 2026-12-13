import { bindProfileSettings } from "../../src/storage/profile/bind";
import type { ConfigNamespace } from "../../src/storage/StorageManager";
import {
  ProfileClient,
  type ProfileBridge,
} from "../../src/storage/profile/settings";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  StartupStore,
  startFromProfile,
} from "../../electron/main/storage/StartupStore";
import {
  DefaultAIConfig,
  DefaultTTSConfig,
  DefaultSTTConfig,
} from "../../src/config/aiConfig";
import { DefaultUIConfig } from "../../src/config/uiConfig";

// In-memory fault injection only. The Electron launch test uses real safeStorage.
const vault = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret" as const,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString(),
};

test("native startup uses only the last committed listener settings", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vassist-profile-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "startup.sqlite");
  const remote = { ...DefaultAIConfig, provider: "openai" };
  const ai = {
    ...remote,
    provider: "desktop-local",
    "desktop-local": {
      ...remote["desktop-local"],
      backend: "cpu",
      model: "sample.gguf",
      systemPrompt: "private-sentinel",
    },
    openai: { ...remote.openai, apiKey: "secret-sentinel" },
  };
  const tts = { ...DefaultTTSConfig, provider: "openai" };
  const stt = { ...DefaultSTTConfig, provider: "openai" };
  const local = {
    uiConfig: DefaultUIConfig,
    aiConfig: ai,
    ttsConfig: tts,
    sttConfig: stt,
  };
  const off = { ...local, aiConfig: remote };
  let fail = false;
  const interrupted = new StartupStore(root, {
    ...vault,
    decryptString: (b) => {
      if (fail) throw Error("Interrupted verification");
      return vault.decryptString(b);
    },
    encryptString: (s) => {
      fail = true;
      return vault.encryptString(s);
    },
  });
  try {
    assert.throws(() => interrupted.commit(0, local), /Interrupted/);
  } finally {
    interrupted.close();
  }
  const first = new StartupStore(root, vault);
  const second = new StartupStore(root, vault);
  try {
    assert.equal(first.read(), null);
    assert.equal(first.commit(0, local), 1);
    assert.throws(() => second.commit(0, off), /Stale/);
    assert.throws(
      () =>
        second.handle({
          op: "write",
          key: "uiConfig",
          value: { provider: "bad" },
          previous: local.uiConfig,
          revision: 1,
        }),
      /Invalid/,
    );
    assert.equal(second.read()?.revision, 1);
  } finally {
    first.close();
    second.close();
  }
  const bytes = await readFile(path);
  assert.equal(bytes.includes("private-sentinel"), false);
  assert.equal(bytes.includes("secret-sentinel"), false);
  let starts = 0;
  const start = async () => ({ success: ++starts > 1 });
  assert.equal(
    await startFromProfile(root, vault, () => false, start),
    "deferred",
  );
  assert.equal(starts, 0);
  assert.equal(
    await startFromProfile(root, vault, (b) => b === "cpu", start),
    "failed",
  );
  assert.equal(
    await startFromProfile(root, vault, (b) => b === "cpu", start),
    "running",
  );
  const store = new StartupStore(root, vault);
  try {
    assert.equal(store.commit(1, off), 2);
  } finally {
    store.close();
  }
  assert.equal(await startFromProfile(root, vault, () => true, start), "off");
  // Exit with a dirty rollback journal, bypassing the repository's catch and close.
  const crash = spawnSync(
    process.execPath,
    [
      "-e",
      `
    const db=new (require("node:sqlite").DatabaseSync)(process.argv[1]);
    db.exec("PRAGMA cache_size=4; BEGIN IMMEDIATE; UPDATE startup SET revision=3, intent=zeroblob(1048576)");
    process.exit(73);
  `,
      path,
    ],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, timeout: 10000 },
  );
  assert.equal(crash.status, 73, crash.stderr?.toString());
  const retry = new StartupStore(root, vault);
  try {
    assert.throws(() => retry.commit(0, local), /Stale/);
    assert.deepEqual(retry.read()?.settings, off);
  } finally {
    retry.close();
  }
  const locked = new StartupStore(root, {
    ...vault,
    isEncryptionAvailable: () => false,
  });
  try {
    assert.throws(() => locked.read(), /unavailable/);
  } finally {
    locked.close();
  }
  const damaged = new DatabaseSync(path);
  try {
    damaged.exec("UPDATE startup SET intent='{}'");
  } finally {
    damaged.close();
  }
  await assert.rejects(
    startFromProfile(root, vault, () => true, start),
    /Invalid desktop settings/,
  );
  assert.equal(starts, 2);
});

test("shared profile client serializes saves, rejects stale edits and clears settings", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vassist-writers-"));
  const store = new StartupStore(root, vault);
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const bridge: ProfileBridge = async (command) =>
    structuredClone(store.handle(structuredClone(command)));
  const a = new ProfileClient(bridge);
  const b = new ProfileClient(bridge);
  await a.read();
  await b.read();
  assert.deepEqual(await a.read(), {});
  assert.equal(store.handle({ op: "read", knownRevision: 0 }), "unchanged");
  const ui = {
    ...DefaultUIConfig,
    enableModelLoading: !DefaultUIConfig.enableModelLoading,
  };
  await Promise.all([
    a.write("uiConfig", ui),
    a.write("aiConfig", DefaultAIConfig),
  ]);
  await assert.rejects(b.write("uiConfig", DefaultUIConfig), /another window/);
  await b.write("ttsConfig", DefaultTTSConfig);
  assert.deepEqual((await a.read())?.ttsConfig, DefaultTTSConfig);
  assert.deepEqual((await b.read())?.uiConfig, ui);
  await assert.rejects(b.write(), /Stale/);
  await assert.rejects(b.write("setupState", ui), /Invalid/);
  const latest = new ProfileClient(bridge);
  await latest.write();
  assert.deepEqual(await latest.read(), {});
});

test("empty native settings use defaults even when browser records exist", async () => {
  const unexpected = () => assert.fail("Unexpected browser profile access");
  const other: ConfigNamespace = {
    load: unexpected,
    save: unexpected,
    remove: unexpected,
    exists: unexpected,
    clear: unexpected,
    async getAll() {
      return { uiConfig: { theme: "stale" }, loggerEnabled: true };
    },
    async loadMultiple(keys: string[]) {
      assert.deepEqual(keys, ["loggerEnabled"]);
      return { loggerEnabled: true };
    },
  };
  const config = bindProfileSettings(other, async (command) => {
    assert.equal(command.op, "read");
    return { revision: 0, values: {} };
  });
  assert.equal(await config.exists("uiConfig"), false);
  assert.equal(await config.load("uiConfig", "default"), "default");
  assert.deepEqual(await config.loadMultiple(["uiConfig", "loggerEnabled"]), {
    uiConfig: undefined,
    loggerEnabled: true,
  });
  assert.deepEqual(await config.getAll(), { loggerEnabled: true });
});
