import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  watch,
  type FSWatcher,
} from "node:fs";
import path from "node:path";
import { createInterface, type Interface } from "node:readline";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  type IpcMain,
  screen,
  type IpcMainInvokeEvent,
  type IpcMainEvent,
  type WebContents,
} from "electron";
import {
  defaultToolbarSettings,
  getToolbarTools,
  getToolbarContext,
  getToolbarOrder,
  toolbarGroups,
  toolbarBuiltinIcons,
  toolbarRewriteOptions,
  customToolbarToolId,
  desktopToolbarWindowRole,
  toolbarIcons,
  toolbarShortcut,
  type ToolbarSettings,
  type ToolbarTool,
  type ToolbarRewriteEvent,
} from "../../src/config/toolbarConfig";

type NativeResponse = {
  status: string;
  pid?: number;
  text?: string;
  editable?: boolean;
  canReplace?: boolean;
  clipboardRestored?: boolean;
  nativeHistory?: boolean;
  rebase?: boolean;
  history?: string;
  x?: number;
  y?: number;
};

type SelectionSession = {
  id: string;
  native: ChildProcessWithoutNullStreams;
  lines: Interface;
  text: string;
  tools: ToolbarTool[];
  backendProfileId: string;
  editable: boolean;
  editableContext: boolean;
  nativeHistory: boolean;
  canRebase: boolean;
  anchor: Electron.Point;
  window: BrowserWindow;
  abort: AbortController;
  speechActive?: boolean;
  result: string;
  busy: boolean;
  historyCheck?: Promise<void>;
  history: "original" | "applied" | "undone";
};

type Options = {
  baseDir: string;
  devServerUrl: string | undefined;
  getHost(): WebContents | undefined;
  onSync(): void;
};

function readResponse(
  child: ChildProcessWithoutNullStreams,
  lines: Interface,
  timeoutMs = 3000,
): Promise<NativeResponse> {
  return new Promise((resolve) => {
    function finish(result: NativeResponse) {
      clearTimeout(timeout);
      lines.off("line", onLine);
      lines.off("close", onClose);
      resolve(result);
    }
    function onLine(line: string) {
      try {
        const message = JSON.parse(line);
        if (!message || typeof message.status !== "string") throw new Error();
        finish(message);
      } catch {
        finish({ status: "unavailable" });
      }
    }
    function onClose() {
      finish({ status: "unavailable" });
    }
    const timeout = setTimeout(() => {
      child.kill();
      finish({ status: "unavailable" });
    }, timeoutMs);
    lines.once("line", onLine);
    lines.once("close", onClose);
  });
}

function validateSettings(value: ToolbarSettings): ToolbarSettings {
  if (
    !value ||
    typeof value.enabled !== "boolean" ||
    typeof value.backendProfileId !== "string" ||
    value.backendProfileId.length > 255 ||
    !Array.isArray(value.tools) ||
    value.tools.length > 12
  ) {
    throw new Error("Invalid toolbar settings.");
  }
  const ids = new Set<string>();
  const tools = value.tools.map((tool) => {
    if (
      !tool ||
      typeof tool.id !== "string" ||
      !/^[a-z0-9-]{1,64}$/.test(tool.id) ||
      ids.has(tool.id) ||
      typeof tool.label !== "string" ||
      !tool.label.trim() ||
      tool.label.length > 40 ||
      typeof tool.instruction !== "string" ||
      !tool.instruction.trim() ||
      tool.instruction.length > 2000 ||
      typeof tool.enabled !== "boolean" ||
      !Array.isArray(tool.contexts) ||
      tool.contexts.some(
        (context) => !["editable", "selection"].includes(context),
      ) ||
      !Object.hasOwn(toolbarIcons, tool.icon)
    ) {
      throw new Error("Invalid toolbar tool.");
    }
    ids.add(tool.id);
    return {
      id: tool.id,
      label: tool.label.trim(),
      instruction: tool.instruction.trim(),
      icon: tool.icon,
      hoverColor: /^#[0-9a-f]{6}$/i.test(tool.hoverColor || "")
        ? tool.hoverColor
        : undefined,
      enabled: tool.enabled,
      contexts: tool.contexts,
      options: Array.isArray(tool.options)
        ? tool.options
            .filter(
              (option) =>
                typeof option.id === "string" &&
                typeof option.label === "string" &&
                typeof option.instruction === "string" &&
                option.label.length <= 40 &&
                option.instruction.length <= 2000,
            )
            .slice(0, 12)
        : [],
    };
  });
  return {
    enabled: value.enabled,
    schemaVersion: 1,
    builtinIcons: Object.fromEntries(
      Object.entries(value.builtinIcons || {}).filter(
        ([key, icon]) =>
          toolbarGroups.some((group) => group.id === key) &&
          typeof icon === "string" &&
          Object.hasOwn(toolbarIcons, icon),
      ),
    ),
    automatic: value.automatic === true,
    shortcut:
      typeof value.shortcut === "string" && value.shortcut.length <= 80
        ? value.shortcut
        : toolbarShortcut,
    appearanceDelayMs: Number.isFinite(value.appearanceDelayMs)
      ? Math.max(0, Math.min(3000, value.appearanceDelayMs!))
      : 180,
    position:
      value.position === "above" || value.position === "below"
        ? value.position
        : "auto",
    order: Object.fromEntries(
      ["editable", "selection", "image"].map((context) => {
        const order =
          value.order?.[context as keyof NonNullable<ToolbarSettings["order"]>];
        return [
          context,
          Array.isArray(order)
            ? order
                .filter(
                  (id): id is string =>
                    typeof id === "string" && id.length <= 80,
                )
                .slice(0, 32)
            : [],
        ];
      }),
    ),
    ttsEnabled: value.ttsEnabled === true,
    summaryType: value.summaryType || "tldr",
    summaryLength: value.summaryLength || "medium",
    summaryFormat: value.summaryFormat || "plain-text",
    translationLanguage:
      typeof value.translationLanguage === "string"
        ? value.translationLanguage.slice(0, 80)
        : "English",
    hoverColors: Object.fromEntries(
      Object.entries(value.hoverColors || {}).filter(
        ([key, color]) =>
          toolbarGroups.some((group) => group.id === key) &&
          /^#[0-9a-f]{6}$/i.test(color),
      ),
    ),
    backendProfileId: value.backendProfileId,
    tools,
    showOnInputFocus: value.showOnInputFocus === true,
    showOnImageHover: value.showOnImageHover === true,
    groups: Object.fromEntries(
      ["editable", "selection", "image"].map((context) => {
        const selected = value.groups?.[context as keyof typeof value.groups];
        if (
          !Array.isArray(selected) ||
          selected.some(
            (id) =>
              !toolbarGroups.some(
                (group) =>
                  group.id === id &&
                  group.contexts.includes(
                    context as "editable" | "selection" | "image",
                  ),
              ),
          )
        )
          throw new Error("Invalid toolbar context.");
        return [context, selected];
      }),
    ) as ToolbarSettings["groups"],
  };
}

export function createDesktopToolbar({
  baseDir,
  devServerUrl,
  getHost,
  onSync,
}: Options) {
  let settings = defaultToolbarSettings;
  let active: SelectionSession | undefined;
  let pending: ChildProcessWithoutNullStreams | undefined;
  let expires: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let opening = false;
  let registeredShortcut: string | undefined;
  let ipc: IpcMain | undefined;
  let watcher: ChildProcessWithoutNullStreams | undefined;
  let watchTimer: ReturnType<typeof setTimeout> | undefined;
  let suppressAutomaticUntil = 0;
  let devHelperWatcher: FSWatcher | undefined;
  let lastDevHelper: string | undefined;

  function devHelperDirectory() {
    return path.join(
      baseDir,
      "..",
      "electron",
      "native",
      "selection",
      "build",
      "dev",
    );
  }

  function helperPath() {
    const windows = process.platform === "win32";
    const name = windows ? "vassist-selection.exe" : "vassist-selection";
    if (devServerUrl && !app.isPackaged) {
      try {
        const directory = devHelperDirectory();
        const published = readFileSync(
          path.join(directory, "current"),
          "utf8",
        ).trim();
        const pattern = windows
          ? /^vassist-selection-[a-f0-9-]+\.exe$/
          : /^vassist-selection-[a-f0-9-]+$/;
        const candidate = path.join(directory, published);
        if (pattern.test(published) && existsSync(candidate)) return candidate;
      } catch {
        // The initial development build may still be running.
      }
    }
    return app.isPackaged
      ? path.join(process.resourcesPath, "native", "selection", name)
      : path.join(
          baseDir,
          "..",
          "electron",
          "native",
          "selection",
          "build",
          ...(windows ? ["Release"] : []),
          name,
        );
  }

  function stopWatcher() {
    clearTimeout(watchTimer);
    watcher?.kill();
    watcher = undefined;
  }

  function syncWatcher() {
    if (
      process.platform !== "win32" ||
      !settings.enabled ||
      !settings.automatic
    ) {
      stopWatcher();
      return;
    }
    const helper = helperPath();
    if (watcher) return;
    if (!existsSync(helper)) {
      console.warn("[AI Toolbar] Selection helper missing:", helper);
      return;
    }
    const child = spawn(helper, ["--watch"], { windowsHide: true });
    watcher = child;
    child.on("error", () => {});
    child.stderr.resume();
    child.stdin.end();
    child.once("close", () => {
      if (watcher === child) stopWatcher();
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (
        line !== "selection" ||
        watcher !== child ||
        Date.now() < suppressAutomaticUntil
      )
        return;
      if (active?.busy || active?.window.isFocused()) return;
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        if (!active?.busy && !active?.window.isFocused()) void open(false);
      }, settings.appearanceDelayMs ?? 180);
    });
  }

  function watchDevHelper() {
    if (!devServerUrl || app.isPackaged || devHelperWatcher) return;
    try {
      const directory = devHelperDirectory();
      mkdirSync(directory, { recursive: true });
      lastDevHelper = helperPath();
      devHelperWatcher = watch(directory, () => {
        const next = helperPath();
        if (next === lastDevHelper) return;
        lastDevHelper = next;
        stopWatcher();
        syncWatcher();
      });
      devHelperWatcher.on("error", (error) =>
        console.warn("[AI Toolbar] Helper watcher failed:", error.message),
      );
    } catch (error) {
      console.warn("[AI Toolbar] Could not watch development helper:", error);
    }
  }

  function close() {
    clearTimeout(expires);
    const current = active;
    active = undefined;
    if (current) {
      if (current.speechActive)
        getHost()?.send("selection-toolbar:speech", {
          id: current.id,
          text: "",
          stop: true,
        });
      current.abort.abort();
      current.native.kill();
      current.lines.close();
      if (!current.window.isDestroyed()) current.window.destroy();
    }
  }

  function position(current: SelectionSession, requestedHeight: number) {
    const { anchor, window } = current;
    const { workArea } = screen.getDisplayNearestPoint(anchor);
    // Reserve room for the hovered label as well as every collapsed button.
    const width = Math.min(
      Math.max(388, (current.tools.length + 3) * 34 + 220),
      workArea.width,
    );
    const height = Math.min(
      Math.max(52, Math.ceil(requestedHeight)),
      420,
      workArea.height,
    );
    const below = anchor.y + 8;
    const above = anchor.y - height - 8;
    const fitsBelow = below + height <= workArea.y + workArea.height;
    const fitsAbove = above >= workArea.y;
    const preferAbove =
      settings.position === "above" ||
      (settings.position !== "below" && !fitsBelow);
    const y = preferAbove
      ? fitsAbove || !fitsBelow
        ? above
        : below
      : fitsBelow || !fitsAbove
        ? below
        : above;
    window.setBounds({
      x: Math.max(
        workArea.x,
        Math.min(anchor.x + 8, workArea.x + workArea.width - width),
      ),
      y: Math.max(
        workArea.y,
        Math.min(y, workArea.y + workArea.height - height),
      ),
      width,
      height,
    });
  }

  function fail(message: string) {
    void dialog.showMessageBox({
      type: "info",
      title: "VAssist AI Toolbar",
      message,
    });
  }

  async function open(explicit = true) {
    if (disposed || opening || !settings.enabled) return;

    const profile = settings;
    if (active) {
      close();
      if (explicit) return;
    }
    opening = true;
    try {
      const isWindows = process.platform === "win32";
      const helper = helperPath();
      if (!existsSync(helper)) {
        if (explicit)
          fail(
            "Build the desktop selection helper with bun run build:native:selection.",
          );
        return;
      }

      const native = spawn(helper, [explicit ? "--prompt" : "--mouse"], {
        windowsHide: true,
      });
      pending = native;
      native.on("error", () => {});
      native.stdin.on("error", () => {});
      native.stderr.resume();
      const lines = createInterface({
        input: native.stdout,
        crlfDelay: Infinity,
      });
      const selection = await readResponse(native, lines);
      if (
        disposed ||
        profile !== settings ||
        selection.status !== "selection" ||
        typeof selection.text !== "string" ||
        !selection.text.trim() ||
        selection.text.length > 8000 ||
        !Number.isInteger(selection.pid) ||
        selection.pid === process.pid ||
        BrowserWindow.getAllWindows().some(
          (window) => window.webContents.getOSProcessId() === selection.pid,
        )
      ) {
        lines.close();
        native.kill();
        pending = undefined;
        if (explicit && !disposed && selection.status === "permission") {
          fail(
            "Allow the VAssist selection helper in System Settings → Privacy & Security → Accessibility, then try the shortcut again.",
          );
        } else if (
          explicit &&
          !disposed &&
          selection.status === "unavailable"
        ) {
          fail(
            "The desktop selection helper did not respond. Try selecting text again.",
          );
        } else if (explicit && !disposed && selection.status === "empty") {
          fail(
            "Select text in another app and try again. This app may not expose its selection through accessibility.",
          );
        }
        return;
      }

      let anchor = screen.getCursorScreenPoint();
      if (
        typeof selection.x === "number" &&
        typeof selection.y === "number" &&
        Number.isFinite(selection.x) &&
        Number.isFinite(selection.y)
      ) {
        const point = {
          x: Math.round(selection.x),
          y: Math.round(selection.y),
        };
        anchor = isWindows ? screen.screenToDipPoint(point) : point;
      }
      const window = new BrowserWindow({
        show: false,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        focusable: false,
        resizable: false,
        hasShadow: false,
        webPreferences: {
          preload: path.join(baseDir, "preload.cjs"),
          sandbox: true,
          contextIsolation: true,
        },
      });
      const current: SelectionSession = {
        id: randomUUID(),
        native,
        lines,
        text: selection.text,
        editable: selection.canReplace === true,
        editableContext: selection.editable === true,
        nativeHistory: selection.nativeHistory === true,
        canRebase: selection.rebase === true,
        anchor,
        tools: getToolbarTools(
          profile,
          getToolbarContext(selection.editable === true),
          true,
        ).filter(
          (tool) =>
            tool.id !== "builtin-dictionary" ||
            (selection.text || "").trim().split(/\s+/).length <= 2,
        ),
        backendProfileId: profile.backendProfileId,
        window,
        abort: new AbortController(),
        result: "",
        busy: false,
        history: "original",
      };
      active = current;
      pending = undefined;
      if (!current.editable) {
        native.stdin.end();
        lines.close();
      }
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());
      window.webContents.on("render-process-gone", () => {
        if (active === current) close();
      });
      window.once("closed", () => {
        if (active === current) close();
      });
      position(current, 52);
      const route = `/electron/index.html?desktop-role=${desktopToolbarWindowRole}`;
      await window.loadURL(
        devServerUrl ? new URL(route, devServerUrl).href : `app://.${route}`,
      );
      if (active === current) {
        window.showInactive();
        expires = setTimeout(close, 120_000);
      }
    } catch {
      pending?.kill();
      pending = undefined;
      close();
      if (explicit && !disposed)
        fail("VAssist could not open the desktop toolbar.");
    } finally {
      opening = false;
    }
  }

  function fromToolbar(event: IpcMainInvokeEvent, id?: string) {
    const current = active;
    if (
      !current ||
      event.sender !== current.window.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      (id !== undefined && id !== current.id)
    ) {
      throw new Error("This toolbar selection has expired.");
    }
    return current;
  }

  function syncShortcut() {
    const requested = settings.enabled
      ? (settings.shortcut || toolbarShortcut)
          .split("+")
          .map((part) => {
            const key = part.trim().toLowerCase();
            if (key === "commandorcontrol")
              return process.platform === "darwin" ? "Command" : "Control";
            if (key === "ctrl" || key === "control") return "Control";
            if (key === "meta" || key === "cmd" || key === "command")
              return process.platform === "darwin" ? "Command" : "Super";
            if (key === "alt" || key === "option") return "Alt";
            if (key === "shift") return "Shift";
            return part.length === 1 ? part.toUpperCase() : part;
          })
          .join("+")
      : undefined;
    if (requested === registeredShortcut) return true;
    if (requested) {
      try {
        if (!globalShortcut.register(requested, () => void open()))
          return false;
      } catch {
        return false;
      }
    }
    if (registeredShortcut) globalShortcut.unregister(registeredShortcut);
    registeredShortcut = requested;
    return true;
  }

  const requests = new Map<string, (event: ToolbarRewriteEvent) => void>();
  function onRewriteEvent(event: IpcMainEvent, reply: ToolbarRewriteEvent) {
    if (
      event.sender !== getHost() ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof reply?.id !== "string"
    )
      return;
    requests.get(reply.id)?.(reply);
  }

  function runRewrite(current: SelectionSession, instruction: string) {
    const host = getHost();
    if (!host || host.isDestroyed())
      throw new Error("The VAssist window is unavailable.");
    const id = randomUUID();
    const signal = current.abort.signal;
    return new Promise<string>((resolve, reject) => {
      const finish = (error?: string, result?: string) => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", cancel);
        host.off("destroyed", hostUnavailable);
        requests.delete(id);
        if (error) reject(new Error(error));
        else resolve(result!);
      };
      const cancel = () => {
        finish("Rewrite cancelled.");
        if (!host.isDestroyed()) host.send("selection-toolbar:cancel", id);
      };
      const hostUnavailable = () => finish("The VAssist window closed.");
      const timeout = setTimeout(cancel, 90_000);
      requests.set(id, (reply) => {
        if (typeof reply.error === "string") finish(reply.error);
        else if (typeof reply.result === "string") {
          if (
            !reply.result.trim() ||
            reply.result.includes("\0") ||
            Buffer.byteLength(reply.result) > 64000
          )
            finish("The rewrite is empty or too long.");
          else finish(undefined, reply.result);
        } else if (active === current && typeof reply.chunk === "string") {
          current.window.webContents.send(
            "selection-toolbar:chunk",
            reply.chunk,
          );
        }
      });
      signal.addEventListener("abort", cancel, { once: true });
      host.once("destroyed", hostUnavailable);
      try {
        host.send("selection-toolbar:run", {
          id,
          instruction,
          text: current.text,
          backendProfileId: current.backendProfileId,
        });
      } catch {
        finish("The VAssist window is unavailable.");
      }
    });
  }

  function onSpeechState(
    event: IpcMainEvent,
    id: string,
    value: { status?: string; error?: string },
  ) {
    if (
      event.sender !== getHost() ||
      !active ||
      active.id !== id ||
      !value ||
      !["idle", "playing", "generating"].includes(value.status || "")
    )
      return;
    active.speechActive = value.status !== "idle";
    active.window.webContents.send("selection-toolbar:speech-state", value);
  }
  const handlers = {
    speak: (event: IpcMainInvokeEvent, id: string) => {
      const current = fromToolbar(event, id);
      if (!settings.ttsEnabled || !current.result || current.busy) return;
      const stop = current.speechActive === true;
      current.speechActive = !stop;
      getHost()?.send("selection-toolbar:speech", {
        id,
        text: current.result,
        stop,
      });
    },
    sync: (event: IpcMainInvokeEvent, value: ToolbarSettings) => {
      if (
        event.sender !== getHost() ||
        event.senderFrame !== event.sender.mainFrame
      )
        return;
      const next = validateSettings(value);
      settings = next;
      onSync();
      close();
      const shortcutRegistered = syncShortcut();
      syncWatcher();
      return { shortcutRegistered };
    },
    addToChat: (event: IpcMainInvokeEvent, id: string) => {
      const current = fromToolbar(event, id);
      const host = getHost();
      if (!host || host.isDestroyed())
        throw new Error("VAssist is unavailable.");
      const window = BrowserWindow.fromWebContents(host);
      if (window?.isMinimized()) window.restore();
      window?.show();
      host.send("selection-toolbar:addToChat", current.text);
      close();
    },
    selection: (event: IpcMainInvokeEvent) => {
      const current = fromToolbar(event);
      const { id, editable, tools } = current;
      const { workArea } = screen.getDisplayNearestPoint(current.anchor);
      return {
        id,
        editable,
        editableContext: current.editableContext,
        nativeHistory: current.nativeHistory,
        ttsEnabled: settings.ttsEnabled === true,
        showAbove:
          settings.position === "above"
            ? current.anchor.y - 420 >= workArea.y
            : settings.position === "below"
              ? current.anchor.y + 420 > workArea.y + workArea.height
              : current.anchor.y + 420 > workArea.y + workArea.height,
        translationLanguage: settings.translationLanguage || "en",
        summaryType: settings.summaryType || "tldr",
        summaryLength: settings.summaryLength || "medium",
        summaryFormat: settings.summaryFormat || "plain-text",
        order: getToolbarOrder(settings, getToolbarContext(current.editable)),
        canAddToChat:
          settings.groups[getToolbarContext(editable)].includes("chat"),
        canUsePrompt:
          settings.groups[getToolbarContext(editable)].includes("prompt"),
        chatIcon: settings.builtinIcons?.chat || toolbarBuiltinIcons.chat,
        promptIcon: settings.builtinIcons?.prompt || toolbarBuiltinIcons.prompt,
        tools: tools.map(
          ({ id, label, icon, hoverColor, instruction, options }) => ({
            id,
            label,
            icon,
            hoverColor,
            instruction,
            ...(options ? { options } : {}),
          }),
        ),
      };
    },
    commandFocus: (event: IpcMainInvokeEvent, id: string, focused: boolean) => {
      const { window } = fromToolbar(event, id);
      if (focused === true) {
        window.setFocusable(true);
        window.focus();
      } else {
        window.blur();
        window.setFocusable(false);
      }
    },
    rewrite: async (
      event: IpcMainInvokeEvent,
      id: string,
      toolId: string,
      command?: string,
    ) => {
      const current = fromToolbar(event, id);
      if (
        toolId === customToolbarToolId &&
        !settings.groups[getToolbarContext(current.editable)].includes("prompt")
      )
        throw new Error("This action is unavailable.");
      const tool = current.tools.find(({ id }) => id === toolId);
      const customOptionCommands =
        tool?.options?.map(
          (option) => `${tool.instruction}\n\n${option.instruction}`,
        ) || [];
      const instruction =
        toolId === customToolbarToolId ||
        ((toolId === "builtin-translate" ||
          toolId === "builtin-summarize" ||
          toolId === "builtin-rewrite" ||
          !!tool?.options?.length) &&
          typeof command === "string")
          ? typeof command === "string" &&
            command.length <= 4002 &&
            (toolId === customToolbarToolId ||
              (toolId === "builtin-rewrite"
                ? toolbarRewriteOptions.some(
                    (option) => option.instruction === command,
                  )
                : toolId.startsWith("builtin-")) ||
              command === tool?.instruction ||
              customOptionCommands.includes(command)) &&
            command.trim()
          : tool?.instruction;
      if (!instruction || current.busy || current.history !== "original")
        throw new Error("This action is unavailable.");
      if (current.speechActive) {
        getHost()?.send("selection-toolbar:speech", {
          id: current.id,
          text: "",
          stop: true,
        });
        current.speechActive = false;
      }
      current.busy = true;
      current.result = "";
      try {
        const result = await runRewrite(current, instruction);
        if (active !== current)
          throw new Error("This toolbar selection has expired.");
        current.result = result;
        return result;
      } finally {
        current.busy = false;
      }
    },
    apply: async (event: IpcMainInvokeEvent, id: string, action: string) => {
      const current = fromToolbar(event, id);
      if (current.historyCheck) await current.historyCheck;
      if (active !== current)
        throw new Error("This toolbar selection has expired.");
      const required =
        action === "insert"
          ? "original"
          : action === "undo"
            ? "applied"
            : action === "redo"
              ? "undone"
              : null;
      if (
        !current.editable ||
        current.history !== required ||
        current.busy ||
        !current.result
      ) {
        return {
          status: "unavailable" as const,
          canContinue: current.editable,
          clipboardRestored: true,
        };
      }
      current.busy = true;
      suppressAutomaticUntil = Date.now() + 1_000;
      try {
        const replacement = Buffer.from(
          action === "undo" ? current.text : current.result,
        );
        const reply = readResponse(current.native, current.lines, 10000);
        const command = current.nativeHistory
          ? action === "insert"
            ? "i"
            : action === "undo"
              ? "u"
              : "r"
          : "";
        current.native.stdin.write(
          Buffer.concat([
            Buffer.from(command + replacement.length + "\n"),
            replacement,
          ]),
        );
        const response = await reply;
        const status = [
          "applied",
          "unchanged",
          "focus",
          "clipboard",
          "unverified",
          "changed",
        ].includes(response.status)
          ? (response.status as
              | "applied"
              | "unchanged"
              | "focus"
              | "clipboard"
              | "unverified"
              | "changed")
          : "unavailable";
        if (status !== "applied")
          return {
            status,
            canContinue: current.editable,
            clipboardRestored: response.clipboardRestored !== false,
          };
        current.editable = response.editable === true;
        current.history = action === "undo" ? "undone" : "applied";
        return {
          status,
          canContinue: current.editable,
          clipboardRestored: response.clipboardRestored !== false,
        };
      } finally {
        current.busy = false;
      }
    },
    rebase: async (event: IpcMainInvokeEvent, id: string) => {
      const current = fromToolbar(event, id);
      if (current.historyCheck) await current.historyCheck;
      if (active !== current) return { status: "unavailable" as const };
      if (current.history === "original") return { status: "ready" as const };
      if (!current.canRebase || !current.editable || current.busy)
        return { status: "unavailable" as const };
      current.busy = true;
      try {
        const reply = readResponse(current.native, current.lines);
        current.native.stdin.write("b0\n");
        const response = await reply;
        if (
          response.status === "rebased" &&
          typeof response.text === "string" &&
          response.text.trim() &&
          response.text.length <= 8000 &&
          !response.text.includes("\0")
        ) {
          current.text = response.text;
          current.history = "original";
          current.result = "";
          return { status: "ready" as const };
        }
        return {
          status:
            response.status === "focus"
              ? ("focus" as const)
              : response.status === "changed"
                ? ("changed" as const)
                : ("unavailable" as const),
        };
      } finally {
        current.busy = false;
      }
    },
    history: async (event: IpcMainInvokeEvent, id: string) => {
      const current = fromToolbar(event, id);
      if (
        !current.nativeHistory ||
        !current.editable ||
        current.history === "original" ||
        current.busy
      )
        return { history: current.history, checked: false, changed: false };
      let finishCheck!: () => void;
      current.historyCheck = new Promise<void>((resolve) => {
        finishCheck = resolve;
      });
      current.busy = true;
      try {
        const reply = readResponse(current.native, current.lines);
        current.native.stdin.write("s0\n");
        const response = await reply;
        if (
          response.status === "history" &&
          (response.history === "applied" || response.history === "undone")
        ) {
          current.history = response.history;
          return { history: current.history, checked: true, changed: false };
        }
        if (response.status === "history" && response.history === "changed")
          return { history: current.history, checked: true, changed: true };
        return { history: current.history, checked: false, changed: false };
      } finally {
        current.busy = false;
        delete current.historyCheck;
        finishCheck();
      }
    },
    copy: (event: IpcMainInvokeEvent, id: string) => {
      const { result } = fromToolbar(event, id);
      if (result) clipboard.writeText(result);
    },
    resize: (event: IpcMainInvokeEvent, id: string, height: number) => {
      const current = fromToolbar(event, id);
      if (Number.isFinite(height)) position(current, height);
    },
    dismiss: (event: IpcMainInvokeEvent, id: string) => {
      fromToolbar(event, id);
      close();
    },
  };

  return {
    toggleFromTray() {
      const host = getHost();
      if (host && !host.isDestroyed()) host.send("selection-toolbar:toggle");
      else onSync();
    },
    isEnabled: () => settings.enabled,
    getWindow: () => active?.window,
    registerIPCHandlers(ipcMain: IpcMain) {
      ipc = ipcMain;
      ipcMain.on("selection-toolbar:rewrite-event", onRewriteEvent);
      ipcMain.on("selection-toolbar:speech-state", onSpeechState);
      for (const [name, handler] of Object.entries(handlers)) {
        ipcMain.handle("selection-toolbar:" + name, handler);
      }
      syncShortcut();
      watchDevHelper();
      syncWatcher();
    },
    dispose() {
      disposed = true;
      devHelperWatcher?.close();
      stopWatcher();
      pending?.kill();
      ipc?.off("selection-toolbar:rewrite-event", onRewriteEvent);
      ipc?.off("selection-toolbar:speech-state", onSpeechState);
      close();
      if (registeredShortcut) globalShortcut.unregister(registeredShortcut);
      for (const name of Object.keys(handlers))
        ipc?.removeHandler("selection-toolbar:" + name);
    },
  };
}
