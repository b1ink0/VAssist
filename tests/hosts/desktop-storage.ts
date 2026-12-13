import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);

// Bundle in memory and exercise SQLite in Electron's bundled Node runtime.
const bundle = buildSync({
  stdin: {
    contents:
      'import "./tests/integration/sqlite-migrations.node.ts"; import "./tests/integration/desktop-assets.node.ts"; import "./tests/integration/desktop-startup.node.ts";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
});
const result = spawnSync(require("electron"), ["-"], {
  input: bundle.outputFiles[0].contents,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  stdio: ["pipe", "inherit", "inherit"],
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
