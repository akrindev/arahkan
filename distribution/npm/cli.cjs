#!/usr/bin/env bun

const { spawn } = require("node:child_process");
const { constants, copyFileSync, existsSync } = require("node:fs");
const { constants: { signals } } = require("node:os");
const { join } = require("node:path");

const binaries = {
  "linux-x64": "linux-x64/arahkan-daemon",
  "darwin-arm64": "macos-arm64/arahkan-daemon",
  "win32-x64": "windows-x64/arahkan-daemon.exe",
};

function main(args) {
  const platform = `${process.platform}-${process.arch}`;
  const binary = binaries[platform];
  if (!binary) {
    console.error(`Arahkan has no build for ${platform}. Supported platforms are Linux x64, macOS arm64, and Windows x64.`);
    process.exitCode = 1;
    return;
  }

  if (args.length === 1 && args[0] === "--init") {
    try {
      copyFileSync(join(__dirname, "arahkan.toml.example"), "arahkan.toml", constants.COPYFILE_EXCL);
      console.log("Created arahkan.toml");
    } catch (error) {
      console.error(`Could not create arahkan.toml: ${error.message}`);
      process.exitCode = 1;
    }
    return;
  }

  const env = { ...process.env };
  const webRoot = join(__dirname, "web");
  if (!env.ARAHKAN_WEB_ROOT && existsSync(join(webRoot, "index.html"))) {
    env.ARAHKAN_WEB_ROOT = webRoot;
  }
  const child = spawn(join(__dirname, "native", binary), args, { stdio: "inherit", env });
  // Windows delivers console interrupts directly to the daemon.
  if (process.platform !== "win32") {
    process.on("SIGINT", () => child.kill("SIGINT"));
    process.on("SIGTERM", () => child.kill("SIGTERM"));
  }
  child.on("error", (error) => console.error(`Could not start Arahkan: ${error.message}`));
  child.on("close", (code, signal) => {
    process.exitCode = code ?? (signal ? 128 + signals[signal] : 1);
  });
}

main(process.argv.slice(2));
