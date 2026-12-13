import { createServer, type Server } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { AIService } from "../../src/services/ai/AIService";
import { expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { LocalAIServer } from "../../electron/server/http-server";
import { createLocalServerManager } from "../../electron/main/services/localServerManager";
import { XrSessionHost } from "../../electron/main/xr/XrSessionHost";
import { limitChatOutput } from "../../electron/server/chatBudget";

test("chat refresh reuses the scene, preserves assets and recovers after a failed read", async () => {
  let scenes = 0;
  const host = new XrSessionHost(".", ".", async () => {
    scenes++;
    return {
      snapshot: { model: { id: "test" }, chatRevision: 1 },
      assets: [{ id: "asset", type: "image/png" }],
    } as any;
  });
  const first = await host.refresh();
  await expect(
    host.refresh(undefined, async () => {
      throw Error("detached");
    }),
  ).rejects.toThrow("detached");
  const next = await host.refresh(undefined, async () => ({ chatRevision: 4 }));
  expect(next.model).toBe(first.model);
  expect(next.chatRevision).toBe(4);
  expect(next.revision).toBe(first.revision + 1);
  expect(scenes).toBe(1);
  host.dispose();
});

test("listener shutdown cancels generation before disposal, then serves health after restart", async () => {
  const server = new LocalAIServer();
  server.port = 0;
  server.host = "127.0.0.1";
  const response = new EventEmitter() as any;
  response.status = () => ({ json() {} });
  const order: string[] = [];
  Object.assign(server, {
    handleNodeCompletion: async (
      _req: unknown,
      _res: unknown,
      signal: AbortSignal,
    ) => {
      await new Promise((resolve) =>
        signal.addEventListener("abort", resolve, { once: true }),
      );
      order.push("settled");
    },
    llamaModel: {
      dispose: async () => {
        order.push("disposed");
      },
    },
  });
  try {
    await server.start();
    const request = {
      body: {
        llmEngine: "node-llama-cpp",
        messages: [{ role: "user", content: "hi" }],
      },
    } as any;
    const job = server.handleChatCompletion(request, response);
    await server.stop();
    await job;
    expect(order).toEqual(["settled", "disposed"]);
    expect(server.idleTimer).toBeNull();
    await server.start();
    expect(server.idleTimer).toBeTruthy();
    const { port } = (server.server as any).address();
    const health = await fetch("http://127.0.0.1:" + port + "/health");
    expect(health.ok).toBe(true);
    await health.text();
  } finally {
    await server.stop();
  }
});

test("IPC start, stop and retry run in submission order across delayed initialization", async () => {
  const events: string[] = [];
  const handlers = new Map();
  let running = false;
  class Listener {
    async initialize() {
      events.push("init");
      await Promise.resolve();
    }
    async start() {
      events.push("start");
      running = true;
    }
    async stop() {
      events.push("stop");
      running = false;
    }
    getStatus() {
      return { running };
    }
  }
  const manager = createLocalServerManager({
    LocalAIServer: Listener,
    fs,
    path,
    baseDir: ".",
    getModelsDir: () => ".",
  } as any);
  manager.registerIPCHandlers({
    handle: (channel: string, callback: unknown) =>
      handlers.set(channel, callback),
  } as any);
  await Promise.all(
    ["start", "stop", "start"].map((command) =>
      handlers.get("server:" + command)({}),
    ),
  );
  expect(events).toEqual(["init", "start", "stop", "init", "start"]);
  expect(running).toBe(true);
  await manager.stopIfRunning();
});

test("native bootstrap and renderer share one listener and recover from a conflicting rebind", async () => {
  const reserve = async () => {
    const socket = createServer();
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.listen(0, "127.0.0.1", resolve);
    });
    return { socket, port: (socket.address() as { port: number }).port };
  };
  const release = (socket: Server) =>
    new Promise<void>((resolve) => socket.close(() => resolve()));
  const busy = await reserve();
  const free = await reserve();
  await release(free.socket);
  const handlers = new Map();
  let instance: LocalAIServer | undefined;
  class ObservedServer extends LocalAIServer {
    constructor() {
      super();
      instance = this;
    }
  }
  const manager = createLocalServerManager({
    LocalAIServer: ObservedServer,
    fs,
    path,
    baseDir: ".",
    getModelsDir: () => ".",
  } as any);
  manager.registerIPCHandlers({
    handle: (name: string, cb: unknown) => handlers.set(name, cb),
  } as any);
  const config = {
    serverPort: free.port,
    decisionBackend: "cpu",
    decisionContextSize: 1234,
  };
  try {
    const [boot, attach] = await Promise.all([
      manager.bootstrap({ ...config, threads: undefined }),
      handlers.get("server:start")({}, config),
    ]);
    expect(boot.success).toBe(true);
    expect(attach.attached).toBe(true);
    expect(instance?.config.decision.contextSize).toBe(1234);
    expect(instance?.config.decision.backend).toBe("cpu");
    const first = instance?.server;
    const update = await handlers.get("server:start")(
      {},
      { ...config, decisionContextSize: 2048 },
    );
    expect(update.success).toBe(true);
    expect(instance?.server).toBe(first);
    expect(instance?.config.decision.contextSize).toBe(2048);
    const conflict = await handlers.get("server:start")(
      {},
      { serverPort: busy.port },
    );
    expect(conflict.success).toBe(false);
    expect((await handlers.get("server:status")()).error).toContain(
      String(busy.port),
    );
    await release(busy.socket);
    expect(
      (await handlers.get("server:start")({}, { serverPort: busy.port }))
        .success,
    ).toBe(true);
    expect((await fetch("http://127.0.0.1:" + busy.port + "/health")).ok).toBe(
      true,
    );
    expect((await handlers.get("server:status")()).error).toBeNull();
  } finally {
    if (busy.socket.listening) await release(busy.socket);
    await manager.stopIfRunning();
  }
});

test("host budgets media and tools without removing tool results or counting base64 as text", () => {
  const messages = [
    {
      role: "user",
      content: [{ type: "image_url", image_url: { url: "x".repeat(50000) } }],
    },
    { role: "assistant", tool_calls: [{ id: "a" }] },
    { role: "tool", content: "yes" },
  ];
  const limit = limitChatOutput(
    { messages, tools: [{ name: "test" }] },
    1024,
    2048,
  );
  expect(limit).toBeGreaterThan(400);
  expect(limit).toBeLessThan(512);
  expect(messages.length).toBe(3);
  expect(() => limitChatOutput({ messages }, 512, 2048)).toThrow("context");
  expect(() => limitChatOutput({ messages, max_tokens: -1 }, 0, 2048)).toThrow(
    "Invalid",
  );
});

test("the desktop gateway rejects an empty model before allocating and allows a retry", async () => {
  const directory = mkdtempSync(join(tmpdir(), "vassist-load-"));
  const modelPath = join(directory, "fixture.gguf");
  const server = new LocalAIServer();
  const free = spyOn(os, "freemem").mockReturnValue(4 * 1024 ** 3);
  let allocations = 0;
  server.loadModel = async () => {
    allocations++;
  };
  server.config.llm.modelPath = modelPath;
  try {
    writeFileSync(modelPath, "");
    await expect(server.ensureModelLoaded()).rejects.toThrow("empty model");
    expect(allocations).toBe(0);
    expect(server.isLoadingModel).toBe(false);
    expect(server.loadPromise).toBeNull();
    writeFileSync(modelPath, "fixture");
    free.mockReturnValue(128 * 1024 ** 2);
    await expect(server.ensureModelLoaded()).rejects.toThrow("Free memory");
    expect(allocations).toBe(0);
    free.mockReturnValue(4 * 1024 ** 3);
    server.config.llm.contextSize = 64;
    await server.ensureModelLoaded();
    expect(allocations).toBe(1);
  } finally {
    free.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("memory figures cannot be mistaken for HTTP status codes", async () => {
  const ai = new AIService();
  const message = "503 Safe loading estimates 4290 MiB. 4010 MiB available.";
  Object.assign(ai, {
    provider: "desktop-local",
    config: { model: "local" },
    client: {
      chat: {
        completions: {
          create: async () => {
            throw new Error(message);
          },
        },
      },
    },
  });
  const result = await ai.sendMessage([{ role: "user", content: "hello" }]);
  expect(result.error?.message).toBe(message);
});
