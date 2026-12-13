import { test, expect } from "../../fixtures/electron";

test("@electron exports and restores a decodable image through Settings", async ({
  electronApp,
  page,
  seedSettingsAppState,
  openSettings,
}, info) => {
  await seedSettingsAppState({});
  const archive = info.outputPath("profile.zip");
  await electronApp.evaluate(({ session }, path) => {
    session.defaultSession.once("will-download", (_, item) => {
      item.setSavePath(path);
      item.once("done", (_, state) =>
        Reflect.set(globalThis, "backupDownload", state),
      );
    });
  }, archive);
  await page.evaluate(async () => {
    const send = Reflect.get(globalThis, "electron").profileCatalog;
    const canvas = document.createElement("canvas");
    canvas.width = 13;
    canvas.height = 7;
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!)),
    );
    await send(
      {
        op: "write",
        token: "sample",
        role: "data",
        size: blob.size,
        mime: blob.type,
        offset: 0,
      },
      await blob.arrayBuffer(),
    );
    await send({
      op: "save",
      token: "sample",
      id: "sample",
      kind: "image",
      metadata: "{}",
      roles: ["data"],
    });
  });
  await openSettings();
  const panel = page.getByTestId("settings-panel");
  await panel.getByRole("button", { name: "Data & help", exact: true }).click();
  await panel.getByRole("button", { name: "Export", exact: true }).click();
  await expect
    .poll(() =>
      electronApp.evaluate(() => Reflect.get(globalThis, "backupDownload")),
    )
    .toBe("completed");
  await page.evaluate(() =>
    Reflect.get(globalThis, "electron").profileCatalog({
      op: "remove",
      id: "sample",
    }),
  );
  const chooser = page.waitForEvent("filechooser");
  await panel.getByRole("button", { name: "Import", exact: true }).click();
  const reload = page.waitForEvent("domcontentloaded");
  await (await chooser).setFiles(archive);
  await reload;
  const size = await page.evaluate(async () => {
    const send = Reflect.get(globalThis, "electron").profileCatalog;
    const [image] = await send({ op: "list", kind: "image" });
    const [component] = image.components;
    const data = await send({
      op: "read",
      reader: "restored",
      id: image.id,
      role: "data",
      hash: component.hash,
      offset: 0,
      size: component.size,
    });
    const bitmap = await createImageBitmap(
      new Blob([data], { type: component.mime }),
    );
    return [bitmap.width, bitmap.height];
  });
  expect(size).toEqual([13, 7]);
});
