import { readFile } from "node:fs/promises";
import { silence } from "../../fixtures/silent-wave";
import { test, expect } from "../../fixtures/web";

test("packaged wave reaches the live Babylon character", async ({
  page,
  seedCompletedAppState,
}, info) => {
  test.skip(!process.env.VASSIST_TEST_BABYLON, "Requires WebGL");
  test.setTimeout(180000);
  await page.setViewportSize({ width: 800, height: 650 });
  page.on("pageerror", (error) => console.log(error.message.slice(0, 200)));
  page.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 200));
  });
  const path = "/tests/fixtures/storage-baseline.ts";
  const { CatalogStore } =
    await import("../../../electron/main/storage/CatalogStore");
  const root = info.outputPath("assets");
  const store = new CatalogStore(root);
  const asset = async (name: string) =>
    new Blob([new Uint8Array(await readFile("public/res/assets/" + name))]);
  try {
    await store.save("character", "model", {
      name: "Character",
      isDefault: true,
      modelData: await asset("model/vassist_default.bpmx"),
    });
    await store.save("wave", "emote", {
      name: "Wave",
      audioData: silence(),
      motionData: await asset("motion/hi1.bvmd"),
    });
  } finally {
    await store.close();
  }
  const reopened = new CatalogStore(root);
  try {
    await page.goto(path);
    for (const role of ["modelData", "audioData", "motionData"] as const) {
      await page.route(
        "**/fixture-assets/" + role,
        async (route) => {
          const blob = await reopened.open(
            role === "modelData" ? "character" : "wave",
            role,
          );
          await route.fulfill({
            body: Buffer.from(await blob.arrayBuffer()),
            contentType: blob.type || "application/octet-stream",
          });
        },
        { times: 1 },
      );
    }
    await page.evaluate(
      async (url) => (await import(url)).importCatalogAssets(),
      path,
    );
  } finally {
    await reopened.close();
  }
  const packaged: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("vassist_default.bpmx"))
      packaged.push(request.url());
  });
  await seedCompletedAppState({
    clearFirst: false,
    uiConfig: { enableModelLoading: true, enablePhysics: false },
  });

  await page.waitForFunction(
    async (url) => (await import(url)).animation() != null,
    path,
    { timeout: 60000 },
  );
  const canvas = page.locator('canvas[style*="fixed"]').first();
  await expect(canvas).toHaveCSS("opacity", "1", { timeout: 30000 });
  await page.screenshot({ path: info.outputPath("before.png") });
  await page.mouse.click(10, 10);
  await page.evaluate(async (url) => (await import(url)).playWave(), path);
  await page.waitForFunction(
    async (url) => {
      const state = (await import(url)).animation();
      return state?.id === "wave" && state.progress > 0.35;
    },
    path,
    { timeout: 30000 },
  );
  await page.screenshot({ path: info.outputPath("wave.png") });
  expect(packaged).toEqual([]);
  expect(
    await page.evaluate(async (url) => (await import(url)).stopWave(), path),
  ).toEqual({ current: null, waveReads: 1 });
});
