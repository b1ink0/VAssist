import { DEFAULT_SERVICE_PORTS } from "../../../src/config/serviceEndpoints";
import { _electron as electron, test, expect } from "@playwright/test";
import { once } from "node:events";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

test("desktop listener follows the persisted profile across process restarts", async () => {
  test.skip(
    !process.env.VASSIST_TEST_STARTUP,
    "Needs a current desktop test build",
  );
  test.setTimeout(150000);
  const profile = await mkdtemp(join(tmpdir(), "vassist-launch-"));
  try {
    const entry = join(profile, "startup.cjs");
    await build({
      entryPoints: ["tests/hosts/desktop-startup.ts"],
      outfile: entry,
      platform: "node",
      format: "cjs",
    });
    for (const [phase, next] of [
      ["first", "openai"],
      ["remote", "desktop-local"],
      ["local", null],
    ] as const) {
      const application = await electron.launch({
        args: ["--user-data-dir=" + profile, entry],
        env: {
          ...process.env,
          VITE_DEV_SERVER_URL: "",
          VITE_VASSIST_TEST_MODE: "1",
          PW_STARTUP_PROFILE: profile,
          PW_STARTUP_PORT: String(DEFAULT_SERVICE_PORTS.server),
          PW_DESKTOP_MAIN: resolve(
            process.env.PW_DESKTOP_MAIN || "dist-desktop/app.js",
          ),
        },
      });
      try {
        const timeline = () =>
          application.evaluate(
            () =>
              Reflect.get(globalThis, "startupTimeline") as Array<{
                event: string;
                ms: number;
                ok: boolean;
              }>,
          );
        const appPage = () =>
          application
            .windows()
            .find((page) =>
              page.url().startsWith("app://./electron/index.html"),
            );
        await expect
          .poll(() => Boolean(appPage()), { timeout: 20000 })
          .toBe(true);
        const main = appPage()!;
        await main.waitForFunction(() =>
          Boolean(Reflect.get(globalThis, "__VASSIST_TEST_API__")),
        );
        const provider = await main.evaluate(async () => {
          const reply = await Reflect.get(
            globalThis,
            "electron",
          ).profileSettings({ op: "read" });
          return reply.values?.aiConfig?.provider;
        });
        expect(provider).toBe(
          phase === "first"
            ? undefined
            : phase === "remote"
              ? "openai"
              : "desktop-local",
        );
        const route = phase === "remote" ? "server:stop" : "server:start";
        await expect
          .poll(
            async () =>
              (await timeline()).some((x) => x.event.endsWith(":done")),
            { timeout: 25000 },
          )
          .toBe(true);
        const running = await main.evaluate(
          async () =>
            (await Reflect.get(globalThis, "electron").server.getStatus())
              .running,
        );
        const times = await timeline();
        console.log(phase, JSON.stringify(times));
        expect(
          times
            .filter(
              (x) => x.event === "server:start" || x.event === "server:stop",
            )
            .map((x) => x.event),
        ).toEqual([route]);
        expect(times.every((x) => x.ok)).toBe(true);
        expect(running).toBe(phase !== "remote");
        const events = times.map(({ event }) => event);
        expect(events.filter((event) => event === "listening")).toHaveLength(
          phase === "remote" ? 0 : 1,
        );
        if (phase === "local") {
          expect(events.indexOf("listening")).toBeLessThan(
            events.indexOf("window"),
          );
          expect(events).toContain("attached");
          expect(
            (
              await fetch(
                "http://127.0.0.1:" + DEFAULT_SERVICE_PORTS.server + "/health",
              )
            ).ok,
          ).toBe(true);
        }
        if (next) {
          await main.evaluate(async (provider) => {
            await Reflect.get(
              globalThis,
              "__VASSIST_TEST_API__",
            ).seedCompletedAppState({
              clearFirst: false,
              uiConfig: {
                enableModelLoading: false,
                toolbar: { enabled: false },
              },
              aiConfig: {
                provider,
                decision: { enabled: false },
                "desktop-local": {
                  shareOnNetwork: false,
                  backend: "auto",
                },
              },
              ttsConfig: { provider: "openai", enabled: false },
              sttConfig: { provider: "openai", enabled: false },
            });
          }, next);
        }
        const snapshot = await main.evaluate(async () => {
          const reply = await Reflect.get(
            globalThis,
            "electron",
          ).profileSettings({ op: "read" });
          return {
            provider: reply.values?.aiConfig?.provider,
            ready: reply.values?.setupState?.setupCompleted,
            revision: reply.revision,
          };
        });
        expect(snapshot.provider).toBe(next ?? "desktop-local");
        expect(snapshot.ready).toBe(true);
        expect(snapshot.revision).toBeGreaterThan(0);
      } finally {
        await application.evaluate(({ app }) => {
          Reflect.set(app, "isQuitting", true);
        });
        const child = application.process();
        // Playwright can disconnect before the OS process finishes flushing its profile.
        const exited =
          child.exitCode === null && child.signalCode === null
            ? once(child, "exit")
            : undefined;
        const timeout = setTimeout(() => child.kill(), 10000);
        try {
          await application.close();
          await exited;
          expect(child.exitCode).toBe(0);
        } finally {
          clearTimeout(timeout);
        }
      }
    }
  } finally {
    await rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 200,
    });
  }
});
