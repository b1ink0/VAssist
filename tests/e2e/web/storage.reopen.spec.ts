import { test, expect } from "@playwright/test";

test("character, emote and edited chat survive a Dexie reopen", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const path = "/tests/fixtures/storage-baseline.ts";
  await page.goto(path);

  const hashes = await page.evaluate(
    async (url) => (await import(url)).seed(),
    path,
  );
  await page.reload();
  const result = await page.evaluate(
    async (url) => (await import(url)).reopen(),
    path,
  );
  expect(result.config).toEqual({
    uiConfig: { theme: "default" },
    aiConfig: null,
  });
  expect(result.isolated).toEqual({
    uiConfig: { theme: "isolated" },
    aiConfig: null,
  });
  expect(result.seen).toEqual(["character"]);
  expect(result.list).toMatchObject([{ id: "character", isDefault: true }]);
  expect(result.hashes).toEqual(hashes);
  expect(result.edited).toBe("edited");
  expect(result.original).toEqual(["photo", "original"]);
  expect(result.image).toBe("data:image/png;base64,AQID");
  expect(
    await page.evaluate(async (url) => (await import(url)).restore(), path),
  ).toEqual({
    hashes,
    defaultModel: true,
    name: "Sky",
    png: true,
    image: "data:image/png;base64,AQID",
  });
  await page.mouse.click(10, 10);
  expect(
    await page.evaluate(async (url) => (await import(url)).playback(), path),
  ).toEqual({
    cancelled: null,
    active: "wave",
    actions: ["wave"],
    stopped: null,
  });
});

test("Dexie receipts survive reopen and reject conflicting retries", async ({
  page,
}) => {
  const path = "/src/storage/adapters/DexieStorageAdapter.ts";
  await page.goto(path);
  await page.evaluate(async (url) => {
    const adapter = new (await import(url)).DexieStorageAdapter();
    for (const [id, expectedWriteId] of [
      ["a", null],
      ["b", "a"],
    ])
      await adapter.set(
        "chat",
        "retry",
        { metadata: { writeId: id }, title: id },
        { expectedWriteId },
      );
  }, path);
  await page.reload();
  expect(
    await page.evaluate(async (url) => {
      const adapter = new (await import(url)).DexieStorageAdapter();
      const write = (id: string, title: string) =>
        adapter
          .set(
            "chat",
            "retry",
            { metadata: { writeId: id }, title },
            { expectedWriteId: null },
          )
          .catch(() => false);
      const replay = await write("a", "a");
      const changed = await write("a", "changed");
      const stale = await write("c", "c");
      const latest = (await adapter.get("chat", "retry")).title;
      await adapter.remove("chat", "retry");
      return {
        replay,
        changed,
        stale,
        latest,
        recreated: await write("a", "new"),
      };
    }, path),
  ).toEqual({
    replay: true,
    changed: false,
    stale: false,
    latest: "b",
    recreated: true,
  });
});
