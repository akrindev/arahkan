import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  LOBE_ICONS_ATTRIBUTION,
  PROVIDER_MARK_PATHS,
  providerMonogram,
  resolveProviderPresentation,
} from "./dashboard-session.js";

const sessionSource = readFileSync(new URL("./dashboard-session.js", import.meta.url), "utf8");
const hostSource = readFileSync(new URL("./arahkan-host.js", import.meta.url), "utf8");
const stylesheet = readFileSync(new URL("../web/styles.css", import.meta.url), "utf8");

test("Lobe Icons registry bundles all seven Provider families and twelve built-ins locally with MIT attribution", () => {
  assert.equal(LOBE_ICONS_ATTRIBUTION.package, "@lobehub/icons-static-svg");
  assert.equal(LOBE_ICONS_ATTRIBUTION.version, "1.107.0");
  assert.equal(LOBE_ICONS_ATTRIBUTION.license, "MIT");
  assert.match(sessionSource, /MIT License/);
  assert.match(sessionSource, /Copyright \(c\) 2023 LobeHub/);
  assert.match(sessionSource, /@lobehub\/icons-static-svg.*1\.107\.0|Lobe Icons static SVG 1\.107\.0/);

  const requiredMarks = [
    // Seven Provider families (including subscription vs API-key variants)
    "codex", "openai", "claude", "anthropic", "geminicli", "gemini",
    "antigravity", "grok", "xai", "deepseek", "opencode",
    // Remaining existing built-ins and preserved github mapping
    "openrouter", "groq", "mistral", "together", "fireworks", "ollama", "lmstudio", "github",
  ];
  for (const markId of requiredMarks) {
    assert.ok(Object.hasOwn(PROVIDER_MARK_PATHS, markId), `Missing local SVG mark '${markId}'`);
    const paths = PROVIDER_MARK_PATHS[markId];
    assert.ok(Array.isArray(paths) && paths.length >= 1, `Mark '${markId}' must have >= 1 SVG path`);
    for (const d of paths) {
      assert.equal(typeof d, "string");
      assert.ok(d.length > 10, `Mark '${markId}' path looks empty`);
      assert.ok(!/https?:\/\//i.test(d), `Mark '${markId}' must never embed external URLs`);
    }
  }

  // Zero CDN or external icon requests in Web host assets.
  assert.doesNotMatch(sessionSource, /cdn\.|unpkg\.com|jsdelivr|thesvg\.org|raw\.githubusercontent/i);
  assert.doesNotMatch(hostSource, /cdn\.|unpkg\.com|jsdelivr|thesvg\.org|raw\.githubusercontent/i);
});

test("resolveProviderPresentation distinguishes subscription and API-key marks per DESIGN.md", () => {
  const cases = [
    ["codex", "Codex", "codex"],
    ["chatgpt", "ChatGPT", "openai"],
    ["openai", "OpenAI", "openai"],
    ["claude-code", "Claude Code", "claude"],
    ["claude", "Claude", "claude"],
    ["anthropic", "Anthropic", "anthropic"],
    ["gemini-cli", "Gemini CLI", "geminicli"],
    ["gemini", "Gemini", "gemini"],
    ["antigravity", "Antigravity", "antigravity"],
    ["grok-build", "Grok Build", "grok"],
    ["grok-cli", "Grok Build", "grok"],
    ["xai", "xAI", "xai"],
    ["deepseek", "DeepSeek", "deepseek"],
    ["opencode-go", "OpenCode Go", "opencode"],
    ["opencode-zen", "OpenCode Zen", "opencode"],
    ["openrouter", "OpenRouter", "openrouter"],
    ["groq", "Groq", "groq"],
    ["mistral", "Mistral", "mistral"],
    ["together", "Together", "together"],
    ["fireworks", "Fireworks", "fireworks"],
    ["ollama", "Ollama", "ollama"],
    ["lmstudio", "LM Studio", "lmstudio"],
    ["github", "GitHub", "github"],
  ];

  for (const [id, expectedName, expectedMark] of cases) {
    const resolved = resolveProviderPresentation(id);
    assert.equal(resolved.kind, "brand", `Expected brand mark for ${id}`);
    assert.equal(resolved.displayName, expectedName, `Display name mismatch for ${id}`);
    assert.equal(resolved.markId, expectedMark, `Mark mismatch for ${id}`);
    assert.ok(Array.isArray(resolved.paths) && resolved.paths.length > 0);
  }

  assert.notEqual(resolveProviderPresentation("codex").markId, resolveProviderPresentation("openai").markId);
  assert.notEqual(resolveProviderPresentation("claude-code").markId, resolveProviderPresentation("anthropic").markId);
  assert.notEqual(resolveProviderPresentation("gemini-cli").markId, resolveProviderPresentation("gemini").markId);
  assert.notEqual(resolveProviderPresentation("grok-build").markId, resolveProviderPresentation("xai").markId);
  assert.equal(resolveProviderPresentation("chatgpt").markId, resolveProviderPresentation("openai").markId);
  assert.equal(resolveProviderPresentation("opencode-go").markId, resolveProviderPresentation("opencode-zen").markId);
});

test("resolveProviderPresentation honors WASM view provider_identities, custom monograms, and neutral redacted state", () => {
  const fromWasm = resolveProviderPresentation("custom-vllm", {
    "custom-vllm": {
      display_name: "custom-vllm",
      mark_kind: "Monogram",
      monogram: "CV",
      is_known: false,
    },
  });
  assert.equal(fromWasm.kind, "monogram");
  assert.equal(fromWasm.displayName, "custom-vllm");
  assert.equal(fromWasm.monogram, "CV");
  assert.equal(fromWasm.paths, null);

  assert.equal(providerMonogram("internal-vllm"), "IV");
  assert.equal(providerMonogram("acme"), "AC");
  assert.equal(providerMonogram("x"), "X");
  assert.equal(providerMonogram("---"), "PR");

  for (const redacted of [
    resolveProviderPresentation("redacted"),
    resolveProviderPresentation(""),
    resolveProviderPresentation("anthropic", undefined, { redacted: true }),
    resolveProviderPresentation("codex", { codex: { display_name: "Redacted Provider", mark_kind: "Redacted" } }),
  ]) {
    assert.equal(redacted.kind, "redacted");
    assert.equal(redacted.markId, "");
    assert.equal(redacted.monogram, "");
    assert.equal(redacted.paths, null);
  }
});

test("Provider icon styles define 24 px slots, 16-18 px marks, active accent semantics, and forced-colors rules", () => {
  assert.match(stylesheet, /\.provider-slot\b[^}]*inline-size:\s*24px/);
  assert.match(stylesheet, /\.provider-mark\b[^}]*inline-size:\s*24px/);
  assert.match(stylesheet, /\.provider-monogram\b/);
  assert.match(stylesheet, /@media\s*\(forced-colors:\s*active\)/);
  assert.match(stylesheet, /CanvasText/);
  assert.doesNotMatch(stylesheet, /^\.provider-logo\s*\{\s*color:\s*var\(--logo-accent\);\s*\}/m);
});
