#!/usr/bin/env node
// Behavioral tests for distribution/npm/cli.cjs across its CLI seam.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CLI_SRC = join(ROOT, "distribution/npm/cli.cjs");
const EXAMPLE_CONFIG = join(ROOT, "docs/examples/arahkan.toml");

const HOST_MAP = {
  "linux-x64": { pkg: "arahkan-linux-x64", bin: "bin/arahkan-daemon" },
  "darwin-arm64": { pkg: "arahkan-darwin-arm64", bin: "bin/arahkan-daemon" },
  "win32-x64": { pkg: "arahkan-windows-x64", bin: "bin/arahkan-daemon.exe" },
};

// Bun auto-installs missing packages from the registry when no node_modules
// directory exists. The staged layouts below deliberately omit the platform
// package in some cases, and that package now exists on npm, so auto-install
// would fetch it and mask the missing-package diagnostic under test. Disable
// it for every child CLI invocation so resolution sees only the staged layout.
const RUNTIME_ARGS = process.versions.bun ? ["--no-install"] : [];

function runCli(pkgDir, args, options = {}) {
  return spawnSync(process.execPath, [...RUNTIME_ARGS, join(pkgDir, "cli.cjs"), ...args], {
    cwd: pkgDir,
    encoding: "utf8",
    ...options,
  });
}

const hostKey = `${process.platform}-${process.arch}`;
const hostEntry = HOST_MAP[hostKey];
assert.ok(hostEntry, `test-npm-cli.mjs expects a supported host platform, got ${hostKey}`);

const tmpBase = process.env.TMPDIR || join(process.env.HOME || ".", ".cache/arahkan-70-tmp");
mkdirSync(tmpBase, { recursive: true });
const sandbox = mkdtempSync(join(tmpBase, "arahkan-npm-cli-test-"));

function stageRootPackage(destDir) {
  mkdirSync(join(destDir, "web"), { recursive: true });
  copyFileSync(CLI_SRC, join(destDir, "cli.cjs"));
  copyFileSync(EXAMPLE_CONFIG, join(destDir, "arahkan.toml.example"));
  writeFileSync(join(destDir, "web/index.html"), "<!doctype html>\n");
  writeFileSync(
    join(destDir, "package.json"),
    JSON.stringify({ name: "arahkan", version: "0.1.3", bin: { arahkan: "cli.cjs" } }, null, 2) + "\n",
  );
}

function stagePlatformPackage(rootDir, scriptBody) {
  const pkgDir = join(rootDir, "node_modules", hostEntry.pkg);
  const binPath = join(pkgDir, hostEntry.bin);
  mkdirSync(dirname(binPath), { recursive: true });
  writeFileSync(
    join(pkgDir, "package.json"),
    JSON.stringify({ name: hostEntry.pkg, version: "0.1.3" }, null, 2) + "\n",
  );
  writeFileSync(binPath, scriptBody, "utf8");
  if (process.platform !== "win32") {
    chmodSync(binPath, 0o755);
  }
  return binPath;
}

try {
  // 1. Missing optional platform package prints an actionable diagnostic and exits non-zero.
  {
    const pkgDir = join(sandbox, "missing-opt");
    stageRootPackage(pkgDir);
    const res = runCli(pkgDir, ["--version"]);
    assert.notEqual(res.status, 0, `expected non-zero exit when ${hostEntry.pkg} is missing`);
    assert.match(
      res.stderr,
      new RegExp(hostEntry.pkg),
      `expected missing-package diagnostic to name ${hostEntry.pkg}, got:\n${res.stderr}`,
    );
    assert.match(
      res.stderr,
      /--no-optional|optional/i,
      `expected missing-package diagnostic to mention optional dependencies, got:\n${res.stderr}`,
    );
    assert.doesNotMatch(
      res.stderr,
      /Error: Cannot find module/,
      `expected clean user diagnostic instead of raw stack trace, got:\n${res.stderr}`,
    );
  }

  // 2. Unsupported OS/CPU prints a clear diagnostic and exits non-zero.
  {
    const pkgDir = join(sandbox, "unsupported-platform");
    stageRootPackage(pkgDir);
    const cliPath = join(pkgDir, "cli.cjs");
    const res = spawnSync(
      process.execPath,
      [
        "-e",
        `Object.defineProperty(process, "platform", { value: "freebsd" });
         Object.defineProperty(process, "arch", { value: "riscv64" });
         process.argv = [process.execPath, ${JSON.stringify(cliPath)}, "--version"];
         require(${JSON.stringify(cliPath)});`,
      ],
      { cwd: pkgDir, encoding: "utf8" },
    );
    assert.notEqual(res.status, 0, "expected non-zero exit on unsupported platform");
    assert.match(
      res.stderr,
      /freebsd-riscv64/,
      `expected unsupported platform identifier in stderr, got:\n${res.stderr}`,
    );
    assert.match(
      res.stderr,
      /arahkan-linux-x64/,
      `expected supported platforms list in stderr, got:\n${res.stderr}`,
    );
  }

  // 3. Installed optional package resolves via require.resolve, wires ARAHKAN_WEB_ROOT,
  //    forwards CLI arguments, and preserves caller-provided ARAHKAN_WEB_ROOT.
  {
    const pkgDir = join(sandbox, "installed-opt");
    stageRootPackage(pkgDir);
    stagePlatformPackage(
      pkgDir,
      "#!/usr/bin/env sh\nprintf 'ARGS=%s\\nWEB=%s\\n' \"$*\" \"${ARAHKAN_WEB_ROOT:-}\"\n",
    );

    const envClean = { ...process.env };
    delete envClean.ARAHKAN_WEB_ROOT;
    const res = runCli(pkgDir, ["--version", "--extra"], { env: envClean });
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}; stderr:\n${res.stderr}`);
    assert.equal(
      res.stdout,
      `ARGS=--version --extra\nWEB=${join(pkgDir, "web")}\n`,
      `unexpected launcher output:\n${res.stdout}`,
    );

    const customWeb = join(sandbox, "custom-web");
    const resOverride = runCli(pkgDir, ["--version"], {
      env: { ...envClean, ARAHKAN_WEB_ROOT: customWeb },
    });
    assert.equal(resOverride.status, 0, `expected exit 0 with override; stderr:\n${resOverride.stderr}`);
    assert.equal(resOverride.stdout, `ARGS=--version\nWEB=${customWeb}\n`);
  }

  // 4. --init creates arahkan.toml and refuses to overwrite an existing file.
  {
    const pkgDir = join(sandbox, "init-test");
    const workDir = join(sandbox, "init-work");
    stageRootPackage(pkgDir);
    mkdirSync(workDir, { recursive: true });

    const first = runCli(pkgDir, ["--init"], { cwd: workDir });
    assert.equal(first.status, 0, `expected --init exit 0, stderr:\n${first.stderr}`);
    assert.equal(
      readFileSync(join(workDir, "arahkan.toml"), "utf8"),
      readFileSync(EXAMPLE_CONFIG, "utf8"),
    );

    const second = runCli(pkgDir, ["--init"], { cwd: workDir });
    assert.notEqual(second.status, 0, "expected second --init to refuse overwrite");
  }

  // 5. POSIX signal forwarding delivers SIGTERM to the spawned daemon.
  if (process.platform !== "win32") {
    const pkgDir = join(sandbox, "signal-test");
    stageRootPackage(pkgDir);
    const marker = join(sandbox, "sigterm-received");
    stagePlatformPackage(
      pkgDir,
      `#!/usr/bin/env sh
trap 'printf "got-term" > ${JSON.stringify(marker)}; exit 0' TERM
printf "ready\\n"
while true; do sleep 1; done
`,
    );

    await new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(process.execPath, [...RUNTIME_ARGS, join(pkgDir, "cli.cjs")], {
        cwd: pkgDir,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      let sent = false;
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.stdout.on("data", (chunk) => {
        if (!sent && chunk.toString("utf8").includes("ready")) {
          sent = true;
          child.kill("SIGTERM");
        }
      });
      child.on("error", rejectPromise);
      child.on("close", (code) => {
        try {
          assert.equal(sent, true, `child never became ready; stderr:\n${stderr}`);
          assert.equal(code, 0, `expected exit 0 after SIGTERM trap, got ${code}; stderr:\n${stderr}`);
          assert.equal(readFileSync(marker, "utf8"), "got-term");
          resolvePromise();
        } catch (err) {
          rejectPromise(err);
        }
      });
    });
  }

  console.log("ok: npm cli.cjs behavioral tests passed (5/5)");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
