import { silence } from "./silent-wave";
import backup from "../../src/services/storage/AppDataBackupService";
import backgrounds from "../../src/services/storage/BackgroundStorageService";
import storage from "../../src/services/proxies/StorageServiceProxy";
import { setEmbedConfig, resetEmbedConfig } from "../../src/embed/runtimeStore";
import models from "../../src/services/storage/ModelStorageService";
import emotes from "../../src/services/storage/EmoteStorageService";
import player from "../../src/services/mmd/EmotePlayerService";
import { ChatService } from "../../src/services/chat/ChatService";
import { ChatHistoryService } from "../../src/services/chat/ChatHistoryService";
import db from "../../src/storage/DatabaseSchema";

async function hash(blob: Blob) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await blob.arrayBuffer(),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export async function seed() {
  const asset = async (path: string) => {
    const response = await fetch("/res/assets/" + path);
    if (!response.ok) throw Error(path);
    return response.blob();
  };
  await storage.configSave("uiConfig", { theme: "default" });
  const character = await asset("model/vassist_default.bpmx");
  const motion = await asset("motion/hi1.bvmd");
  const audio = silence();
  await models.saveModel("character", "Character", character, {}, true);
  await emotes.saveEmote("wave", "Wave", audio, motion);
  const chat = new ChatService();
  const first = chat.addMessage("user", "photo", [
    "data:image/png;base64,AQID",
  ]);
  chat.addMessage("assistant", "original");
  chat.editMessage(first, "edited");
  await new ChatHistoryService({ chatService: chat }).saveChat({
    chatId: "branch",
    title: "Branch",
    chatService: chat,
  });
  return Promise.all([character, audio, motion].map(hash));
}

export async function reopen() {
  const config = await storage.configLoadMultiple(["uiConfig", "aiConfig"]);
  setEmbedConfig({ storage: { namespace: "isolated" } });
  await storage.configSave("uiConfig", { theme: "isolated" });
  const isolated = await storage.configLoadMultiple(["uiConfig", "aiConfig"]);
  resetEmbedConfig();
  const seen: string[] = [];
  const files = db.table("files");
  const read = (row: { fileId: string }) => {
    seen.push(row.fileId);
    return row;
  };
  files.hook("reading", read);
  const list = await models.getModelsList();
  files.hook("reading").unsubscribe(read);
  const character = await models.getModel("character");
  const wave = await emotes.getEmote("wave");
  if (!character?.modelData || !wave) throw Error("Missing asset");
  const chat = new ChatService();
  const history = new ChatHistoryService({ chatService: chat });
  const saved = await history.loadChat("branch");
  chat.importTree(saved.chatService!);
  const edited = chat.getLastMessage()?.content;
  chat.switchBranch("root", 0);
  const hashes = await Promise.all(
    [character.modelData, wave.audioData, wave.motionData].map(hash),
  );
  return {
    config,
    isolated,
    hashes,
    seen,
    list,
    edited,
    original: chat.getMessages().map((m) => m.content),
    image: chat.getMessages()[0]?.images?.[0],
  };
}

export async function playback() {
  const actions: unknown[] = [];
  player.setAnimationManager({
    queueSimpleAnimation: (config) => actions.push(config.id),
  });
  const pending = player.playEmote("wave");
  player.stopEmote();
  await pending;
  const cancelled = player.getCurrentEmoteId();
  await Promise.all([player.playEmote("wave"), player.playEmote("wave")]);
  const active = player.getCurrentEmoteId();
  player.stopEmote();
  return { cancelled, active, actions, stopped: player.getCurrentEmoteId() };
}

export async function restore() {
  const png = await new Promise<Blob>((resolve, reject) =>
    document
      .createElement("canvas")
      .toBlob((blob) => (blob ? resolve(blob) : reject(Error("PNG")))),
  );
  const id = await backgrounds.saveBackground(
    new File([png], "sky.png", { type: "image/png" }),
  );
  await backgrounds.setActiveBackground(id);
  await backgrounds.updateBackgroundName(id, "Sky");
  const archive = await backup.exportToZip({
    otherFiles: false,
    motions: false,
  });
  setEmbedConfig({ storage: { namespace: "restore" } });
  try {
    await backup.importFromZip(new File([archive], "saved.zip"));
    const [model] = await models.getModelsList();
    const [emote] = await emotes.getEmotesList();
    const active = await backgrounds.getActiveBackground();
    if (!model || !emote || !active?.imageUrl)
      throw Error("Missing restored selection");
    URL.revokeObjectURL(active.imageUrl);
    const restored = await backgrounds.getBackground(active.id);
    const character = await models.getModel(model.id);
    const wave = await emotes.getEmote(emote.id);
    if (!character?.modelData || !wave || !restored?.imageData)
      throw Error("Missing restored bytes");
    const hashes = await Promise.all(
      [character.modelData, wave.audioData, wave.motionData].map(hash),
    );
    const [chatId] = Object.keys(
      (await storage.chatGetAll()) as Record<string, unknown>,
    );
    if (!chatId) throw Error("Missing restored chat");
    const chat = new ChatService();
    const saved = await new ChatHistoryService({ chatService: chat }).loadChat(
      chatId,
    );
    chat.importTree(saved.chatService!);
    chat.switchBranch("root", 0);
    return {
      hashes,
      defaultModel: model.isDefault,
      name: restored.name,
      png: (await hash(png)) === (await hash(restored.imageData)),
      image: chat.getMessages()[0]?.images?.[0],
    };
  } finally {
    resetEmbedConfig();
  }
}

export async function importCatalogAssets() {
  const component = async (role: string) => {
    const res = await fetch("/fixture-assets/" + role);
    if (!res.ok) throw Error("Missing " + role);
    return res.blob();
  };
  await models.saveModel(
    "character",
    "Character",
    await component("modelData"),
    { originalFileName: "restored.bpmx" },
    true,
  );
  await emotes.saveEmote(
    "wave",
    "Wave",
    await component("audioData"),
    await component("motionData"),
  );
}

export function animation() {
  const manager = Reflect.get(player, "animationManagerRef");
  if (!manager) return null;
  return {
    id: manager.getCurrentAnimation().config?.id,
    progress: manager.getCurrentAnimationProgress(),
  };
}

let waveReads = 0;
function recordWave(row: { fileId: string }) {
  if (row.fileId === "wave") waveReads++;
  return row;
}
export function playWave() {
  waveReads = 0;
  db.table("files").hook("reading", recordWave);
  return player.playEmote("wave");
}
export function stopWave() {
  player.stopEmote();
  db.table("files").hook("reading").unsubscribe(recordWave);
  return { current: player.getCurrentEmoteId(), waveReads };
}
