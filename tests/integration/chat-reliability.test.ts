import { ReplySpeech } from "../../src/services/chat/ReplySpeech";
import { runGeneration } from "../../src/services/chat/GenerationRunner";
import { ChatSessionRuntime } from "../../src/services/chat/ChatSessionRuntime";
import { LocalAIServer } from "../../electron/server/http-server";
import { EventEmitter } from "node:events";
import { expect, test } from "bun:test";
import { ChatService } from "../../src/services/chat/ChatService";
import { ChatHistoryService } from "../../src/services/chat/ChatHistoryService";
import { AIService } from "../../src/services/ai/AIService";
import OllamaClient from "../../src/services/ai/OllamaClient";
import { budgetLocalContext } from "../../src/services/ai/localContext";

test("local context keeps recent complete turns and the system prompt", () => {
  const messages = [
    { role: "system", content: "instructions" },
    { role: "user", content: "old".repeat(500) },
    { role: "assistant", content: "old reply" },
    { role: "user", content: "recent" },
    { role: "assistant", content: "recent reply" },
    { role: "user", content: "next" },
  ];
  const budget = budgetLocalContext(messages, {
    contextSize: 256,
    maxTokens: 128,
  });
  expect(budget.messages).toEqual([messages[0], ...messages.slice(3)]);
  expect(budget.maxTokens).toBe(128);
  expect(messages).toHaveLength(6);
  expect(
    budgetLocalContext(messages, { contextSize: 0, maxTokens: 128 }).messages,
  ).toBe(messages);
});

test("a full-window output ceiling still allows a recent exchange", () => {
  const messages = [
    { role: "user", content: "one" },
    { role: "assistant", content: "two" },
    { role: "user", content: "why" },
  ];
  const budget = budgetLocalContext(messages, {
    contextSize: 256,
    maxTokens: 256,
  });
  expect(budget.messages).toEqual(messages);
  expect(budget.maxTokens).toBe(213);
});

test("local budget accounts for media, Unicode and unsupported message layouts", () => {
  const config = { contextSize: 1024, maxTokens: 1000 };
  const latest = { role: "user", content: "猫".repeat(30), images: ["photo"] };
  const result = budgetLocalContext([latest], config);
  expect(result.maxTokens).toBe(448);
  expect(result.messages[0]).toBe(latest);
  expect(config.maxTokens).toBe(1000);
  const tool = [{ role: "tool", content: "result" }, latest];
  expect(budgetLocalContext(tool, config).messages).toBe(tool);
  expect(() =>
    budgetLocalContext([{ ...latest, content: "猫".repeat(1000) }], config),
  ).toThrow("context window");
});

test("desktop sends the bounded payload and preserves the saved profile", async () => {
  const ai = new AIService();
  const config = {
    model: "local",
    contextSize: 256,
    maxTokens: 256,
    tokenLimitParameter: "max_completion_tokens",
  };
  let payload: any;
  Object.assign(ai, {
    provider: "desktop-local",
    config,
    client: {
      chat: {
        completions: {
          create: async (body: unknown) => {
            payload = body;
            return [
              {
                choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
              },
            ];
          },
        },
      },
    },
  });
  const result = await ai.sendMessage([
    { role: "user", content: "old", images: ["obsolete"] },
    { role: "assistant", content: "old answer" },
    { role: "user", content: "new" },
  ]);
  expect(result.success).toBe(true);
  expect(payload.messages).toEqual([{ role: "user", content: "new" }]);
  expect(payload.max_completion_tokens).toBe(231);
  expect(config.maxTokens).toBe(256);
});

test("invalid imports leave the live branch editable and failed replies stay out of prompts", () => {
  const chat = new ChatService();
  const first = chat.addMessage("user", "first");
  chat.addMessage("assistant", "partial");
  chat.setResponseState("draft");
  expect(chat.getFormattedMessages()).toHaveLength(1);
  chat.setResponseState("failed");
  expect(() =>
    chat.importTree({ ...chat.exportTree(), activePath: ["root", "missing"] }),
  ).toThrow();
  chat.addMessage("user", "next");
  expect(chat.getFormattedMessages().map((m) => m.content)).toEqual([
    "first",
    "next",
  ]);
  chat.editMessage(first, "edited");
  expect(chat.getLastMessage()?.content).toBe("edited");
  chat.switchBranch("root", 0);
  expect(chat.getLastMessage()?.content).toBe("next");
});

test("tree saves reuse media, reject failed writes and keep history reads isolated", async () => {
  const records = new Map();
  const files = new Map();
  const chat = new ChatService();
  const history = new ChatHistoryService({
    chatService: chat,
    storageProxy: {
      chatLoad: async (id: string) => records.get(id),
      chatSave: async (id: string, value: unknown) => records.set(id, value),
      chatGetAll: async () => Object.fromEntries(records),
      chatRemove: async (id: string) => records.delete(id),
      chatClear: async () => records.clear(),
      fileSave: async (id: string, value: { data: string }) => {
        if (value.data === "bad") throw new Error("disk full");
        files.set(id, value);
      },
      fileLoad: async (id: string) => files.get(id),
      fileRemove: async (id: string) => files.delete(id),
    } as any,
  });
  const save = () =>
    history.saveChat({ chatId: "a", title: "A", chatService: chat });
  chat.addMessage("user", "photo", ["image"]);
  await Promise.all([save(), save()]);
  expect(files.size).toBe(1);
  chat.addMessage("user", "broken", ["staged", "bad"]);
  await expect(save()).rejects.toThrow("disk full");
  expect(files.size).toBe(1);
  chat.clear();
  chat.addMessage("user", "other");
  expect((await history.loadChat("a")).messageCount).toBe(1);
  expect(chat.getLastMessage()?.content).toBe("other");
  await history.deleteChat("a");
  expect(files.size).toBe(0);
  files.set("avatar", {});
  chat.addMessage("user", "again", ["photo"]);
  await save();
  await history.clearAll();
  expect([...files.keys()]).toEqual(["avatar"]);
});

test("Android follow-up omits past bytes and rejects an interrupted stream", async () => {
  const ai = new AIService();
  let payload: any;
  Object.assign(ai, {
    provider: "android-local",
    config: { model: "local" },
    client: {
      chat: {
        completions: {
          create: async (body: unknown) => {
            payload = body;
            return [
              {
                choices: [
                  { delta: { content: "partial" }, finish_reason: null },
                ],
              },
            ];
          },
        },
      },
    },
  });
  const messages = [
    {
      role: "user",
      content: "photo",
      images: ["old-image"],
      audios: ["old-audio"],
    },
    { role: "assistant", content: "answer" },
    { role: "user", content: "follow up" },
  ];
  const result = await ai.sendMessage(messages);
  expect(result.success).toBe(false);
  expect(payload.messages[0]).toEqual({
    role: "user",
    content: "photo[image]",
  });
  expect(messages[0]?.images).toEqual(["old-image"]);
});

test("a cancelled request cannot clear its successor's controller", async () => {
  const ai = new AIService();
  const pending: Array<() => void> = [];
  Object.assign(ai, {
    provider: "android-local",
    config: { model: "local" },
    client: {
      chat: {
        completions: {
          create: () =>
            new Promise((resolve) => pending.push(() => resolve([]))),
        },
      },
    },
  });
  const old = ai.sendMessage([]);
  ai.abortRequest();
  const current = ai.sendMessage([]);
  pending[0]!();
  expect((await old).cancelled).toBe(true);
  expect(ai.isGenerating()).toBe(true);
  ai.abortRequest();
  pending[1]!();
  expect((await current).cancelled).toBe(true);
});

test("Ollama requires a terminal record even without a trailing newline", async () => {
  const client = new OllamaClient("", {} as any);
  async function read(done: boolean) {
    const body = new Response(JSON.stringify({ done })).body!;
    return Array.fromAsync(client["readStream"](body));
  }
  await expect(read(false)).rejects.toThrow("before completion");
  expect(await read(true)).toHaveLength(1);
});

test("desktop rejects competing sequence users and releases the slot on disconnect", async () => {
  const server = new LocalAIServer();
  const request = {
    body: {
      llmEngine: "node-llama-cpp",
      messages: [{ role: "user", content: "hi" }],
    },
  } as any;
  const response = new EventEmitter() as any;
  response.status = (status: number) => ({ json: () => status });
  let started = 0;
  Object.assign(server, {
    handleNodeCompletion: async (
      _req: unknown,
      _res: unknown,
      signal: AbortSignal,
    ) => {
      started++;
      await new Promise((resolve) =>
        signal.addEventListener("abort", resolve, { once: true }),
      );
    },
  });
  const first = server.handleChatCompletion(request, response);
  expect(await server.handleChatCompletion(request, response)).toBe(503);
  response.emit("close");
  await first;
  const next = server.handleChatCompletion(request, response);
  response.emit("close");
  await next;
  expect(started).toBe(2);
});

test("desktop releases model weights if context allocation fails", async () => {
  let disposed = false;
  const server = new LocalAIServer({
    loadLlamaApi: async () => ({
      LlamaChat: class {},
      getLlama: async () => ({
        loadModel: async () => ({
          createContext: async () => {
            throw new Error("allocation failed");
          },
          dispose: async () => {
            disposed = true;
          },
        }),
      }),
    }),
  });
  await expect(server.loadModel()).rejects.toThrow("allocation failed");
  expect(disposed).toBe(true);
  expect(server.llamaModel).toBeNull();
});

test("a long branch uses bounded lookups for the streaming row", () => {
  const chat = new ChatService();
  for (let i = 0; i < 2000; i++) chat.addMessage("user", String(i));
  let lookups = 0;
  const find = chat._findNode.bind(chat);
  chat._findNode = (id) => {
    lookups++;
    return find(id);
  };
  expect(chat.getLastMessage()?.content).toBe("1999");
  expect(lookups).toBeLessThanOrEqual(2);
  lookups = 0;
  expect(chat.getMessages()).toHaveLength(2000);
  expect(lookups).toBeLessThanOrEqual(4000);
});

test("tree search includes alternate branches and lost acknowledgments are verified", async () => {
  const chat = new ChatService();
  let stored: any;
  const history = new ChatHistoryService({
    storageProxy: {
      chatSave: async (_id: string, record: unknown) => {
        stored = record;
        throw Error("bridge closed");
      },
      chatLoad: async () => stored,
      chatGetAll: async () => ({ a: stored }),
    } as any,
  });
  const id = chat.addMessage("user", "hidden branch");
  chat.editMessage(id, "replacement");
  const save = history.saveChat({
    chatId: "a",
    title: "Test",
    chatService: chat,
  });
  chat.addMessage("assistant", "late mutation");
  expect(await save).toBe("a");
  expect(await history.searchChats("HIDDEN")).toHaveLength(1);
  expect(await history.searchChats("late mutation")).toHaveLength(0);
  expect(await history.searchChats("replacement")).toHaveLength(1);
});

test("deep snapshots save and restore without recursive service calls", async () => {
  const chat = new ChatService();
  for (let i = 0; i < 5000; i++) chat.addMessage("user", String(i));
  const history = new ChatHistoryService({
    storageProxy: { chatSave: async () => true } as any,
  });
  await history.saveChat({ chatId: "deep", title: "Test", chatService: chat });
  const loaded = await history.loadChat("deep");
  const restored = new ChatService();
  restored.importTree(loaded.chatService);
  expect(restored.getLastMessage()?.content).toBe("4999");
});

test("a generation shares one cancellation signal and leaves the successor active", () => {
  const session = new ChatSessionRuntime({ setState() {} } as any);
  const run = session.generation();
  expect(session.generation().signal).toBe(run.signal);
  session.cancel();
  expect(run.isCurrent()).toBe(false);
  expect(session.generation().isCurrent()).toBe(true);
});

for (const input of ["text", "voice"] as const) {
  test(
    input +
      " uses the session checkpoint and recovers an unfinished attempt once",
    async () => {
      const chat = new ChatService();
      const session = new ChatSessionRuntime({
        setState() {},
        getState: () => ({ openChat() {} }),
      } as any);
      const phases: string[] = [];
      session.registerGenerationHandler(async (command) => {
        if (command.type !== "send" || !command.input)
          throw Error("Expected send");
        const {
          text,
          images = null,
          audios: audio = null,
          input: kind,
        } = command;
        expect(kind).toBe(input);
        chat.addMessage("user", text, images, audio);
        await runGeneration(
          chat,
          kind,
          session.generation().signal,
          async (phase) => {
            phases.push(phase);
            const snapshot = structuredClone(chat.exportTree());
            const restored = new ChatService();
            expect(restored.importTree(snapshot)).toBe(phase === "accepted");
            expect(restored.importTree(restored.exportTree())).toBe(false);
          },
          async (turn) => {
            expect(phases).toEqual(["accepted"]);
            chat.addMessage("assistant", "partial");
            chat.setResponseState("draft");
            session.cancel();
            expect(turn.isCurrent()).toBe(false);
            await turn.settle("completed");
          },
        );
      });
      await session.execute({ type: "send", input, text: "hello" });
      expect(phases).toEqual(["accepted", "terminal"]);
      expect(chat.exportTree().tree.branches[0]?.generations?.[0]?.status).toBe(
        "cancelled",
      );
    },
  );
}

test("speech waits for capacity and cannot change a committed reply on stop", async () => {
  const chat = new ChatService();
  chat.addMessage("user", "hello");
  const controller = new AbortController();
  const phases: string[] = [];
  const clips: string[] = [];
  let ready = () => {};
  let capacity = false;
  await runGeneration(
    chat,
    "voice",
    controller.signal,
    async (phase) => {
      phases.push(phase);
    },
    async (turn) => {
      const speech = new ReplySpeech(
        {
          available: () => capacity,
          subscribe: (fn) => {
            ready = fn;
            return () => {};
          },
          enqueue: async (text) => {
            clips.push(text);
            return true;
          },
          complete: () => {
            throw Error("cancelled speech must not complete");
          },
        },
        turn.id,
        turn.signal,
      );
      chat.addMessage("assistant", "Hello. Bye.");
      chat.setResponseState("draft");
      speech.push("Hello. Bye.");
      await turn.settle("completed");
      const done = speech.finish();
      expect(phases).toEqual(["accepted", "terminal"]);
      expect(clips).toEqual([]);
      capacity = true;
      ready();
      controller.abort();
      await done;
      expect(clips).toEqual(["Hello."]);
    },
  );
  expect(chat.exportTree().tree.branches[0]?.generations?.[0]?.status).toBe(
    "completed",
  );
});

test("a rejected draft preserves the revision for the terminal checkpoint", async () => {
  const chat = new ChatService();
  let record: any = null;
  let fail = false;
  const history = new ChatHistoryService({
    storageProxy: {
      chatLoad: async () => structuredClone(record),
      chatSave: async (_id: string, next: any, expected: string | null) => {
        if (fail) throw Error("draft rejected");
        expect(expected).toBe(record?.metadata.writeId ?? null);
        record = structuredClone(next);
        return true;
      },
    } as any,
  });
  const save = () =>
    history.saveChat({ chatId: "draft", chatService: chat, title: "Draft" });
  chat.addMessage("user", "hello");
  const turn = chat.beginGeneration("voice");
  await save();
  const reply = chat.addMessage("assistant", "part");
  chat.setResponseState("draft");
  expect(chat.exportTree().tree.branches[0]?.generations?.[0]?.replyId).toBe(
    reply,
  );
  fail = true;
  await expect(save()).rejects.toThrow("draft rejected");
  fail = false;
  chat.updateLastMessage("complete");
  turn.finish("completed");
  chat.setResponseState("complete");
  await save();
  expect(record.chatService.tree.branches[0].branches[0].content).toBe(
    "complete",
  );
});

test("cancellation waits for storage even when a provider never returns", async () => {
  const chat = new ChatService();
  chat.addMessage("user", "stop");
  const controller = new AbortController();
  let finished = false;
  let release!: () => void;
  const write = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const active = new Promise<void>((resolve) => {
    started = resolve;
  });
  const request = runGeneration(
    chat,
    "voice",
    controller.signal,
    async (phase) => {
      if (phase === "terminal") await write;
    },
    async (turn) => {
      started();
      await new Promise<void>(() => {});
      if (turn.isCurrent()) throw Error("stale provider");
    },
  ).then(() => {
    finished = true;
  });
  await active;
  controller.abort();
  await Promise.resolve();
  expect(finished).toBe(false);
  release();
  await request;
  expect(finished).toBe(true);
  expect(chat.exportTree().tree.branches[0]?.generations?.[0]?.status).toBe(
    "cancelled",
  );
});
