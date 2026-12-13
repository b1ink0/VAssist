// Test-only entry. Measure the real handlers without changing the app or payloads.
import { Server } from "node:net";
import { app, ipcMain } from "electron";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
if (!process.env.PW_STARTUP_PROFILE || !process.env.PW_DESKTOP_MAIN)
  throw Error("Missing isolated launch parameters");
if (
  resolve(app.getPath("userData")) !== resolve(process.env.PW_STARTUP_PROFILE)
)
  throw Error("Unexpected userData directory");
const timeline: { event: string; ms: number; ok: boolean }[] = [];
Reflect.set(globalThis, "startupTimeline", timeline);
function mark(event: string, ok = true) {
  timeline.push({ event, ms: Math.round(process.uptime() * 1000), ok });
}
// Observe real TCP binds, independently of the manager's reported state.
const listen = Server.prototype.listen;
Server.prototype.listen = function (this: Server, ...args: unknown[]) {
  this.once("listening", () => {
    const address = this.address();
    if (
      address &&
      typeof address !== "string" &&
      address.port === Number(process.env.PW_STARTUP_PORT)
    )
      mark("listening");
  });
  Reflect.apply(listen, this, args);
  return this;
};
mark("entry");
app.once("ready", () => mark("ready"));
app.once("browser-window-created", (_, window) => {
  mark("window");
  window.webContents.once("dom-ready", () => mark("dom"));
});
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (name, listener) => {
  if (name !== "server:start" && name !== "server:stop")
    return handle(name, listener);
  return handle(name, async (event, ...args) => {
    mark(name);
    const result = await listener(event, ...args);
    if (result.attached) mark("attached");
    mark(
      name + ":done",
      result.success === true ||
        (name === "server:stop" && result.error === "Not initialized"),
    );
    return result;
  });
};
import(pathToFileURL(process.env.PW_DESKTOP_MAIN).href).catch((error) => {
  console.error(error);
  app.exit(1);
});
