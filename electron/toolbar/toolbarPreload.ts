import { ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  DesktopToolbarBridge,
  DesktopToolbarHostBridge,
} from "../../src/config/toolbarConfig";

function listen<T>(channel: string, callback: (data: T) => void) {
  const listener = (_event: IpcRendererEvent, data: T) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

export const selectionToolbar: DesktopToolbarBridge = {
  addToChat: (id) => ipcRenderer.invoke("selection-toolbar:addToChat", id),
  speak: (id) => ipcRenderer.invoke("selection-toolbar:speak", id),
  onSpeechState: (callback) =>
    listen("selection-toolbar:speech-state", callback),
  selection: () => ipcRenderer.invoke("selection-toolbar:selection"),
  rewrite: (id, toolId, instruction) =>
    ipcRenderer.invoke("selection-toolbar:rewrite", id, toolId, instruction),
  setCommandFocus: (id, focused) =>
    ipcRenderer.invoke("selection-toolbar:commandFocus", id, focused),
  onChunk: (callback) => listen("selection-toolbar:chunk", callback),
  apply: (id, action) =>
    ipcRenderer.invoke("selection-toolbar:apply", id, action),
  rebase: (id) => ipcRenderer.invoke("selection-toolbar:rebase", id),
  history: (id) => ipcRenderer.invoke("selection-toolbar:history", id),
  copy: (id) => ipcRenderer.invoke("selection-toolbar:copy", id),
  resize: (id, height) =>
    ipcRenderer.invoke("selection-toolbar:resize", id, height),
  dismiss: (id) => ipcRenderer.invoke("selection-toolbar:dismiss", id),
};

export const desktopToolbarHost: DesktopToolbarHostBridge = {
  onAddToChat: (callback) => listen("selection-toolbar:addToChat", callback),
  onSpeech: (callback) => listen("selection-toolbar:speech", callback),
  publishSpeech: (id, state) =>
    ipcRenderer.send("selection-toolbar:speech-state", id, state),
  sync: (settings) => ipcRenderer.invoke("selection-toolbar:sync", settings),
  onToggle: (callback) => listen("selection-toolbar:toggle", callback),
  onRewrite: (callback) => listen("selection-toolbar:run", callback),
  onCancel: (callback) => listen("selection-toolbar:cancel", callback),
  publish: (event) =>
    ipcRenderer.send("selection-toolbar:rewrite-event", event),
};
