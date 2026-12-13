import { test, expect } from "../../fixtures/electron";
import { registerSettingsUISuite } from "../shared/settings.suites";

registerSettingsUISuite(test, "electron");

test("@electron saves appearance through the native profile without a manual flush", async ({
  page,
  seedSettingsAppState,
  openSettings,
}) => {
  await seedSettingsAppState({ uiConfig: { enableColoredIcons: false } });
  const appearance = async () => {
    await openSettings();
    const panel = page.getByTestId("settings-panel");
    await panel
      .getByRole("button", { name: "Appearance", exact: true })
      .click();
    return panel.getByTestId("toggle-use-colored-icons");
  };
  const toggle = await appearance();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const reply = await Reflect.get(
            globalThis,
            "electron",
          ).profileSettings({ op: "read" });
          return reply.values?.uiConfig?.enableColoredIcons;
        }),
      { timeout: 10000 },
    )
    .toBe(true);
  await page.reload();
  await expect(await appearance()).toHaveAttribute("aria-checked", "true");
});
