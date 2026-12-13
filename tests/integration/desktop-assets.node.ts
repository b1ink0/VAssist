import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  rename,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStorageAdapter } from "../../src/storage/adapters/SqliteStorageAdapter";
import { CatalogStore } from "../../electron/main/storage/CatalogStore";

test("desktop asset recovery, integrity and shared file ownership", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vassist-assets-"));
  const objects = join(root, "objects");
  let store = new CatalogStore(root);
  t.after(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true });
  });
  assert.throws(() => new CatalogStore(root), /locked|busy/);
  const motionData = new Blob([
    await readFile("public/res/assets/motion/hi1.bvmd"),
  ]);
  const modelData = new Blob([
    await readFile("public/res/assets/model/vassist_default.bpmx"),
  ]);
  const model = { name: "Character", isDefault: true, modelData };
  const wave = {
    name: "Wave",
    audioData: new Blob(["audio"], { type: "audio/wav" }),
    motionData,
    cameraData: new Blob(["camera"]),
  };
  await Promise.all([
    store.save("../character", "model", model),
    store.save("wave", "emote", wave),
    store.save("copy", "emote", { ...wave, cameraData: null }),
  ]);
  assert.equal((await readdir(objects)).length, 4);
  const [entry] = await store.list("model");
  assert.deepEqual(entry?.fields, { name: "Character", isDefault: true });
  assert.equal(
    entry?.components[0]?.hash,
    "643b45cd158041ba86e9a549d16f6dd164209290cd63486b753521009b30021e",
  );
  const before = await store.list("emote");
  assert.equal(before.length, 2);
  await assert.rejects(store.save("wave", "model", model));
  await assert.rejects(
    store.save("wave", "emote", { ...wave, metadata: { binary: modelData } }),
  );
  const chunk = {
    op: "write",
    token: "interrupted",
    role: "audioData",
    size: 3,
    offset: 0,
    mime: "audio/wav",
  } as const;
  await assert.rejects(
    store.handle(
      { ...chunk, size: Number.MAX_SAFE_INTEGER },
      new ArrayBuffer(1),
    ),
    /Insufficient disk space/,
  );
  assert.equal(store.hasTransfers, false);
  await store.handle(chunk, new ArrayBuffer(1));
  const stale = "11111111-1111-1111-1111-111111111111.part";
  await writeFile(join(objects, stale), "partial");
  await store.collect();
  const names = await readdir(objects);
  assert.ok(!names.includes(stale));
  assert.equal(names.filter((name) => name.endsWith(".part")).length, 1);
  await assert.rejects(
    store.handle({ ...chunk, offset: 2 }, new ArrayBuffer(1)),
  );
  assert.equal(store.hasTransfers, false);
  assert.equal(
    (await readdir(objects)).some((name) => name.endsWith(".part")),
    false,
  );
  const abort = new AbortController();
  class Interrupted extends Blob {
    override slice() {
      abort.abort();
      return super.slice();
    }
  }
  await assert.rejects(
    store.save(
      "wave",
      "emote",
      {
        ...wave,
        audioData: new Blob(["new"]),
        motionData: new Interrupted(["interrupt"]),
      },
      abort.signal,
    ),
  );
  assert.deepEqual(await store.list("emote"), before);
  await store.close();
  await assert.rejects(store.list("model"));
  const database = join(root, "assets.sqlite");
  await rename(database, database + ".backup");
  assert.throws(() => new CatalogStore(root), /recovery required/);
  await rm(database);
  await rename(database + ".backup", database);
  await writeFile(
    join(objects, "00000000-0000-0000-0000-000000000000.part"),
    "partial",
  );
  await writeFile(join(objects, "unmanaged.txt"), "outside");
  store = new CatalogStore(root);
  await store.collect();
  assert.equal((await readdir(objects)).length, 5);
  assert.deepEqual(await store.list("emote"), before);
  assert.equal(await (await store.open("wave", "cameraData")).text(), "camera");
  assert.equal((await store.open("wave", "audioData")).type, "audio/wav");
  await store.remove("wave");
  await store.collect();
  assert.equal(await (await store.open("copy", "audioData")).text(), "audio");
  await store.save("copy", "emote", {
    ...wave,
    audioData: new Blob(["replacement"]),
  });
  await store.collect();
  assert.equal(
    await (await store.open("copy", "audioData")).text(),
    "replacement",
  );
  const path = join(objects, entry!.components[0]!.hash);
  await rename(path, path + ".missing");
  assert.deepEqual(await store.list("model"), [entry]);
  await assert.rejects(store.open("../character", "modelData"), /ENOENT/);
  await rename(path + ".missing", path);
  const original = await readFile(path);
  original[0] = original[0]! ^ 1;
  await writeFile(path, original);
  await assert.rejects(store.open("../character", "modelData"), /checksum/);
  await assert.rejects(store.save("../character", "model", model), /checksum/);
  await store.remove("../character");
  await store.remove("copy");
  await store.collect();
  assert.deepEqual(await readdir(objects), ["unmanaged.txt"]);
});

test("pending attachments survive worker replacement but only committed media survives restart", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vassist-pending-"));
  let store = new CatalogStore(root, "app");
  t.after(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true });
  });
  const adapter = new SqliteStorageAdapter((request, bytes) =>
    store.handle(request, bytes),
  );
  const pending = { chat: "a", operation: "turn" };
  await adapter.files.save(
    "photo",
    { data: new Blob(["image"]) },
    "image",
    pending,
  );
  await adapter.files.save("voice", { data: new Blob(["audio"]) }, "audio", {
    ...pending,
    chat: "b",
  });
  assert.deepEqual(await store.list(), []);
  await assert.rejects(store.open("photo", "data"), /Missing asset/);
  await store.close();
  store = new CatalogStore(root, "app");
  await adapter.chats.save(
    [
      [
        "a",
        {
          metadata: { writeId: "turn" },
          messages: [{ imageFileIds: ["photo"] }],
        },
      ],
    ],
    null,
  );
  assert.deepEqual(
    (await store.list()).map((row) => row.id),
    ["photo"],
  );
  await store.close();
  store = new CatalogStore(root, "next");
  await store.collect();
  assert.equal(await (await store.open("photo", "data")).text(), "image");
  assert.equal((await readdir(join(root, "objects"))).length, 1);
  const tree = {
    id: "root",
    branches: [
      { id: "one", imageFileIds: ["photo"] },
      { id: "two", imageFileIds: ["photo"] },
    ],
  };
  await adapter.chats.save(
    [["b", { metadata: { writeId: "branch" }, chatService: { tree } }]],
    null,
  );
  await assert.rejects(adapter.files.remove("photo"));
  await adapter.remove("chat", "a");
  await adapter.chats.save(
    [
      [
        "b",
        {
          metadata: { writeId: "edit" },
          chatService: { tree: { ...tree, branches: tree.branches.slice(1) } },
        },
      ],
    ],
    "branch",
  );
  await assert.rejects(
    adapter.chats.save(
      [["b", { metadata: { writeId: "stale" }, messages: [] }]],
      "branch",
    ),
  );
  await store.collect();
  assert.equal(await (await store.open("photo", "data")).text(), "image");
  await adapter.remove("chat", "b");
  assert.deepEqual(await store.list(), []);
  // Exit after SQLite commits but before the filesystem sweep.
  await store.close();
  store = new CatalogStore(root);
  await store.collect();
  assert.deepEqual(await readdir(join(root, "objects")), []);
});
