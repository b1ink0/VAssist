import { expect, test } from "bun:test";
import {
  androidProfileBridge,
  type ProfilePort,
} from "../../src/storage/android/profileBridge";
import { ProfileClient } from "../../src/storage/profile/settings";
import {
  DefaultAIConfig,
  DefaultTTSConfig,
  DefaultSTTConfig,
} from "../../src/config/aiConfig";
import { DefaultUIConfig } from "../../src/config/uiConfig";

function channel() {
  let receive: Parameters<ProfilePort["addEventListener"]>[1];
  const sent: Array<Record<string, unknown>> = [];
  const bridge = androidProfileBridge({
    addEventListener(_, fn) {
      receive = fn;
    },
    postMessage(text) {
      sent.push(JSON.parse(text));
    },
  });
  const reply = (data: unknown) =>
    receive({ data: JSON.stringify(data) } as MessageEvent<string>);
  return { bridge, reply, sent };
}

test("Android profile messages preserve optional settings, null and Unicode", async () => {
  const { bridge, reply, sent } = channel();
  const values = {
    uiConfig: DefaultUIConfig,
    aiConfig: DefaultAIConfig,
    ttsConfig: DefaultTTSConfig,
    sttConfig: DefaultSTTConfig,
    setupState: {
      currentStep: 2,
      completedSteps: [1],
      setupCompleted: false,
      setupData: { language: "हिन्दी", nested: [null, undefined, "undefined"] },
    },
  };
  for (const [key, value] of Object.entries(values)) {
    const pending = bridge({
      op: "write",
      key: key as keyof typeof values,
      revision: 0,
      value,
      previous: undefined,
    });
    const encoded = sent.at(-1)!;
    expect(typeof encoded.value).toBe("string");
    reply({
      id: encoded.id,
      result: { revision: 1, values: { [key]: encoded.value } },
    });
    expect(await pending).toStrictEqual({
      revision: 1,
      values: { [key]: value },
    });
  }
  const remove = bridge({
    op: "write",
    revision: 1,
    key: "aiConfig",
    value: undefined,
    previous: values.aiConfig,
  });
  const last = sent.at(-1)!;
  expect(last).not.toHaveProperty("value");
  expect(last.previous).toEqual(sent.find((x) => x.key === "aiConfig")?.value);
  reply({ id: last.id, result: { revision: 2, values: {} } });
  await remove;
});

test("Android correlates replies and rejects invalid changes before sending", async () => {
  const { bridge, reply, sent } = channel();
  const first = bridge({ op: "read" });
  const second = bridge({ op: "read", knownRevision: 1 });
  reply({ id: sent[1]?.id, result: "unchanged" });
  reply({ id: sent[0]?.id, error: "conflict" });
  expect(await second).toBe("unchanged");
  await expect(first).rejects.toThrow("another window");
  await expect(
    bridge({
      op: "write",
      key: "setupState",
      value: DefaultUIConfig,
      previous: undefined,
      revision: 1,
    }),
  ).rejects.toThrow("Invalid");
  await expect(
    bridge({
      op: "write",
      revision: 0,
      key: "uiConfig",
      value: { theme: "dark", image: new Blob() },
      previous: undefined,
    }),
  ).rejects.toThrow("Unsupported");
  expect(sent).toHaveLength(2);
});

test("Android storage failures never switch an existing native client to stale IndexedDB", async () => {
  const { bridge, reply, sent } = channel();
  const client = new ProfileClient(bridge);
  const read = client.read();
  await new Promise((resolve) => setTimeout(resolve, 0));
  reply({ id: sent[0]?.id, error: "storage" });
  await expect(read).rejects.toThrow("unavailable");
  expect(sent).toHaveLength(1);
});

test("missing native Android bridge fails closed", async () => {
  await expect(
    new ProfileClient(androidProfileBridge(undefined)).read(),
  ).rejects.toThrow("bridge unavailable");
});
