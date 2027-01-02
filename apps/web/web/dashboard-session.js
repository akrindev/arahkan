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
