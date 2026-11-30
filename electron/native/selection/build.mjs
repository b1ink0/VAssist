import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = path.dirname(fileURLToPath(import.meta.url));
const build =
  process.env.VASSIST_SELECTION_BUILD_DIR || path.join(source, "build");

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (process.platform === "win32") {
  const architecture = process.arch === "arm64" ? "ARM64" : "x64";
  const project = path.join(build, architecture);
  run("cmake", [
    "-S",
    source,
    "-B",
    project,
    "-G",
    "Visual Studio 17 2022",
    "-A",
    architecture,
    "-DCMAKE_RUNTIME_OUTPUT_DIRECTORY=" + build,
  ]);
  run("cmake", ["--build", project, "--config", "Release"]);
} else if (process.platform === "darwin") {
  mkdirSync(build, { recursive: true });
  const targets = ["arm64", "x86_64"];
  const binaries = targets.map((arch) => {
    const output = path.join(build, "selection-" + arch);
    run("xcrun", [
      "swiftc",
      "-O",
      "-target",
      arch + "-apple-macos12",
      path.join(source, "macos.swift"),
      "-o",
      output,
    ]);
    return output;
  });
  const helper = path.join(build, "vassist-selection");
  run("xcrun", ["lipo", "-create", ...binaries, "-output", helper]);
  run("codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    "com.vassist.app.selection",
    helper,
  ]);
}
