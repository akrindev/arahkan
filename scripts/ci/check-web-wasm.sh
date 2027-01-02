#!/usr/bin/env bash
# Verifies the Web Dashboard bridge contract (issue #32): surface.wasm is a
# strictly zero-import wasm32-unknown-unknown cdylib, its ABI_VERSION matches
# the ESM host, the served host copy is in sync with apps/web/js, and a
# push/drain roundtrip works through the real exports.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

cmp apps/web/js/arahkan-host.js apps/web/web/arahkan-host.js
cmp apps/web/js/dashboard-session.js apps/web/web/dashboard-session.js
node apps/web/js/theme.test.mjs
node apps/web/js/dashboard-session.test.mjs

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
blood build arahkan.web --target wasm32-unknown-unknown --emit cdylib -o "$OUT/surface.wasm"
cp "$OUT/surface.wasm" apps/web/web/surface.wasm

HOST_ABI="$(sed -n 's/^export const ABI_VERSION = \([0-9]*\);/\1/p' apps/web/js/arahkan-host.js)"
test -n "$HOST_ABI"

SURFACE_WASM="$OUT/surface.wasm" HOST_ABI="$HOST_ABI" node <<'EOF'
const fs = require("node:fs");
const assert = require("node:assert");

(async () => {
  const bytes = fs.readFileSync(process.env.SURFACE_WASM);
  const module = await WebAssembly.compile(bytes);
  assert.strictEqual(
    WebAssembly.Module.imports(module).length, 0,
    "surface.wasm must have zero host imports",
  );
  const exports = WebAssembly.Module.exports(module).map((e) => e.name);
  for (const name of ["abi_version", "push_gateway_event", "drain_gateway_commands", "memory"]) {
    assert.ok(exports.includes(name), `missing export ${name}`);
  }
  const instance = await WebAssembly.instantiate(module, {});
  instance.exports.__wasm_call_ctors?.();
  assert.strictEqual(
    instance.exports.abi_version(), Number(process.env.HOST_ABI),
    "ABI_VERSION drift between Blood bridge and ESM host",
  );

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let trapped = false;
  const call = (fn, payload) => {
    if (trapped) throw new Error("surface.wasm instance is retired after a trap");
    const input = encoder.encode(JSON.stringify(payload));
    let inPtr;
    try {
      inPtr = instance.exports.blood_alloc(input.length, 16) >>> 0;
    } catch (error) {
      trapped = true;
      throw error;
    }
    if (!inPtr) throw new Error("blood_alloc failed");
    let cap = 65536;
    try {
      new Uint8Array(instance.exports.memory.buffer, inPtr, input.length).set(input);
      for (;;) {
        const allocCap = cap;
        let outPtr;
        try {
          outPtr = instance.exports.blood_alloc(allocCap, 16) >>> 0;
        } catch (error) {
          trapped = true;
          throw error;
        }
        if (!outPtr) throw new Error("blood_alloc failed");
        try {
          let written;
          try {
            written = instance.exports[fn](inPtr, input.length, outPtr, allocCap) >>> 0;
          } catch (error) {
            trapped = true;
            throw error;
          }
          if (written > allocCap) { cap = written; continue; }
          return JSON.parse(decoder.decode(
            new Uint8Array(instance.exports.memory.buffer, outPtr, written)));
        } finally {
          if (!trapped) {
            try {
              instance.exports.blood_free(outPtr, allocCap);
            } catch (error) {
              trapped = true;
              throw error;
            }
          }
        }
      }
    } finally {
      if (!trapped) instance.exports.blood_free(inPtr, input.length);
    }
  };

  const pushed = call("push_gateway_event", {
    state: null, width: 1440,
    event: { type: "connection", state: "connected", now_ms: 1000 },
  });
  assert.strictEqual(pushed.view.section, "overview");
  assert.strictEqual(pushed.view.nav.length, 5);
  const profiles = call("push_gateway_event", {
    state: pushed.state, width: 390,
    event: { type: "profile", profile_response: {
      seq: 4, active_profile: "balanced", available_profiles: ["balanced", "free-first"],
    } },
  });
  const switched = call("push_gateway_event", {
    state: profiles.state, width: 390,
    event: { type: "switch_profile", profile: "free-first" },
  });
  assert.strictEqual(switched.view.breakpoint, "compact");
  const drained = call("drain_gateway_commands", { state: switched.state });
  assert.strictEqual(drained.commands.length, 1);
  assert.strictEqual(drained.commands[0].path, "/api/v1/profile");
  console.log("web wasm bridge ok: zero imports, ABI parity, push/drain roundtrip");
})().catch((error) => { console.error(error); process.exit(1); });
EOF
