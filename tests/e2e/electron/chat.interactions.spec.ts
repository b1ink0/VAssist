import {
  enableFakeLanguageModel,
  readPersistedChatMessages,
  readPersistedChats,
} from "../../helpers/testApi";
import { test, expect } from "../../fixtures/electron";
import { registerChatInteractionsSuite } from "../shared/chat.suites";

registerChatInteractionsSuite(test, "electron");

test("@electron keeps the user turn if reloaded before the provider replies", async ({
  page,
  seedCompletedAppState,
  openChat,
  openHistory,
}) => {
  await enableFakeLanguageModel(page);
  await seedCompletedAppState();
  await openChat();
  await page.evaluate(() => {
    Reflect.set(globalThis, "beforeFakeReply", () => {
      Reflect.set(globalThis, "providerWaiting", true);
      return new Promise(() => {});
    });
  });
  const prompt = "Keep this unfinished turn";
  await page.getByTestId("chat-input-textarea").fill(prompt);
  await page.getByTestId("chat-send-button").click();
  await page.waitForFunction(
    () => Reflect.get(globalThis, "providerWaiting"),
    undefined,
    { timeout: 8000 },
  );
  await page.reload();
  const chats = await readPersistedChats(page);
  expect(chats).toHaveLength(1);
  const messages = await readPersistedChatMessages(page, chats[0]!.chatId);
  expect(messages.map((m) => m.content)).toEqual([prompt]);
  const attempt = messages[0]!.generations![0]!;
  expect(attempt.status).toBe("accepted");
  await openHistory();
  await page.getByTestId("chat-history-item-" + chats[0]!.chatId).click();
  await expect
    .poll(
      async () =>
        (await readPersistedChatMessages(page, chats[0]!.chatId))[0]
          ?.generations?.[0],
    )
    .toMatchObject({ id: attempt.id, status: "interrupted" });
});

test("@electron recovers a partial draft after reload", async ({
  page,
  seedCompletedAppState,
  openChat,
  openHistory,
}) => {
  await enableFakeLanguageModel(page);
  await seedCompletedAppState();
  await openChat();
  await page.evaluate(() => {
    Reflect.set(globalThis, "afterFakeChunk", () => new Promise(() => {}));
  });
  await page
    .getByTestId("chat-input-textarea")
    .fill("Save my unfinished answer");
  await page.getByTestId("chat-send-button").click();
  await expect
    .poll(async () => (await readPersistedChats(page))[0]?.messageCount, {
      timeout: 12000,
    })
    .toBe(2);
  const id = (await readPersistedChats(page))[0]!.chatId;
  await page.reload();
  const draft = (await readPersistedChatMessages(page, id))[1]!;
  expect(draft.responseState).toBe("draft");
  expect(draft.content.length).toBeGreaterThan(0);
  await openHistory();
  await page.getByTestId("chat-history-item-" + id).click();
  await expect
    .poll(async () => (await readPersistedChatMessages(page, id))[1])
    .toMatchObject({
      id: draft.id,
      content: draft.content,
      responseState: "interrupted",
    });
});
