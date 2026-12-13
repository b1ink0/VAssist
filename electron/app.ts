/**
 * Electron Main Process Orchestrator
 * Delegates responsibilities to focused modules under electron/main/
 */

import {
  app,
  BrowserWindow,
  safeStorage,
  ipcMain,
  screen,
  Tray,
  Menu,
  globalShortcut,
  protocol,
  session,
  desktopCapturer,
  nativeImage,
  dialog,
  shell,
} from "electron";
import { createHash } from "node:crypto";
import { WorkerClient } from "./main/storage/WorkerClient";
import type { ProfileCommand } from "../src/storage/profile/settings";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import path from "path";
import fs from "fs";
import { spawn } from "child_process";

import { LocalAIServer } from "./server/http-server";
import {
  createGetModelsDir,
  registerLLMHandlers,
} from "./main/ipc/llmHandlers";
import { createRuntimePaths } from "./main/runtime/runtimePaths";
import { createDevToolsManager } from "./main/system/devTools";
import {
  createWindowManager,
  type WindowState,
} from "./main/windows/windowManager";
import { createLiveWallpaperManager } from "./main/windows/liveWallpaperManager";
import { createTrayShortcutsManager } from "./main/windows/trayShortcutsManager";
import {
  registerPrivilegedSchemes,
  setupDesktopPermissions,
  setupAppProtocolHandler,
} from "./main/system/permissionsProtocol";
import { registerUIIPCHandlers } from "./main/ipc/uiHandlers";
import { createLocalServerManager } from "./main/services/localServerManager";
import { createPythonServerManager } from "./main/services/pythonServerManager";
import { createWhisperCppManager } from "./main/services/whisperCppManager";
import { createLlamaServerManager } from "./main/services/llamaServerManager";
import { createLLMBackendManager } from "./main/services/llmBackendManager";
import { DEFAULT_SERVICE_PORTS } from "../src/config/serviceEndpoints";
import { createDesktopToolbar } from "./toolbar/desktopToolbarManager";
import { registerXrHandlers } from "./main/xr/registerXrHandlers";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const devServerUrl = process.env.VITE_DEV_SERVER_URL;
const isElectronTestMode =
  process.env.VITE_VASSIST_TEST_MODE === "1" ||
  process.env.VITE_VASSIST_TEST_MODE === "true";
const serverBasePath = devServerUrl
  ? path.join(process.cwd(), "electron", "server")
  : path.join(__dirname, "server");

const state: WindowState & { tray: Tray | null } = {
  mainWindow: null,
  avatarWindow: null,
  inputWindow: null,
  inputWindowOpen: false,
  uiThemeMode: null,
  desktopMode: "app" as const,
  liveWallpaperInteraction: "non-interactive" as const,
  controlPlacement: "attached" as const,
  tray: null,
};

const getModelsDir = createGetModelsDir({ app, fs, path, baseDir: __dirname });
const getDecisionModelsDir = (customPath: string | null = null) =>
  path.join(getModelsDir(customPath), "decisions");

const runtimePaths = createRuntimePaths({
  app,
  path,
  fs,
  serverBasePath,
  isDevServer: Boolean(devServerUrl),
});

const devToolsManager = createDevToolsManager({
  processArgv: process.argv,
  app,
  BrowserWindow,
});

const liveWallpaperManager = createLiveWallpaperManager({
  path,
  process,
  require,
});

const windowManager = createWindowManager({
  BrowserWindow,
  screen,
  path,
  app,
  __dirname,
  devServerUrl,
  state,
  maybeOpenDevTools: devToolsManager.maybeOpenDevTools,
  liveWallpaper: liveWallpaperManager,
});

let desktopToolbar: ReturnType<typeof createDesktopToolbar> | undefined;

const trayShortcutsManager = createTrayShortcutsManager({
  app,
  globalShortcut,
  Tray,
  Menu,
  screen,
  nativeImage,
  fs,
  path,
  process,
  __dirname,
  state,
  requestDesktopMode: windowManager.requestDesktopMode,
  toolbar:
    process.platform === "win32" || process.platform === "darwin"
      ? {
          toggle: () => desktopToolbar?.toggleFromTray(),
          isEnabled: () => desktopToolbar?.isEnabled() ?? false,
        }
      : undefined,
});

const llmBackendManager = createLLMBackendManager({
  app,
  fs,
  path,
});

const pythonServerManager = createPythonServerManager({
  fs,
  path,
  spawn,
  processEnv: process.env,
  ensureRuntimeServerScripts: runtimePaths.ensureRuntimeServerScripts,
  getRuntimeServerBasePath: runtimePaths.getRuntimeServerBasePath,
  getGPTSoVITSDataDir: runtimePaths.getGPTSoVITSDataDir,
});

const llamaServerManager = createLlamaServerManager({
  fs,
  path,
  app: app as unknown as { getPath: (name: string) => string },
});

// Native System One runs in a dedicated llama-server router. It can keep
// several decision GGUFs available at once without replacing the chat model.
const decisionLlamaServerManager = createLlamaServerManager({
  fs,
  path,
  app: app as unknown as { getPath: (name: string) => string },
  instanceName: "decision",
  defaultPort: DEFAULT_SERVICE_PORTS.decisionLlamaServer,
  routerModelsDir: getDecisionModelsDir(),
});

const whisperCppManager = createWhisperCppManager({
  ipcMain,
  fs,
  path,
  processEnv: process.env,
  getRuntimeServerBasePath: runtimePaths.getRuntimeServerBasePath,
});

const localServerManager = createLocalServerManager({
  LocalAIServer,
  path,
  fs,
  baseDir: __dirname,
  getModelsDir,
  loadLlamaApi: llmBackendManager.loadRuntimeLlamaApi,
  ensureTTSBackendRunning: pythonServerManager.startGPTSoVITSServer,
  restartTTSBackend: pythonServerManager.restartGPTSoVITSServer,
  ensureSupertonicRunning: pythonServerManager.startSupertonicServer,
  restartSupertonicBackend: pythonServerManager.restartSupertonicServer,
  ensureWhisperCppRunning: whisperCppManager.ensureRunning,
  restartWhisperCppBackend: whisperCppManager.restart,
  ensureSttBackendRunning: pythonServerManager.ensureWhisperServerRunning,
  llamaProxy: {
    ensureForRequest: (r) =>
      llamaServerManager.ensureForRequest({
        ...r,
        backend: r.backend as never,
      }),
    markRequestComplete: () => llamaServerManager.markRequestComplete(),
    getEndpoint: () => llamaServerManager.getEndpoint(),
  },
  decisionProxy: {
    ensureForRequest: (r) =>
      decisionLlamaServerManager.ensureForRequest({
        ...r,
        backend: r.backend as never,
      }),
    markRequestComplete: () => decisionLlamaServerManager.markRequestComplete(),
    getEndpoint: () => decisionLlamaServerManager.getEndpoint(),
  },
  getDecisionModelsDir,
  decisionModelsDir: getDecisionModelsDir(),
  onSTTRequestStart: pythonServerManager.markWhisperRequestStart,
  onSTTRequestComplete: pythonServerManager.markWhisperRequestComplete,
  onTTSRequestStart: pythonServerManager.markGPTSoVITSTTSRequestStart,
  onTTSRequestComplete: pythonServerManager.markGPTSoVITSTTSRequestComplete,
  stopTTSBackend: pythonServerManager.stopGPTSoVITSServer,
  setTTSBackend: pythonServerManager.setGPTSoVITSTorchBackend,
  setLlamaServerPort: llamaServerManager.setPort,
  setDecisionLlamaServerPort: decisionLlamaServerManager.setPort,
  setPythonServicePorts: pythonServerManager.setPorts,
  setWhisperCppPort: whisperCppManager.setPort,
});

if (
  !isElectronTestMode &&
  (process.platform === "win32" || process.platform === "darwin")
) {
  desktopToolbar = createDesktopToolbar({
    baseDir: __dirname,
    devServerUrl,
    getHost: () => state.mainWindow?.webContents,
    onSync: trayShortcutsManager.syncToolbarTray,
  });
}

app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-zero-copy");
app.commandLine.appendSwitch("disable-gpu-driver-bug-workarounds");
app.commandLine.appendSwitch("disable-features", "OutOfBlinkCors");
app.commandLine.appendSwitch("ignore-connections-limit", "localhost,127.0.0.1");

registerPrivilegedSchemes(protocol);

registerUIIPCHandlers({
  ipcMain,
  BrowserWindow,
  dialog,
  screen,
  fs,
  path,
  app,
  process,
  state,
  registerGlobalShortcuts: trayShortcutsManager.registerGlobalShortcuts,
  getToolbarWindow: () => desktopToolbar?.getWindow(),
  setNativeDevToolsEnabled: devToolsManager.setNativeDevToolsEnabled,
  getNativeDevToolsEnabled: devToolsManager.getNativeDevToolsEnabled,
  switchDesktopMode: windowManager.switchDesktopMode,
});

localServerManager.registerIPCHandlers(ipcMain);
const xrHost = registerXrHandlers({
  ipcMain,
  getWindows: () => [state.mainWindow, state.avatarWindow, state.inputWindow],
  getAssistantWindow: () => state.avatarWindow ?? state.mainWindow,
  getChatWindow: () => state.mainWindow,
  root: path.join(
    devServerUrl ? process.cwd() : __dirname,
    devServerUrl ? "dist-desktop/xr-app" : "xr-app",
  ),
  resourceRoot: path.join(
    devServerUrl ? process.cwd() : __dirname,
    devServerUrl ? "public/res" : "res",
  ),
  userData: () => app.getPath("userData"),
  openExternal: (url) => shell.openExternal(url),
});
pythonServerManager.registerSetupIPCHandlers(ipcMain, localServerManager);

ipcMain.handle("llamaServer:getStatus", () => llamaServerManager.getStatus());
ipcMain.handle("decisionLlamaServer:getStatus", () =>
  decisionLlamaServerManager.getStatus(),
);
ipcMain.handle("decisionLlamaServer:getLatestBuild", () =>
  decisionLlamaServerManager.getLatestDecisionBuild(),
);
ipcMain.handle(
  "llamaServer:install",
  async (event: Electron.IpcMainInvokeEvent, backend: string) =>
    llamaServerManager.installBackend(backend, event.sender),
);
ipcMain.handle("llamaServer:deleteBackend", (_event, backend: string) =>
  llamaServerManager.deleteBackend(backend),
);
ipcMain.handle(
  "decisionLlamaServer:install",
  async (
    event: Electron.IpcMainInvokeEvent,
    backend: string,
    channel: "pinned" | "latest" = "pinned",
  ) =>
    decisionLlamaServerManager.installBackend(backend, event.sender, channel),
);
ipcMain.handle("decisionLlamaServer:deleteBackend", (_event, backend: string) =>
  decisionLlamaServerManager.deleteBackend(backend),
);
whisperCppManager.registerIPCHandlers();
registerLLMHandlers({
  ipcMain,
  fs,
  path,
  require,
  getModelsDir,
  getDecisionModelsDir,
  llmBackendManager,
});

let closeCatalog: (() => Promise<void>) | undefined;
app.whenReady().then(async () => {
  setupDesktopPermissions({
    session,
    desktopCapturer,
    BrowserWindow,
    ipcMain,
    path,
    __dirname,
    devServerUrl,
    maybeOpenDevTools: devToolsManager.maybeOpenDevTools,
  });

  setupAppProtocolHandler({ protocol, fs, path, __dirname });

  if (!isElectronTestMode) {
    trayShortcutsManager.createTray();
  }
  desktopToolbar?.registerIPCHandlers(ipcMain);
  const directory = devServerUrl
    ? path.join(
        app.getPath("userData"),
        "dev-profiles",
        createHash("sha256").update(new URL(devServerUrl).origin).digest("hex"),
      )
    : app.getPath("userData");
  const { StartupStore, startFromProfile } =
    await import("./main/storage/StartupStore");
  let profile: InstanceType<typeof StartupStore> | undefined;
  const checkProfileFrame = (event: Electron.IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    const expected = devServerUrl
      ? new URL("/electron/index.html", devServerUrl).href
      : "app://./electron/index.html";
    if (
      !frame ||
      frame !== event.sender.mainFrame ||
      frame.url.split(/[?#]/)[0] !== expected ||
      ![state.mainWindow, state.avatarWindow, state.inputWindow].some(
        (w) => w?.webContents === event.sender,
      )
    )
      throw Error("Untrusted profile request");
  };
  const catalog = new WorkerClient(
    path.join(directory, "assets"),
    path.join(__dirname, "storageWorker.js"),
  );
  closeCatalog = () => catalog.close();
  ipcMain.handle("profile:catalog", (event, request, bytes) => {
    checkProfileFrame(event);
    return catalog.send(request, bytes);
  });
  ipcMain.handle("profile:settings", (event, command: ProfileCommand) => {
    checkProfileFrame(event);
    profile ??= new StartupStore(directory, safeStorage);
    return profile.handle(command);
  });
  app.once("will-quit", () => profile?.close());
  try {
    fs.mkdirSync(directory, { recursive: true });
    await startFromProfile(
      directory,
      safeStorage,
      (backend) => llmBackendManager.getStatus({ backend }).selectedInstalled,
      localServerManager.bootstrap,
    );
  } catch {
    console.error("[Server] Could not read native startup settings");
  }
  windowManager.createMainWindow();

  app.on("activate", () => {
    windowManager.showMainWindowFromActivate();
  });
});

app.on("window-all-closed", () => {
  // Keep app alive for tray-driven workflow.
});

let quitCleanupStarted = false;
app.on("before-quit", (event) => {
  if (quitCleanupStarted) return;

  event.preventDefault();
  quitCleanupStarted = true;
  desktopToolbar?.dispose();
  xrHost.dispose();
  pythonServerManager.cleanupBeforeQuit(localServerManager);
  whisperCppManager.cleanupBeforeQuit();

  void llamaServerManager
    .stop("app quit")
    .catch((error) => {
      console.error("[LlamaServer] Graceful app-exit cleanup failed:", error);
    })
    .finally(() =>
      decisionLlamaServerManager
        .stop("app quit")
        .catch((error) => {
          console.error(
            "[DecisionLlamaServer] Graceful app-exit cleanup failed:",
            error,
          );
        })
        .finally(async () => {
          try {
            await closeCatalog?.();
          } catch (error) {
            console.error("Storage shutdown failed", error);
          } finally {
            app.quit();
          }
        }),
    );
});
