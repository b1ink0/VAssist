import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

export function selectionHelperDevPlugin(root: string): Plugin {
  return {
    name: "selection-helper-dev-build",
    apply: "serve",
    configureServer(server) {
      if (process.platform !== "win32" && process.platform !== "darwin") return;

      const source = path.join(root, "electron", "native", "selection");
      const build = path.join(source, "build", "dev-work");
      const published = path.join(source, "build", "dev");
      const watched = new Set([
        path.join(
          source,
          process.platform === "win32" ? "windows.cpp" : "macos.swift",
        ),
        path.join(source, "CMakeLists.txt"),
        path.join(source, "build.mjs"),
      ]);
      const knownFiles = new Set(
        [...watched].filter((file) => existsSync(file)),
      );
      let child: ChildProcess | undefined;
      let debounce: ReturnType<typeof setTimeout> | undefined;
      let queued = false;
      let closed = false;

      const buildHelper = () => {
        if (closed) return;
        if (child) {
          queued = true;
          return;
        }
        queued = false;
        server.config.logger.info(
          "[selection-helper] Building development helper...",
        );
        child = spawn(process.execPath, [path.join(source, "build.mjs")], {
          cwd: root,
          env: { ...process.env, VASSIST_SELECTION_BUILD_DIR: build },
          stdio: "inherit",
          windowsHide: true,
        });
        child.on("error", (error) =>
          server.config.logger.error(`[selection-helper] ${error.message}`),
        );
        child.on("close", (code) => {
          child = undefined;
          if (!closed && code === 0 && !queued) {
            try {
              mkdirSync(published, { recursive: true });
              const name = `vassist-selection-${randomUUID()}${process.platform === "win32" ? ".exe" : ""}`;
              const binary =
                process.platform === "win32"
                  ? path.join(build, "Release", "vassist-selection.exe")
                  : path.join(build, "vassist-selection");
              copyFileSync(binary, path.join(published, name));
              const temporary = path.join(
                published,
                `current-${randomUUID()}.tmp`,
              );
              writeFileSync(temporary, name, "utf8");
              renameSync(temporary, path.join(published, "current"));
              server.config.logger.info(
                "[selection-helper] Development helper updated.",
              );
            } catch (error) {
              server.config.logger.error(
                `[selection-helper] Could not publish helper: ${String(error)}`,
              );
            }
          } else if (!closed && code !== 0) {
            server.config.logger.error(
              "[selection-helper] Build failed; keeping the previous helper.",
            );
          }
          if (queued && !closed) buildHelper();
        });
      };
      const onChange = (file: string) => {
        if (!watched.has(path.resolve(file))) return;
        clearTimeout(debounce);
        debounce = setTimeout(buildHelper, 300);
      };
      const onAdd = (file: string) => {
        const absolute = path.resolve(file);
        if (!watched.has(absolute) || knownFiles.has(absolute)) return;
        knownFiles.add(absolute);
        onChange(absolute);
      };
      const onUnlink = (file: string) => {
        const absolute = path.resolve(file);
        if (watched.has(absolute)) knownFiles.delete(absolute);
      };
      server.watcher.add([...watched]);
      server.watcher.on("change", onChange);
      server.watcher.on("add", onAdd);
      server.watcher.on("unlink", onUnlink);
      server.httpServer?.once("close", () => {
        closed = true;
        clearTimeout(debounce);
        server.watcher.off("change", onChange);
        server.watcher.off("add", onAdd);
        server.watcher.off("unlink", onUnlink);
        child?.kill();
      });
      buildHelper();
    },
  };
}
