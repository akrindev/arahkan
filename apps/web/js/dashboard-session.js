// Session custody and SSE connection lifecycle for the Dashboard host.
// Kept free of DOM access so the lock, origin-switch, and reconnect rules
// are unit-testable under node:test; arahkan-host.js owns rendering.

export const SESSION_KEY = "arahkan.session";

export function readPairingLink(hash, destinations) {
  const fragment = new URLSearchParams(hash.slice(1));
  if (!fragment.has("pair")) return null;
  const section = fragment.get("section");
  return {
    code: fragment.get("pair"),
    destination: destinations.includes(section) ? "#" + section : "",
  };
}

export async function requestPairingSession(origin, code, request = fetch) {
  let response;
  try {
    response = await request(`${origin}/api/v1/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { status: "unreachable" };
  }
  if (response.status === 400 || response.status === 401) return { status: "rejected" };
  if (!response.ok) return { status: "unavailable" };
  const reply = await response.json().catch(() => null);
  if (typeof reply?.access_token !== "string" || !reply.access_token) {
    return { status: "unavailable" };
  }
  return { status: "accepted", token: reply.access_token };
}

// Allow same-origin (""), loopback HTTP, and HTTPS origins only.
// Non-loopback HTTP, non-HTTP schemes, userinfo, paths, queries, and
// fragments are rejected so credentials never leave over cleartext.
export function isAllowedGatewayOrigin(origin) {
  if (origin === "") return true;
  if (typeof origin !== "string" || origin.includes("?") || origin.includes("#")) return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") {
    return url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  }
  return false;
}

// Parse serialized row action strings while preserving colons inside
// account IDs (for example "toggle_account:team:prod:true").
// Serving observations are optional. Configuration, stale data, and redaction
// cannot establish an active path.
export function describeRouteActivity(route, { stale = false, redacted = false, nowMs = Date.now() } = {}) {
  const observed = ["serving", "unobserved", "cooldown", "reauth", "stale"];
  const status = ({ activity, serving_until_ms, cooldown_until_ms }) => {
    if (redacted) return "configured";
    if (stale) return "stale";
    if (activity === "serving" && serving_until_ms && serving_until_ms <= nowMs) return "unobserved";
    if (activity === "cooldown" && cooldown_until_ms && cooldown_until_ms <= nowMs) return "unobserved";
    return observed.includes(activity) ? activity : "configured";
  };
  const targets = route.targets.map(status);
  let spillover = "blocked";
  if (route.allow_paid_spillover || (!redacted && route.paid_target)) {
    spillover = "unavailable";
    if (!redacted) {
      if (stale) {
        spillover = "stale";
      } else if (route.paid_target) {
        const paid = status(route.paid_target);
        spillover = paid === "serving" ? "active" : paid === "unobserved" ? "inactive" : paid;
      } else if (["active", "inactive", "stale"].includes(route.spillover_activity)) {
        spillover = route.spillover_activity;
      }
    }
  }
  const pool = !redacted && route.pool_target ? status(route.pool_target) : undefined;
  return pool ? { targets, spillover, pool } : { targets, spillover };
}

// Detail fragments contain opaque numbers. Across masked refreshes a changed
// chain list invalidates old choices because the Gateway supplies no masked IDs.
export function indexRouteChoices(current, { loaded, redacted, chains }) {
  if (!loaded) {
    return current && redacted && !current.redacted
      ? { ...current, choices: current.choices.map(({ key }) => ({ key, name: "" })) }
      : current;
  }
  const previous = current?.choices ?? [];
  const shape = JSON.stringify(chains.map(({ strategy, targets, allow_paid_spillover }) =>
    [strategy, targets.map(({ weight }) => weight), allow_paid_spillover]));
  const privacyChanged = current && current.redacted !== redacted;
  const samePositions = (privacyChanged || redacted) && current?.shape === shape;
  const names = !redacted && !privacyChanged
    ? new Map(previous.map(({ name, key }) => [name, key]))
    : new Map();
  let next = current?.next ?? 1;
  const choices = chains.map(({ name }, index) => ({
    name: redacted ? "" : name,
    key: (samePositions ? previous[index]?.key : names.get(name)) ?? `#routes/@${next++}`,
  }));
  return { choices, redacted, shape, next };
}

export function parseRowAction(action) {
  if (typeof action !== "string") return null;
  if (action === "lock" || action === "sign_out" || action === "enable_privacy_mode") {
    return { type: action };
  }
  if (action.startsWith("switch_profile:")) {
    return { type: "switch_profile", profile: action.slice("switch_profile:".length) };
  }
  if (action.startsWith("toggle_account:")) {
    const prefix = "toggle_account:".length;
    const sep = action.lastIndexOf(":");
    if (sep > prefix) {
      return {
        type: "toggle_account",
        id: action.slice(prefix, sep),
        enabled: action.slice(sep + 1) === "true",
      };
    }
  }
  return null;
}

// Classify an Upstream Account toggle reply (or transport failure when
// status is null) into actionable operator guidance and whether the host
// must re-read current state from the Gateway.
export function classifyAccountToggleResponse(status, body, accountId, targetEnabled) {
  if (status == null) {
    return {
      outcome: "connection_lost",
      reread: true,
      message: "Connection was interrupted before confirmation arrived. Current state has been reloaded from the Gateway; verify the Upstream Account status before trying again.",
    };
  }
  if (status === 200) {
    const accounts = Array.isArray(body?.accounts) ? body.accounts : null;
    const match = accounts?.find((entry) => entry?.id === accountId);
    if (Number.isSafeInteger(body?.seq) && match && match.enabled === targetEnabled) {
      return {
        outcome: "confirmed",
        reread: true,
        message: targetEnabled ? "enabled." : "disabled.",
      };
    }
    return {
      outcome: "ambiguous",
      reread: true,
      message: "The Gateway returned an ambiguous result. Current state has been reloaded from the Gateway; verify the Upstream Account status before trying again.",
    };
  }
  if (status === 401) {
    return {
      outcome: "reauth",
      reread: false,
      message: "This pairing session expired or was revoked. Pair this browser again to toggle Upstream Accounts.",
    };
  }
  if (status === 403) {
    return {
      outcome: "forbidden",
      reread: true,
      message: "Insufficient permissions to toggle this Upstream Account. Use a permitted session or an admin bearer token on the Gateway host.",
    };
  }
  if (status === 404) {
    return {
      outcome: "not_found",
      reread: true,
      message: "This Upstream Account was not found on the Gateway. Reloading current configuration.",
    };
  }
  if (status === 409) {
    return {
      outcome: "conflict",
      reread: true,
      message: "Gateway configuration changed while saving. Reloading current state before another attempt.",
    };
  }
  if (status === 503) {
    if (body?.error === "config_not_persistent") {
      return {
        outcome: "not_persistent",
        reread: false,
        message: "Configuration cannot be persisted because the Gateway was started without a configuration file. Restart the Gateway with --config <path> pointing to a writable arahkan.toml file.",
      };
    }
    if (body?.error === "config_unavailable") {
      return {
        outcome: "config_unavailable",
        reread: true,
        message: "The Gateway could not write its configuration file. Check file permissions on arahkan.toml on the Gateway host, then reload and try again.",
      };
    }
  }
  if (status >= 500) {
    return {
      outcome: "ambiguous",
      reread: true,
      message: `The Gateway returned an ambiguous result (HTTP ${status}). Current state has been reloaded from the Gateway; verify the Upstream Account status before trying again.`,
    };
  }
  return {
    outcome: "rejected",
    reread: true,
    message: `The Gateway rejected the Upstream Account change (HTTP ${status}). Reloading current state.`,
  };
}

// Defer reordering mounted rows while an operator has focus or expanded
// details inside the list, while still dropping removed rows and appending
// newly added ones.
export function preserveRowOrder(mountedKeys, incomingKeys, keepInPlace) {
  if (!keepInPlace || !mountedKeys.length) return [...incomingKeys];
  const positions = new Map(mountedKeys.map((key, index) => [key, index]));
  return [...incomingKeys].sort(
    (a, b) => (positions.get(a) ?? Infinity) - (positions.get(b) ?? Infinity),
  );
}

const utcResetFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

// Format an absolute UTC reset timestamp and calm countdown (minute
// precision, avoiding per-second animation churn). Returns known=false
// for missing or zero timestamps so unknown resets stay explicit.
export function formatResetInfo(resetMs, nowMs) {
  if (typeof resetMs !== "number" || !Number.isFinite(resetMs) || resetMs <= 0) {
    return { known: false, absolute: "Reset unknown", countdown: "", iso: "" };
  }
  const date = new Date(resetMs);
  if (Number.isNaN(date.getTime())) {
    return { known: false, absolute: "Reset unknown", countdown: "", iso: "" };
  }
  const absolute = `Resets ${utcResetFormatter.format(date)} UTC`;
  const iso = date.toISOString();
  const remainingMs = resetMs - nowMs;
  let countdown = "Reset due";
  if (remainingMs > 0) {
    const totalMinutes = Math.floor(remainingMs / 60_000);
    if (totalMinutes < 1) {
      countdown = "in <1m";
    } else if (totalMinutes < 60) {
      countdown = `in ${totalMinutes}m`;
    } else if (totalMinutes < 1440) {
      const hours = Math.floor(totalMinutes / 60);
      const mins = String(totalMinutes % 60).padStart(2, "0");
      countdown = `in ${hours}h ${mins}m`;
    } else {
      const days = Math.floor(totalMinutes / 1440);
      const hours = Math.floor((totalMinutes % 1440) / 60);
      countdown = `in ${days}d ${hours}h`;
    }
  }
  return { known: true, absolute, countdown, iso };
}

// Return the elapsed window percentage (0.5..99.5) only when both period
// start and end are determinable (Fixed/Rolling window with period_sec > 0
// and resetMs > 0, with nowMs strictly inside the active period).
export function computeElapsedWindowPct(resetMs, periodSec, nowMs) {
  if (
    typeof resetMs !== "number" || !Number.isFinite(resetMs) || resetMs <= 0 ||
    typeof periodSec !== "number" || !Number.isFinite(periodSec) || periodSec <= 0
  ) {
    return null;
  }
  const periodMs = periodSec * 1000;
  const startMs = resetMs - periodMs;
  if (nowMs <= startMs || nowMs >= resetMs) return null;
  const pct = ((nowMs - startMs) / periodMs) * 100;
  const rounded = Math.round(pct * 10) / 10;
  return Math.min(99.5, Math.max(0.5, rounded));
}

export function mergeReadFailures(previous, updates) {
  const next = {
    snapshot: Boolean(previous?.snapshot),
    budgets: Boolean(previous?.budgets),
    config: Boolean(previous?.config),
    profile: Boolean(previous?.profile),
  };
  for (const key of ["snapshot", "budgets", "config", "profile"]) {
    if (Object.hasOwn(updates, key)) next[key] = Boolean(updates[key]);
  }
  return next;
}

// Mirrors ConnectTool.all() and ConnectTool.target_mode() in pkg/domain/connect.blood.
export const CONNECT_TOOLS = [
  { slug: "claude-code", name: "Claude Code", mode: "file", targetHint: "~/.claude/settings.json" },
  { slug: "codex", name: "Codex CLI", mode: "file", targetHint: "~/.codex/config.toml" },
  { slug: "aider", name: "Aider", mode: "file", targetHint: "~/.aider.conf.yml" },
  { slug: "cursor", name: "Cursor", mode: "ui-only", targetHint: "Cursor Settings UI" },
  { slug: "cline", name: "Cline (VS Code)", mode: "ui-only", targetHint: "Cline VS Code extension UI" },
  { slug: "opencode", name: "OpenCode", mode: "file", targetHint: "~/.config/opencode/opencode.json" },
  { slug: "zed", name: "Zed", mode: "file", targetHint: "~/.config/zed/settings.json" },
];

function isLoopbackHostname(hostname) {
  if (!hostname) return false;
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "localhost." || lower === "[::1]" || lower === "::1") {
    return true;
  }
  const parts = lower.split(".");
  if (parts.length !== 4 || parts[0] !== "127") return false;
  return parts.every((seg) => /^\d{1,3}$/.test(seg) && Number(seg) <= 255);
}

function isLoopbackOriginUrl(origin) {
  if (!origin) return true;
  try {
    return isLoopbackHostname(new URL(origin).hostname);
  } catch {
    return false;
  }
}

export function normalizeInferenceAddress(raw) {
  if (typeof raw !== "string") {
    return { ok: false, error: "Enter an http:// or https:// inference address reachable by your client." };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter an http:// or https:// inference address reachable by your client." };
  }
  if (/[^\x21-\x7e]|[?#@\\]/.test(trimmed)) {
    return { ok: false, error: "Address must use printable ASCII without spaces, credentials, query parameters, or fragments." };
  }
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
    return { ok: false, error: "Address must start with http:// or https://." };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Enter a valid URL with a host, such as http://127.0.0.1:8787 or https://gateway.example:8787." };
  }
  if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, error: "Address must include a host without credentials, query parameters, or fragments." };
  }
  const schemeLen = parsed.protocol.length + 2;
  let end = trimmed.length;
  while (end > schemeLen && trimmed[end - 1] === "/") end -= 1;
  const noSlash = trimmed.slice(0, end);
  if (noSlash.length <= schemeLen) {
    return { ok: false, error: "Address must include a host." };
  }
  const rootUrl = noSlash.endsWith("/v1") && noSlash.length > schemeLen + 3
    ? noSlash.slice(0, -3)
    : noSlash;
  try {
    const check = new URL(rootUrl);
    if (!check.hostname) return { ok: false, error: "Address must include a host." };
  } catch {
    return { ok: false, error: "Enter a valid inference address." };
  }
  const cleartextRemote = parsed.protocol === "http:" && !isLoopbackHostname(parsed.hostname);
  return {
    ok: true,
    rootUrl,
    openaiUrl: `${rootUrl}/v1`,
    cleartextRemote,
  };
}

export function resolveAccessEndpoint(access, controlOrigin, manualAddress = "") {
  let baseStatus = access?.endpoint_status ?? "unavailable";
  if (baseStatus === "known" && controlOrigin && !isLoopbackOriginUrl(controlOrigin)) {
    baseStatus = "remote_unknown";
  }
  if (manualAddress && manualAddress.trim()) {
    const normalized = normalizeInferenceAddress(manualAddress);
    if (normalized.ok) {
      return {
        status: "manual",
        baseStatus,
        rootUrl: normalized.rootUrl,
        openaiUrl: normalized.openaiUrl,
        cleartextRemote: normalized.cleartextRemote,
        needsManual: false,
      };
    }
  }
  if (baseStatus === "known" && access?.inference_root_url) {
    const rootUrl = access.inference_root_url;
    const openaiUrl = access.inference_openai_url || `${rootUrl}/v1`;
    let cleartextRemote = false;
    try {
      const parsed = new URL(rootUrl);
      cleartextRemote = parsed.protocol === "http:" && !isLoopbackHostname(parsed.hostname);
    } catch { /* keep false */ }
    return {
      status: "known",
      baseStatus: "known",
      rootUrl,
      openaiUrl,
      cleartextRemote,
      needsManual: false,
    };
  }
  return {
    status: baseStatus,
    baseStatus,
    rootUrl: "",
    openaiUrl: "",
    cleartextRemote: false,
    needsManual: baseStatus !== "unavailable",
  };
}

function shellQuoteArg(value) {
  if (/^[A-Za-z0-9._:/@-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildConnectCommands({ toolSlug, route = "", baseUrl = "" }) {
  const tool = CONNECT_TOOLS.find((entry) => entry.slug === toolSlug) ?? CONNECT_TOOLS[0];
  const cleanRoute = typeof route === "string" ? route.trim() : "";
  const cleanUrl = typeof baseUrl === "string" ? baseUrl.trim() : "";
  const list = "arahkan connect --list";
  const restore = `arahkan connect ${tool.slug} --restore`;
  const hasRoute = cleanRoute.length > 0 && !/[\x00-\x1f\x7f]/.test(cleanRoute);
  const hasUrl = cleanUrl.length > 0;
  if (!hasRoute || !hasUrl) {
    return {
      tool,
      ready: false,
      missing: !hasRoute && !hasUrl ? "both" : (!hasUrl ? "address" : "route"),
      list,
      preview: "",
      apply: "",
      restore,
    };
  }
  const routeArg = shellQuoteArg(cleanRoute);
  const routeFlag = cleanRoute.startsWith("-") ? `--route=${routeArg}` : `--route ${routeArg}`;
  const urlArg = shellQuoteArg(cleanUrl);
  const baseCmd = `arahkan connect ${tool.slug} ${routeFlag} --base-url ${urlArg}`;
  return {
    tool,
    ready: true,
    missing: "",
    list,
    preview: `${baseCmd} --print-only`,
    apply: baseCmd,
    restore,
  };
}

// A remembered token is stored bound to the Gateway origin that issued
// it. Restoring it for any other origin discards it, so a token can
// never be replayed against a different Gateway after an origin switch
// or a reload. Legacy unbound values are discarded the same way.
export class SessionCustody {
  constructor(storage) {
    this.storage = storage;
    this.token = null;
    this.origin = "";
    this.generation = 0;
  }

  ticket() {
    return { generation: this.generation, origin: this.origin, token: this.token };
  }

  isCurrent(ticket) {
    return (
      ticket.generation === this.generation &&
      ticket.origin === this.origin &&
      ticket.token === this.token
    );
  }

  adopt(token, origin, remember) {
    if (!isAllowedGatewayOrigin(origin)) {
      throw new Error("Disallowed Gateway origin");
    }
    this.token = token;
    this.origin = origin;
    if (remember) {
      this.storage.setItem(SESSION_KEY, JSON.stringify({ token, origin }));
    } else {
      this.storage.removeItem(SESSION_KEY);
    }
  }

  restore(origin) {
    if (!isAllowedGatewayOrigin(origin)) {
      this.storage.removeItem(SESSION_KEY);
      this.origin = "";
      return null;
    }
    this.origin = origin;
    const raw = this.storage.getItem(SESSION_KEY);
    if (!raw) return null;
    let bound = null;
    try {
      bound = JSON.parse(raw);
    } catch {
      bound = null;
    }
    if (!bound || typeof bound.token !== "string" || bound.origin !== origin) {
      this.storage.removeItem(SESSION_KEY);
      return null;
    }
    this.token = bound.token;
    return this.token;
  }

  // Lock always clears storage, even when no token is held in memory
  // (a pairing fragment can supersede the restore path while a
  // remembered token still sits in sessionStorage).
  lock() {
    this.storage.removeItem(SESSION_KEY);
    this.token = null;
    this.generation += 1;
  }

  // Returns true when the origin actually changed. Switching locks the
  // previous session first, so its token is never sent to the new
  // origin, and bumps the generation so in-flight work from the old
  // Gateway is discarded when it lands.
  switchOrigin(origin) {
    if (!isAllowedGatewayOrigin(origin)) {
      throw new Error("Disallowed Gateway origin");
    }
    if (origin === this.origin) return false;
    this.lock();
    this.origin = origin;
    return true;
  }
}

// One live SSE stream at a time. restart() aborts the current stream
// and starts its replacement immediately; the aborted run clearing its
// own slot must not cancel or block the replacement.
export class SseConnection {
  constructor() {
    this.controller = null;
    this.timer = null;
  }

  get active() {
    return this.controller !== null;
  }

  start(run) {
    if (this.controller) return false;
    const controller = new AbortController();
    this.controller = controller;
    let outcome;
    try {
      outcome = run(controller.signal);
    } catch {
      outcome = null;
    }
    Promise.resolve(outcome).catch(() => {})
      .finally(() => {
        if (this.controller === controller) this.controller = null;
      });
    return true;
  }

  restart(run) {
    this.#clearTimer();
    const previous = this.controller;
    this.controller = null;
    previous?.abort();
    return this.start(run);
  }

  schedule(run, delayMs) {
    if (this.timer) return false;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.start(run);
    }, delayMs);
    return true;
  }

  stop() {
    this.#clearTimer();
    const previous = this.controller;
    this.controller = null;
    previous?.abort();
  }

  #clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

// Provider marks from Lobe Icons static SVG (@lobehub/icons-static-svg v1.107.0)
// https://github.com/lobehub/lobe-icons
// MIT License
//
// Copyright (c) 2023 LobeHub
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
export const LOBE_ICONS_ATTRIBUTION = Object.freeze({
  package: "@lobehub/icons-static-svg",
  version: "1.107.0",
  license: "MIT",
  source: "https://github.com/lobehub/lobe-icons",
});

export const PROVIDER_MARK_PATHS = Object.freeze({
  codex: ["M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z"],
  openai: ["M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"],
  claude: ["M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"],
  anthropic: ["M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm4.132 9.959L8.453 7.687 6.205 13.48H10.7z"],
  geminicli: ["M16.793 10.358v3.867L7.236 18.82v-2.8l7.751-3.728-7.75-3.728V5.763l9.556 4.595z", "M19.608 0A4.392 4.392 0 0124 4.392v15.216A4.392 4.392 0 0119.608 24H4.392A4.392 4.392 0 010 19.608V4.392A4.392 4.392 0 014.392 0h15.216zM4.26 1.444A2.816 2.816 0 001.444 4.26v15.48a2.816 2.816 0 002.816 2.816h15.48a2.816 2.816 0 002.816-2.816V4.26a2.816 2.816 0 00-2.816-2.816H4.26z"],
  gemini: ["M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z"],
  antigravity: ["M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"],
  grok: ["M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"],
  xai: ["M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z"],
  deepseek: ["M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z"],
  opencode: ["M16 6H8v12h8V6zm4 16H4V2h16v20z"],
  openrouter: ["M18.654 3.87a5.087 5.087 0 110 10.174L23.7 19.09c.64.641.187 1.737-.72 1.737H8.48a8.479 8.479 0 010-16.958h10.175zM8.479 7.26a5.087 5.087 0 100 10.176 5.087 5.087 0 000-10.175z"],
  groq: ["M12.036 2c-3.853-.035-7 3-7.036 6.781-.035 3.782 3.055 6.872 6.908 6.907h2.42v-2.566h-2.292c-2.407.028-4.38-1.866-4.408-4.23-.029-2.362 1.901-4.298 4.308-4.326h.1c2.407 0 4.358 1.915 4.365 4.278v6.305c0 2.342-1.944 4.25-4.323 4.279a4.375 4.375 0 01-3.033-1.252l-1.851 1.818A7 7 0 0012.029 22h.092c3.803-.056 6.858-3.083 6.879-6.816v-6.5C18.907 4.963 15.817 2 12.036 2z"],
  mistral: ["M3.428 3.4h3.429v3.428h3.429v3.429h-.002 3.431V6.828h3.427V3.4h3.43v13.714H24v3.429H13.714v-3.428h-3.428v-3.429h-3.43v3.428h3.43v3.429H0v-3.429h3.428V3.4zm10.286 13.715h3.428v-3.429h-3.427v3.429z"],
  together: ["M23.197 4.503A6 6 0 0015 2.307a5.973 5.973 0 00-2.995 4.933l5.996.008v.515h-5.996c.039.937.298 1.87.8 2.74a6 6 0 1010.39-6z", "M.805 4.5A6 6 0 003 12.697a5.972 5.972 0 005.77.127L5.779 7.627l.446-.257 2.997 5.192A6 6 0 10.804 4.5z", "M12 23.894a6 6 0 005.999-6c0-2.13-1.1-3.996-2.775-5.06l-3.005 5.189-.444-.258 2.997-5.192A6 6 0 1012 23.894z"],
  fireworks: ["M14.8 5l-2.801 6.795L9.195 5H7.397l3.072 7.428a1.64 1.64 0 003.038.002L16.598 5H14.8zm1.196 10.352l5.124-5.244-.699-1.669-5.596 5.739a1.664 1.664 0 00-.343 1.807 1.642 1.642 0 001.516 1.012L16 17l8-.02-.699-1.669-7.303.041h-.002zM2.88 10.104l.699-1.669 5.596 5.739c.468.479.603 1.189.343 1.807a1.643 1.643 0 01-1.516 1.012l-8-.018-.002.002.699-1.669 7.303.042-5.122-5.246z"],
  ollama: ["M7.905 1.09c.216.085.411.225.588.41.295.306.544.744.734 1.263.191.522.315 1.1.362 1.68a5.054 5.054 0 012.049-.636l.051-.004c.87-.07 1.73.087 2.48.474.101.053.2.11.297.17.05-.569.172-1.134.36-1.644.19-.52.439-.957.733-1.264a1.67 1.67 0 01.589-.41c.257-.1.53-.118.796-.042.401.114.745.368 1.016.737.248.337.434.769.561 1.287.23.934.27 2.163.115 3.645l.053.04.026.019c.757.576 1.284 1.397 1.563 2.35.435 1.487.216 3.155-.534 4.088l-.018.021.002.003c.417.762.67 1.567.724 2.4l.002.03c.064 1.065-.2 2.137-.814 3.19l-.007.01.01.024c.472 1.157.62 2.322.438 3.486l-.006.039a.651.651 0 01-.747.536.648.648 0 01-.54-.742c.167-1.033.01-2.069-.48-3.123a.643.643 0 01.04-.617l.004-.006c.604-.924.854-1.83.8-2.72-.046-.779-.325-1.544-.8-2.273a.644.644 0 01.18-.886l.009-.006c.243-.159.467-.565.58-1.12a4.229 4.229 0 00-.095-1.974c-.205-.7-.58-1.284-1.105-1.683-.595-.454-1.383-.673-2.38-.61a.653.653 0 01-.632-.371c-.314-.665-.772-1.141-1.343-1.436a3.288 3.288 0 00-1.772-.332c-1.245.099-2.343.801-2.67 1.686a.652.652 0 01-.61.425c-1.067.002-1.893.252-2.497.703-.522.39-.878.935-1.066 1.588a4.07 4.07 0 00-.068 1.886c.112.558.331 1.02.582 1.269l.008.007c.212.207.257.53.109.785-.36.622-.629 1.549-.673 2.44-.05 1.018.186 1.902.719 2.536l.016.019a.643.643 0 01.095.69c-.576 1.236-.753 2.252-.562 3.052a.652.652 0 01-1.269.298c-.243-1.018-.078-2.184.473-3.498l.014-.035-.008-.012a4.339 4.339 0 01-.598-1.309l-.005-.019a5.764 5.764 0 01-.177-1.785c.044-.91.278-1.842.622-2.59l.012-.026-.002-.002c-.293-.418-.51-.953-.63-1.545l-.005-.024a5.352 5.352 0 01.093-2.49c.262-.915.777-1.701 1.536-2.269.06-.045.123-.09.186-.132-.159-1.493-.119-2.73.112-3.67.127-.518.314-.95.562-1.287.27-.368.614-.622 1.015-.737.266-.076.54-.059.797.042zm4.116 9.09c.936 0 1.8.313 2.446.855.63.527 1.005 1.235 1.005 1.94 0 .888-.406 1.58-1.133 2.022-.62.375-1.451.557-2.403.557-1.009 0-1.871-.259-2.493-.734-.617-.47-.963-1.13-.963-1.845 0-.707.398-1.417 1.056-1.946.668-.537 1.55-.849 2.485-.849zm0 .896a3.07 3.07 0 00-1.916.65c-.461.37-.722.835-.722 1.25 0 .428.21.829.61 1.134.455.347 1.124.548 1.943.548.799 0 1.473-.147 1.932-.426.463-.28.7-.686.7-1.257 0-.423-.246-.89-.683-1.256-.484-.405-1.14-.643-1.864-.643zm.662 1.21l.004.004c.12.151.095.37-.056.49l-.292.23v.446a.375.375 0 01-.376.373.375.375 0 01-.376-.373v-.46l-.271-.218a.347.347 0 01-.052-.49.353.353 0 01.494-.051l.215.172.22-.174a.353.353 0 01.49.051zm-5.04-1.919c.478 0 .867.39.867.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zm8.706 0c.48 0 .868.39.868.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zM7.44 2.3l-.003.002a.659.659 0 00-.285.238l-.005.006c-.138.189-.258.467-.348.832-.17.692-.216 1.631-.124 2.782.43-.128.899-.208 1.404-.237l.01-.001.019-.034c.046-.082.095-.161.148-.239.123-.771.022-1.692-.253-2.444-.134-.364-.297-.65-.453-.813a.628.628 0 00-.107-.09L7.44 2.3zm9.174.04l-.002.001a.628.628 0 00-.107.09c-.156.163-.32.45-.453.814-.29.794-.387 1.776-.23 2.572l.058.097.008.014h.03a5.184 5.184 0 011.466.212c.086-1.124.038-2.043-.128-2.722-.09-.365-.21-.643-.349-.832l-.004-.006a.659.659 0 00-.285-.239h-.004z"],
  lmstudio: ["M2.84 2a1.273 1.273 0 100 2.547h14.107a1.273 1.273 0 100-2.547H2.84zM7.935 5.33a1.273 1.273 0 000 2.548H22.04a1.274 1.274 0 000-2.547H7.935zM3.624 9.935c0-.704.57-1.274 1.274-1.274h14.106a1.274 1.274 0 010 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM1.273 12.188a1.273 1.273 0 100 2.547H15.38a1.274 1.274 0 000-2.547H1.273zM3.624 16.792c0-.704.57-1.274 1.274-1.274h14.106a1.273 1.273 0 110 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM13.029 18.849a1.273 1.273 0 100 2.547h9.698a1.273 1.273 0 100-2.547h-9.698z", "M2.84 2a1.273 1.273 0 100 2.547h10.287a1.274 1.274 0 000-2.547H2.84zM7.935 5.33a1.273 1.273 0 000 2.548H18.22a1.274 1.274 0 000-2.547H7.935zM3.624 9.935c0-.704.57-1.274 1.274-1.274h10.286a1.273 1.273 0 010 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM1.273 12.188a1.273 1.273 0 100 2.547H11.56a1.274 1.274 0 000-2.547H1.273zM3.624 16.792c0-.704.57-1.274 1.274-1.274h10.286a1.273 1.273 0 110 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM13.029 18.849a1.273 1.273 0 100 2.547h5.78a1.273 1.273 0 100-2.547h-5.78z"],
  github: ["M12 0c6.63 0 12 5.276 12 11.79-.001 5.067-3.29 9.567-8.175 11.187-.6.118-.825-.25-.825-.56 0-.398.015-1.665.015-3.242 0-1.105-.375-1.813-.81-2.181 2.67-.295 5.475-1.297 5.475-5.822 0-1.297-.465-2.344-1.23-3.169.12-.295.54-1.503-.12-3.125 0 0-1.005-.324-3.3 1.209a11.32 11.32 0 00-3-.398c-1.02 0-2.04.133-3 .398-2.295-1.518-3.3-1.209-3.3-1.209-.66 1.622-.24 2.83-.12 3.125-.765.825-1.23 1.887-1.23 3.169 0 4.51 2.79 5.527 5.46 5.822-.345.294-.66.81-.765 1.577-.69.31-2.415.81-3.495-.973-.225-.354-.9-1.223-1.845-1.209-1.005.015-.405.56.015.781.51.28 1.095 1.327 1.23 1.666.24.663 1.02 1.93 4.035 1.385 0 .988.015 1.916.015 2.196 0 .31-.225.664-.825.56C3.303 21.374-.003 16.867 0 11.791 0 5.276 5.37 0 12 0z"],
});

// Fallback lookup mirroring pkg/ui-shared/provider_identity.blood when
// called outside a rendered DashboardView ("Display" or "Display|mark").
const FALLBACK_PROVIDERS = {
  codex: "Codex", chatgpt: "ChatGPT|openai", openai: "OpenAI",
  "claude-code": "Claude Code|claude", claude: "Claude", anthropic: "Anthropic",
  "gemini-cli": "Gemini CLI|geminicli", geminicli: "Gemini CLI", gemini: "Gemini",
  antigravity: "Antigravity", agy: "Antigravity|antigravity",
  "grok-build": "Grok Build|grok", "grok-cli": "Grok Build|grok", grok: "Grok",
  xai: "xAI", "xai-oauth": "xAI|xai", deepseek: "DeepSeek",
  "opencode-go": "OpenCode Go|opencode", "opencode-zen": "OpenCode Zen|opencode", opencode: "OpenCode",
  openrouter: "OpenRouter", groq: "Groq", mistral: "Mistral", together: "Together",
  fireworks: "Fireworks", ollama: "Ollama", lmstudio: "LM Studio", "lm-studio": "LM Studio|lmstudio",
  github: "GitHub",
};

export function providerMonogram(rawId) {
  const tokens = String(rawId ?? "").trim().toUpperCase().match(/[A-Z0-9]+/g);
  return !tokens ? "PR" : tokens.length >= 2 ? tokens[0][0] + tokens[1][0] : tokens[0].slice(0, 2);
}

export function resolveProviderPresentation(rawId, viewIdentities, { redacted = false } = {}) {
  const trimmed = String(rawId ?? "").trim();
  const key = trimmed.toLowerCase().replace(/[_ ]/g, "-");
  if (redacted || !trimmed || key === "redacted") {
    return { kind: "redacted", displayName: "Redacted Provider", markId: "", paths: null, monogram: "" };
  }
  const shared = !viewIdentities ? null
    : Array.isArray(viewIdentities)
      ? viewIdentities.find((item) => item && (item.id === rawId || item.id === trimmed))
      : (Object.hasOwn(viewIdentities, rawId) ? viewIdentities[rawId]
        : Object.hasOwn(viewIdentities, trimmed) ? viewIdentities[trimmed] : null);
  if (shared) {
    if (shared.mark_kind === "Redacted") {
      return { kind: "redacted", displayName: shared.display_name || "Redacted Provider", markId: "", paths: null, monogram: "" };
    }
    const paths = shared.mark_kind === "Brand" && Object.hasOwn(PROVIDER_MARK_PATHS, shared.mark_id)
      ? PROVIDER_MARK_PATHS[shared.mark_id] : null;
    if (paths) return { kind: "brand", displayName: shared.display_name || trimmed, markId: shared.mark_id, paths, monogram: "" };
    return { kind: "monogram", displayName: shared.display_name || trimmed, markId: "", paths: null, monogram: shared.monogram || providerMonogram(trimmed) };
  }
  if (Object.hasOwn(FALLBACK_PROVIDERS, key)) {
    const [displayName, markId = key] = FALLBACK_PROVIDERS[key].split("|");
    return { kind: "brand", displayName, markId, paths: PROVIDER_MARK_PATHS[markId], monogram: "" };
  }
  return { kind: "monogram", displayName: trimmed, markId: "", paths: null, monogram: providerMonogram(trimmed) };
}
