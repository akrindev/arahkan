#!/usr/bin/env node

const { spawn } = require("node:child_process");
const { constants, copyFileSync, existsSync } = require("node:fs");
const { constants: { signals } } = require("node:os");
const { join } = require("node:path");

const PLATFORM_PACKAGES = {
  "linux-x64": { pkg: "arahkan-linux-x64", bin: "bin/arahkan-daemon" },
  "darwin-arm64": { pkg: "arahkan-darwin-arm64", bin: "bin/arahkan-daemon" },
  "win32-x64": { pkg: "arahkan-windows-x64", bin: "bin/arahkan-daemon.exe" },
};

function main(args) {
  const platform = `${process.platform}-${process.arch}`;
  const entry = PLATFORM_PACKAGES[platform];
  if (!entry) {
    console.error(
      `Arahkan has no npm package for ${platform}. ` +
      "Supported platforms are Linux x64 (arahkan-linux-x64), macOS arm64 (arahkan-darwin-arm64), and Windows x64 (arahkan-windows-x64). " +
      "Download a standalone archive from https://github.com/akrindev/arahkan/releases or build from source.",
    );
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

  let binaryPath;
  try {
    binaryPath = require.resolve(`${entry.pkg}/${entry.bin}`);
  } catch {
    console.error(
      `Arahkan platform package "${entry.pkg}" is not installed for ${platform}. ` +
      "This occurs when optional dependencies are skipped (for example with --no-optional or --omit=optional). " +
      `Reinstall with optional dependencies enabled ("npm install -g arahkan") or install "${entry.pkg}" directly.`,
    );
    process.exitCode = 1;
    return;
  }
  if (!existsSync(binaryPath)) {
    console.error(
      `Arahkan platform binary "${binaryPath}" from "${entry.pkg}" is missing. ` +
      `Reinstall "arahkan" or "${entry.pkg}" to restore the executable.`,
    );
    process.exitCode = 1;
    return;
  }

  const env = { ...process.env };
  const webRoot = join(__dirname, "web");
  if (!env.ARAHKAN_WEB_ROOT && existsSync(join(webRoot, "index.html"))) {
    env.ARAHKAN_WEB_ROOT = webRoot;
  }
  const child = spawn(binaryPath, args, { stdio: "inherit", env });
  // Windows delivers console interrupts directly to the daemon.
  if (process.platform !== "win32") {
    process.on("SIGINT", () => child.kill("SIGINT"));
    process.on("SIGTERM", () => child.kill("SIGTERM"));
  }
  child.on("error", (error) => {
    console.error(`Could not start Arahkan: ${error.message}`);
    process.exitCode = 1;
  });
  child.on("close", (code, signal) => {
    process.exitCode = code ?? (signal ? 128 + signals[signal] : 1);
  });
}

main(process.argv.slice(2));
