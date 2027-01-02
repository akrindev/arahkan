// Arahkan Dashboard host. Thin zero-dependency ESM shell around the
// zero-import surface.wasm: the WASM module owns the Dashboard reducer and
// view tree (pkg/ui-shared), this host owns networking, token custody, SSE,
// and pixels. State JSON stays opaque here so a WASM trap can be recovered
// by re-instantiating the module from the cached state without dropping SSE.

import {
  CONNECT_TOOLS,
  SessionCustody,
  SseConnection,
  buildConnectCommands,
  classifyAccountToggleResponse,
  computeElapsedWindowPct,
  describeRouteActivity,
  formatResetInfo,
  indexRouteChoices,
  isAllowedGatewayOrigin,
  mergeReadFailures,
  normalizeInferenceAddress,
  parseRowAction,
  preserveRowOrder,
  readPairingLink,
  requestPairingSession,
  resolveAccessEndpoint,
} from "./dashboard-session.js";

export const ABI_VERSION = 1;

const STALE_AFTER_MS = 35_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const TRAP_LIMIT = 3;
const TRAP_WINDOW_MS = 60_000;
const ORIGIN_KEY = "arahkan.gateway_origin";
const THEME_KEY = "arahkan.theme";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let wasm = null; // { instance, exports }
let state = null; // opaque DashboardState JSON from the bridge
let view = null;
// Token custody: memory by default, sessionStorage only on opt-in and
// always bound to the issuing Gateway origin (dashboard-session.js).
const session = new SessionCustody(sessionStorage);
const savedOrigin = sessionStorage.getItem(ORIGIN_KEY) ?? "";
if (isAllowedGatewayOrigin(savedOrigin)) {
  session.origin = savedOrigin;
} else {
  sessionStorage.removeItem(ORIGIN_KEY);
  session.origin = "";
}
const eventsConnection = new SseConnection();
let lastEventId = null;
let lastFrameAt = 0;
let lastStaleRestartAt = 0;
let backoffMs = BACKOFF_MIN_MS;
let trapTimes = [];
let synchronized = false;
let gatewayUnavailable = false;
let readFailures = mergeReadFailures({}, {});
let readFailureStatuses = {};
let overviewReadFailures = [];
const usageRetryPending = { budgets: false, snapshot: false };
let pairingStatus = "idle";
let retryCode = "";
let focusAfterPairing = false;
let privacyPending = false;
let pendingProfile = false;
let profileDraft = "";
let routeChoices;
let updateRouteGraph;
let routeActivityClock;
const pendingAccountToggles = new Map();
const accountErrors = new Map();
const expandedAccounts = new Set();
const ACCESS_COPY_CONTROLS = [
  ["access-copy-root", "inference endpoint", "Copy endpoint"],
  ["access-copy-openai", "OpenAI-compatible base URL", "Copy /v1 URL"],
  ["access-copy-route", "Route name", "Copy Route"],
  ["access-copy-preview", "print-only preview command", "Copy preview"],
  ["access-copy-apply", "connect command", "Copy apply"],
  ["access-copy-restore", "restore command", "Copy restore"],
  ["access-copy-list", "tool list command", "Copy list"],
];
const accessState = {
  manualAddress: "",
  manualRoute: "",
  selectedRoute: "",
  selectedTool: CONNECT_TOOLS[0].slug,
  editAddressOpen: false,
  addressDirty: false,
  addressError: "",
  copyStatusText: "",
  copyStatusTone: "ready",
  lastRedacted: false,
  copyTimers: new Map(),
};

const $ = (id) => document.getElementById(id);

// ---------- WASM bridge ----------

async function instantiate() {
  const response = await fetch(new URL("./surface.wasm", import.meta.url));
  if (!response.ok) throw new Error(`surface.wasm: HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  const module = await WebAssembly.compile(bytes);
  if (WebAssembly.Module.imports(module).length !== 0) {
    throw new Error("surface.wasm must be zero-import");
  }
  const instance = await WebAssembly.instantiate(module, {});
  instance.exports.__wasm_call_ctors?.();
  if (instance.exports.abi_version() !== ABI_VERSION) {
    throw new Error(
      `ABI_VERSION mismatch: host ${ABI_VERSION}, wasm ${instance.exports.abi_version()}`,
    );
  }
  wasm = { instance, exports: instance.exports, trapped: false };
}

function callBridge(fnName, payload) {
  const current = wasm;
  if (!current || current.trapped) {
    throw new Error("surface.wasm instance is retired after a trap");
  }
  const input = encoder.encode(JSON.stringify(payload));
  const { exports } = current;
  let inPtr;
  try {
    inPtr = exports.blood_alloc(input.length, 16) >>> 0;
  } catch (error) {
    current.trapped = true;
    throw error;
  }
  if (!inPtr) throw new Error("blood_alloc failed");
  let outCap = 64 * 1024;
  try {
    new Uint8Array(exports.memory.buffer, inPtr, input.length).set(input);
    for (;;) {
      const allocCap = outCap;
      let outPtr;
      try {
        outPtr = exports.blood_alloc(allocCap, 16) >>> 0;
      } catch (error) {
        current.trapped = true;
        throw error;
      }
      if (!outPtr) throw new Error("blood_alloc failed");
      try {
        let written;
        try {
          written = exports[fnName](inPtr, input.length, outPtr, allocCap) >>> 0;
        } catch (error) {
          current.trapped = true;
          throw error;
        }
        if (written > allocCap) {
          outCap = written;
          continue;
        }
        const text = decoder.decode(
          new Uint8Array(exports.memory.buffer, outPtr, written),
        );
        const reply = JSON.parse(text);
        if (reply.error) throw new Error(`bridge: ${reply.error}`);
        return reply;
      } finally {
        if (!current.trapped) {
          try {
            exports.blood_free(outPtr, allocCap);
          } catch (error) {
            current.trapped = true;
            throw error;
          }
        }
      }
    }
  } finally {
    if (!current.trapped) exports.blood_free(inPtr, input.length);
  }
}

async function recoverFromTrap(error) {
  const now = Date.now();
  trapTimes = trapTimes.filter((t) => now - t < TRAP_WINDOW_MS);
  if (trapTimes.length >= TRAP_LIMIT) {
    showBanner("The Dashboard module stopped repeatedly. Reload the page to recover.");
    return false;
  }
  trapTimes.push(now);
  showBanner("The Dashboard module restarted after a fault. Your session and live stream are intact.");
  await instantiate();
  return true;
}

async function push(event, signal) {
  if (signal?.aborted) return;
  const ticket = session.ticket();
  let reply;
  try {
    reply = callBridge("push_gateway_event", { state, width: window.innerWidth, event });
  } catch (error) {
    if (!(await recoverFromTrap(error))) return;
    if (signal?.aborted || !session.isCurrent(ticket)) return;
    reply = callBridge("push_gateway_event", { state, width: window.innerWidth, event });
  }
  if (!session.isCurrent(ticket)) return;
  state = reply.state;
  view = reply.view;
  render();
  if (reply.command) await executeCommand(reply.command);
  if (!session.isCurrent(ticket)) return;
  await drainCommands();
}

async function drainCommands() {
  if (!state) return;
  const ticket = session.ticket();
  let reply;
  try {
    reply = callBridge("drain_gateway_commands", { state });
  } catch (error) {
    if (!(await recoverFromTrap(error))) return;
    if (!session.isCurrent(ticket)) return;
    reply = callBridge("drain_gateway_commands", { state });
  }
  if (!session.isCurrent(ticket)) return;
  state = reply.state;
  for (const command of reply.commands) {
    if (!session.isCurrent(ticket)) return;
    await executeCommand(command);
  }
}

async function handleSessionExpired(bannerMessage = "") {
  const retained = (view?.last_sync_ms ?? 0) > 0;
  session.lock();
  resetConnection();
  resetPairing("reauth");
  await push({ type: "connection", state: retained ? "disconnected_stale" : "locked" });
  if (bannerMessage) showBanner(bannerMessage);
}

async function executeAccountToggle(command, ticket) {
  let accountId = "";
  let targetEnabled = false;
  try {
    const rawSegment = command.path.slice("/api/v1/accounts/".length);
    accountId = decodeURIComponent(rawSegment);
    targetEnabled = Boolean(JSON.parse(command.body)?.enabled);
  } catch {
    showBanner("Could not prepare the Upstream Account toggle request.");
    return;
  }
  const existingRow = view?.rows?.find((row) => row.kind === "account" && row.account_id === accountId);
  const accountLabel = existingRow?.label || accountId;
  let status = null;
  let body = null;
  try {
    const response = await api(command.path, {
      method: command.method,
      body: command.body || undefined,
      signal: AbortSignal.timeout(10_000),
    });
    if (!session.isCurrent(ticket)) return;
    status = response.status;
    body = await response.json().catch(() => null);
  } catch {
    if (!session.isCurrent(ticket)) return;
    status = null;
    body = null;
  }
  const verdict = classifyAccountToggleResponse(status, body, accountId, targetEnabled);
  if (verdict.outcome === "confirmed") {
    const refreshed = await refreshState();
    if (!session.isCurrent(ticket)) return;
    if (refreshed && !overviewReadFailures.includes("Gateway configuration")) {
      accountErrors.delete(accountId);
      showFeedback(`${accountLabel} ${verdict.message}`);
    } else {
      const message = "The Gateway accepted the change, but current configuration could not be reloaded. Reconnecting to verify Upstream Account status.";
      accountErrors.set(accountId, message);
      showBanner(message);
      reconnectNow();
    }
    return;
  }
  if (verdict.outcome === "reauth") {
    await handleSessionExpired(verdict.message);
    return;
  }
  if (verdict.outcome === "ambiguous" || verdict.outcome === "connection_lost") {
    const refreshed = await refreshState();
    if (!session.isCurrent(ticket)) return;
    if (refreshed && !overviewReadFailures.includes("Gateway configuration")) {
      accountErrors.set(accountId, verdict.message);
      showBanner(verdict.message);
    } else {
      const message = "Connection to the Gateway was lost and current configuration could not be read. Reconnecting to verify Upstream Account status; changes are paused until synchronization returns.";
      accountErrors.set(accountId, message);
      showBanner(message);
      reconnectNow();
    }
    return;
  }
  accountErrors.set(accountId, verdict.message);
  showBanner(verdict.message);
  if (verdict.reread) {
    await refreshState();
  }
}

async function executeCommand(command) {
  if (command.kind === "lock") return lock(false);
  if (command.kind === "sign_out") return lock(true);
  if (!session.token || !synchronized) return;
  const ticket = session.ticket();
  if (command.kind === "toggle_account") {
    return executeAccountToggle(command, ticket);
  }
  if (command.kind === "switch_profile") {
    try {
      const response = await api(command.path, {
        method: command.method, body: command.body, signal: AbortSignal.timeout(10_000),
      });
      if (!session.isCurrent(ticket)) return;
      if (response.status === 401) {
        await handleSessionExpired("This pairing session expired or was revoked. Pair again to switch the Route Profile.");
        return;
      }
      if (!response.ok) {
        showBanner(`Could not switch the Route Profile. The Gateway returned HTTP ${response.status}.`);
        return;
      }
      const profile = await response.json();
      if (!session.isCurrent(ticket)) return;
      const requestedProfile = JSON.parse(command.body).profile;
      if (!isProfilePayload(profile) || profile.active_profile !== requestedProfile) {
        throw new Error("Route Profile confirmation missing");
      }
      if (profileDraft === requestedProfile) profileDraft = "";
      readFailures = mergeReadFailures(readFailures, { profile: false });
      syncOverviewReadFailures();
      await push({ type: "profile", profile_response: profile });
    } catch {
      if (session.isCurrent(ticket)) {
        reconnectNow();
        showBanner("The Dashboard could not confirm the Route Profile with the Gateway. Check the active profile after reconnecting.");
      }
    }
    return;
  }
  const privacy = command.kind === "enable_privacy_mode";
  if (privacy) {
    if (privacyPending) return;
    privacyPending = true;
    render();
  }
  const messages = {
    submit_credential: ["save the credential", "Credential saved."],
    enable_privacy_mode: ["enable Privacy Mode", "Privacy Mode enabled."],
  };
  const [action, success] = messages[command.kind] ?? ["apply the change", "Change saved."];
  try {
    const response = await api(command.path, {
      method: command.method,
      body: command.body || undefined,
      signal: privacy ? AbortSignal.timeout(10_000) : undefined,
    });
    if (!session.isCurrent(ticket)) return;
    if (!response.ok) {
      showBanner(`Could not ${action}. The Gateway returned HTTP ${response.status}.`);
      return;
    }
    if (privacy) {
      const config = await response.json();
      if (!session.isCurrent(ticket)) return;
      if (config?.gateway?.privacy_mode !== true || !Number.isSafeInteger(config.seq)) {
        throw new Error("Privacy Mode confirmation missing");
      }
      await push({ type: "config", config, now_ms: Date.now() });
      if (!session.isCurrent(ticket)) return;
    }
    await refreshState();
    if (session.isCurrent(ticket)) showFeedback(success);
  } catch {
    if (session.isCurrent(ticket)) {
      reconnectNow();
      showBanner("The Dashboard could not confirm the change with the Gateway.");
    }
  } finally {
    if (privacy && session.isCurrent(ticket)) {
      privacyPending = false;
      render();
    }
  }
}

// ---------- Gateway API ----------

function api(path, options = {}) {
  if (!isAllowedGatewayOrigin(session.origin)) {
    throw new Error("Disallowed Gateway origin");
  }
  const headers = { ...(options.headers ?? {}) };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (options.body) headers["Content-Type"] = "application/json";
  return fetch(`${session.origin}${path}`, { ...options, headers });
}

function isBudgetsPayload(parsed) {
  return (
    parsed !== null &&
    typeof parsed === "object" &&
    typeof parsed.seq === "number" &&
    parsed.budgets !== null &&
    typeof parsed.budgets === "object"
  );
}

function isConfigPayload(parsed) {
  return (
    parsed !== null &&
    typeof parsed === "object" &&
    typeof parsed.seq === "number" &&
    parsed.gateway !== null &&
    typeof parsed.gateway === "object"
  );
}

function isProfilePayload(parsed) {
  return Number.isSafeInteger(parsed?.seq) && typeof parsed.active_profile === "string"
    && Array.isArray(parsed.available_profiles)
    && parsed.available_profiles.every((profile) => typeof profile === "string");
}

function syncOverviewReadFailures() {
  overviewReadFailures = [
    readFailures.snapshot && "Quota snapshot",
    readFailures.config && "Gateway configuration",
    readFailures.profile && "Route Profile details",
  ].filter(Boolean);
}

async function refreshState(signal = eventsConnection.controller?.signal, targets = null) {
  if (!session.token || signal?.aborted) return false;
  const ticket = session.ticket();
  const current = () => !signal?.aborted && session.isCurrent(ticket);
  const timeout = AbortSignal.timeout(10_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const want = (key) => !targets || targets.includes(key);
  const readsStartedAt = performance.now();
  const read = (key, path) => (want(key)
    ? api(path, { signal: requestSignal }).then(async (response) => ({
      status: response.status,
      data: response.ok ? await response.json().catch(() => null) : null,
    })).catch(() => ({ status: 0, data: null }))
    : Promise.resolve(undefined));
  const [snapRes, budgetsRes, configRes, profileRes] = await Promise.all([
    read("snapshot", "/api/v1/snapshot"),
    read("budgets", "/api/v1/budgets"),
    read("config", "/api/v1/config"),
    read("profile", "/api/v1/profile"),
  ]);
  if (!current()) return false;
  const responses = [snapRes, budgetsRes, configRes, profileRes].filter(Boolean);
  if (responses.some((res) => res.status === 401)) {
    await handleSessionExpired("This pairing session expired or was revoked. Pair this browser again to resume.");
    return false;
  }
  const snapshot = snapRes?.data ?? null;
  const budgets = budgetsRes?.data ?? null;
  const config = configRes?.data ?? null;
  const profile = profileRes?.data ?? null;
  const updates = {};
  const snapshotOk = want("snapshot") && isSnapshotPayload(snapshot);
  const budgetsOk = want("budgets") && isBudgetsPayload(budgets);
  const configOk = want("config") && isConfigPayload(config);
  const profileOk = want("profile") && isProfilePayload(profile);
  const record = (key, ok, res) => {
    updates[key] = !ok;
    if (ok) delete readFailureStatuses[key];
    else readFailureStatuses[key] = res?.status ?? 0;
  };
  if (want("snapshot")) record("snapshot", snapshotOk, snapRes);
  if (want("budgets")) record("budgets", budgetsOk, budgetsRes);
  if (want("config")) record("config", configOk, configRes);
  if (want("profile")) record("profile", profileOk, profileRes);
  readFailures = mergeReadFailures(readFailures, updates);
  syncOverviewReadFailures();

  const anyPrimary = snapshotOk || budgetsOk || configOk;
  if (!anyPrimary && !profileOk) {
    render();
    return false;
  }
  const now = Date.now();
  // The snapshot precedes the other envelopes that advance the shared sequence.
  if (snapshotOk) {
    if (Number.isSafeInteger(snapshot.generated_at_ms) && snapshot.generated_at_ms > 0
      && (!routeActivityClock || readsStartedAt > routeActivityClock.startedAt)) {
      // Bound expiry conservatively by the start of the HTTP read. SSE replay
      // consumes this clock without advancing it.
      routeActivityClock = { startedAt: readsStartedAt, gatewayMs: snapshot.generated_at_ms };
    }
    await push({ type: "snapshot", snapshot, now_ms: now }, signal);
  }
  if (!current()) return false;
  if (budgetsOk) await push({ type: "budgets", budgets_response: budgets, now_ms: now }, signal);
  if (!current()) return false;
  if (configOk) await push({ type: "config", config, now_ms: now }, signal);
  if (!current()) return false;
  if (profileOk) await push({ type: "profile", profile_response: profile }, signal);
  if (!current()) return false;
  if (anyPrimary) render();
  return anyPrimary;
}

async function retryUsageRead(scope) {
  if (!session.token || usageRetryPending[scope]) return;
  const ticket = session.ticket();
  const targets = scope === "budgets" ? ["budgets", "config"] : ["snapshot"];
  usageRetryPending[scope] = true;
  showFeedback("");
  renderUsageSection();
  try {
    const ok = await refreshState(undefined, targets);
    if (!session.isCurrent(ticket)) return;
    const cleared = scope === "budgets"
      ? (!readFailures.budgets && !readFailures.config)
      : !readFailures.snapshot;
    if (ok && cleared) {
      if (scope === "snapshot" && eventsConnection.active && !synchronized) {
        synchronized = true;
        await push({ type: "connection", state: "connected", now_ms: Date.now() });
        if (!session.isCurrent(ticket)) return;
      }
      showFeedback(scope === "budgets" ? "Budget configuration reloaded." : "Quota snapshot reloaded.");
    } else if (!synchronized && !eventsConnection.active) {
      reconnectNow();
    } else {
      const forbidden = scope === "budgets"
        ? (readFailureStatuses.budgets === 403 || readFailureStatuses.config === 403)
        : readFailureStatuses.snapshot === 403;
      const reason = forbidden
        ? "This session does not have permission to read the requested Gateway data (HTTP 403)."
        : scope === "budgets"
          ? "Budget configuration could not be reloaded. Available Usage data remains visible."
          : "Quota snapshot could not be reloaded. Configured budgets remain visible.";
      showBanner(reason);
    }
  } finally {
    if (session.isCurrent(ticket)) {
      usageRetryPending[scope] = false;
      renderUsageSection();
    }
  }
}

// ---------- SSE over fetch() ----------

function scheduleReconnect() {
  if (!session.token) return;
  const jitter = Math.random() * 0.5 + 0.75; // 0.75x..1.25x
  const delay = Math.min(backoffMs * jitter, BACKOFF_MAX_MS);
  backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
  eventsConnection.schedule(runEvents, delay);
}

function reconnectNow() {
  if (!session.token) return;
  backoffMs = BACKOFF_MIN_MS;
  lastStaleRestartAt = 0;
  // Restart replaces the live stream; aborting without clearing the
  // slot first would leave the guard in start() refusing every
  // replacement and kill SSE until reload.
  eventsConnection.restart(runEvents);
}

function connectEvents() {
  if (!session.token) return;
  lastStaleRestartAt = 0;
  eventsConnection.start(runEvents);
}


async function runEvents(signal) {
  if (!session.token) return;
  const ticket = session.ticket();
  if (!isAllowedGatewayOrigin(ticket.origin)) {
    showBanner("Gateway origin must use HTTPS or a loopback HTTP address (127.0.0.1, localhost, or [::1]).");
    return;
  }
  synchronized = false;
  const connection = view?.last_sync_ms ? "reconnecting" : "connecting";
  await push({ type: "connection", state: connection, now_ms: Date.now() }, signal);
  if (signal.aborted || !session.isCurrent(ticket)) return;
  let reader;
  try {
    const headers = { Authorization: `Bearer ${ticket.token}` };
    if (lastEventId) headers["Last-Event-ID"] = lastEventId;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), 10_000);
    const response = await fetch(`${ticket.origin}/api/v1/events`, {
      headers, signal: AbortSignal.any([signal, deadline.signal]),
    }).finally(() => clearTimeout(timer));
    if (signal.aborted || !session.isCurrent(ticket)) return;
    if (response.status === 401) {
      await handleSessionExpired();
      return;
    }
    if (!response.ok || !response.body) throw new Error("Event stream unavailable");
    reader = response.body.getReader();
    if (!(await refreshState(signal))) {
      throw new Error("Snapshot unavailable");
    }
    if (signal.aborted || !session.isCurrent(ticket)) return;
    backoffMs = BACKOFF_MIN_MS;
    lastFrameAt = Date.now();
    lastStaleRestartAt = 0;
    gatewayUnavailable = false;
    if (!readFailures.snapshot) {
      synchronized = true;
      await push({ type: "connection", state: "connected", now_ms: Date.now() }, signal);
    } else {
      synchronized = false;
      await push({ type: "connection", state: "disconnected_stale", now_ms: Date.now() }, signal);
    }
    if (focusAfterPairing && !signal.aborted && session.isCurrent(ticket)) {
      focusAfterPairing = false;
      if (document.activeElement === document.body) $("section-title").focus({ preventScroll: true });
    }
    const streamDecoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted || !session.isCurrent(ticket)) return;
      if (done) break;
      lastFrameAt = Date.now();
      lastStaleRestartAt = 0;
      buffer += streamDecoder.decode(value, { stream: true });
      let split;
      while (!signal.aborted && (split = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        await handleFrame(frame, ticket, signal);
      }
    }
    throw new Error("event stream closed");
  } catch {
    if (signal.aborted || !session.isCurrent(ticket)) return;
    synchronized = false;
    gatewayUnavailable = true;
    await push({ type: "connection", state: "disconnected_stale" }, signal);
    if (!signal.aborted && session.isCurrent(ticket)) scheduleReconnect();
  } finally {
    reader?.cancel().catch(() => {});
  }
}

function isSnapshotPayload(parsed) {
  return (
    parsed !== null &&
    typeof parsed === "object" &&
    typeof parsed.seq === "number" &&
    Array.isArray(parsed.accounts)
  );
}

async function handleFrame(frame, ticket, signal) {
  if (signal.aborted || !session.isCurrent(ticket)) return;
  let id = null;
  let event = "message";
  const data = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) return; // heartbeat comment
    if (line.startsWith("id:")) id = line.slice(3).trim();
    else if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trim());
  }
  if (id) lastEventId = id;
  const seq = id ? Number(id.split("-").pop()) : 0;
  const now = Date.now();
  if ((event === "snapshot" || event === "quota.delta" || event === "quota.exhausted") && data.length) {
    try {
      const parsed = JSON.parse(data.join("\n"));
      if (isSnapshotPayload(parsed)) {
        readFailures = mergeReadFailures(readFailures, { snapshot: false });
        delete readFailureStatuses.snapshot;
        syncOverviewReadFailures();
        await push({ type: "snapshot", snapshot: parsed, now_ms: now }, signal);
        if (session.isCurrent(ticket) && !synchronized) {
          synchronized = true;
          await push({ type: "connection", state: "connected", now_ms: now }, signal);
        }
        return;
      }
    } catch { /* fall through to the generic event */ }
  }
  if (event === "config.changed" || event === "profile.changed") {
    let appliedSnapshot = false;
    if (data.length) {
      try {
        const parsed = JSON.parse(data.join("\n"));
        if (isSnapshotPayload(parsed)) {
          await push({ type: "snapshot", snapshot: parsed, now_ms: now }, signal);
          appliedSnapshot = true;
        }
      } catch { /* fall through to refreshState */ }
    }
    if (!appliedSnapshot && seq > 0 && session.isCurrent(ticket)) {
      await push({ type: "gateway_event", seq, kind: event, now_ms: now }, signal);
    }
    if (session.isCurrent(ticket)) await refreshState(signal);
    return;
  }
  if (seq > 0) await push({ type: "gateway_event", seq, kind: event, now_ms: now }, signal);
  if (["account.changed", "account.needs_reauth", "account.reauthenticated"].includes(event) && session.isCurrent(ticket)) {
    await refreshState(signal);
  }
}

// ---------- Pairing, lock, sign out ----------

async function exchangePairingCode(code, focus = false) {
  if (pairingStatus === "exchanging" || session.token) return;
  if (!code) {
    pairingStatus = "rejected";
    render();
    return;
  }
  const ticket = session.ticket();
  const remember = $("remember").checked;
  pairingStatus = "exchanging";
  retryCode = "";
  render();
  const reply = await requestPairingSession(ticket.origin, code);
  if (!session.isCurrent(ticket)) return;
  pairingStatus = reply.status;
  if (reply.status !== "accepted") {
    if (reply.status === "unreachable") retryCode = code;
    render();
    if (focus && document.activeElement === document.body) $("pair-code").focus();
    return;
  }
  session.adopt(reply.token, ticket.origin, remember);
  focusAfterPairing = focus && ($("pair-form").contains(document.activeElement) ||
    document.activeElement === document.body);
  const adoptedTicket = session.ticket();
  await push({ type: "start_session" });
  if (session.isCurrent(adoptedTicket)) connectEvents();
}

function resetConnection() {
  synchronized = false;
  gatewayUnavailable = false;
  readFailures = mergeReadFailures({}, {});
  readFailureStatuses = {};
  overviewReadFailures = [];
  usageRetryPending.budgets = false;
  usageRetryPending.snapshot = false;
  lastEventId = null;
  lastFrameAt = 0;
  routeActivityClock = undefined;
  lastStaleRestartAt = 0;
  backoffMs = BACKOFF_MIN_MS;
  eventsConnection.stop();
}

function resetPairing(status) {
  pairingStatus = status;
  retryCode = "";
  focusAfterPairing = false;
  privacyPending = false;
  pendingProfile = false;
  profileDraft = "";
  routeChoices = undefined;
  pendingAccountToggles.clear();
  accountErrors.clear();
  expandedAccounts.clear();
  resetAccessState();
  clearAccessDom();
  $("pair-code").value = "";
  $("remember").checked = false;
}

async function lock(signOut) {
  const revokeToken = signOut ? session.token : null;
  const revokeOrigin = session.origin;
  let logout = null;
  if (revokeToken && isAllowedGatewayOrigin(revokeOrigin)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    logout = fetch(`${revokeOrigin}/api/v1/auth/logout`, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${revokeToken}` },
      signal: controller.signal,
    })
      .catch(() => null)
      .finally(() => clearTimeout(timer));
  }
  // Always clears the remembered token, even when none is held in
  // memory, and invalidates every in-flight request from this session.
  session.lock();
  resetConnection();
  resetPairing("locked");
  const lockedTicket = session.ticket();
  if (view?.connection !== "locked") {
    await push({ type: "lock" });
  } else {
    render();
  }
  if (!session.isCurrent(lockedTicket)) return;
  $("pair-code").focus();
  if (logout) {
    showFeedback("Signed out in this tab. Waiting for the Gateway to confirm revocation.");
    const response = await logout;
    if (session.isCurrent(lockedTicket)) {
      if (response?.status === 204) {
        showFeedback("Signed out. Session revoked on the Gateway.");
      } else {
        showFeedback("");
        showBanner("Signed out in this tab. Session revocation on the Gateway remains unconfirmed.");
      }
    }
  }
}

// ---------- Rendering ----------

// Inline SVG icons (currentColor, no emoji, no CDN).
const ICONS = {
  overview: "M4 5h16v14H4z M4 10h16 M10 10v9",
  providers: "M4 5h16v5H4z M4 14h16v5H4z M8 7.5h1 M8 16.5h1",
  routes: "M5 5h4v4H5z M15 5h4v4h-4z M10 16h4v4h-4z M7 9v3h10V9 M12 12v4",
  usage: "M4 18h16 M6 15v-4 M12 15V5 M18 15V8",
  access: "M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M11 12l8-8 2 2 M16 7l2 2",
  settings: "M4 8h6m4 0h6M4 16h10m4 0h2M10 5v6M14 13v6",
  copy: "M9 9h10v10H9z M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
  terminal: "M4 5h16v14H4z M8 10l3 2.5L8 15 M13 15h3",
  connected: "M5 12l4 4L19 6",
  waiting: "M12 7v5l3 2 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  offline: "M12 7v6 M12 17h.01 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  lock: "M6 10h12v10H6z M8 10V7a4 4 0 0 1 8 0v3",
  sign_out: "M11 4H5v16h6 M10 12h10 M16 8l4 4-4 4",
  retry: "M19 9a7.5 7.5 0 1 0 .5 5 M19 4v5h-5",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  moon: "M19.8 14.2A8 8 0 0 1 9.8 4.2 8 8 0 1 0 19.8 14.2Z",
  toggle_account: "M4 9h16v6H4z M8 12h.01",
  switch_profile: "M4 8h15m-4-4 4 4-4 4 M20 16H5m4-4-4 4 4 4",
  client: "M4 5h16v11H4z M9 20h6 M12 16v4",
  save: "M5 4h12l2 2v14H5z M8 4v5h8V4 M8 20v-6h8v6",
  arrow: "M6 12h12m-5-5 5 5-5 5",
  chevron_down: "M6 9l6 6 6-6",
  chevron_up: "M6 15l6-6 6 6",
  budget: "M4 6h16v12H4z M4 10h16 M7 15h3",
  quota: "M4 17a8 8 0 1 1 16 0H4z M12 14l4-4",
};
// Provider marks from Lobe Icons static SVG 1.107.0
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
const PROVIDER_MARKS = {
  openai: ["OpenAI", "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"],
  anthropic: ["Anthropic", "M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm4.132 9.959L8.453 7.687 6.205 13.48H10.7z"],
  gemini: ["Gemini", "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z"],
  openrouter: ["OpenRouter", "M18.654 3.87a5.087 5.087 0 110 10.174L23.7 19.09c.64.641.187 1.737-.72 1.737H8.48a8.479 8.479 0 010-16.958h10.175zM8.479 7.26a5.087 5.087 0 100 10.176 5.087 5.087 0 000-10.175z"],
  groq: ["Groq", "M12.036 2c-3.853-.035-7 3-7.036 6.781-.035 3.782 3.055 6.872 6.908 6.907h2.42v-2.566h-2.292c-2.407.028-4.38-1.866-4.408-4.23-.029-2.362 1.901-4.298 4.308-4.326h.1c2.407 0 4.358 1.915 4.365 4.278v6.305c0 2.342-1.944 4.25-4.323 4.279a4.375 4.375 0 01-3.033-1.252l-1.851 1.818A7 7 0 0012.029 22h.092c3.803-.056 6.858-3.083 6.879-6.816v-6.5C18.907 4.963 15.817 2 12.036 2z"],
  deepseek: ["DeepSeek", "M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z"],
  mistral: ["Mistral", "M3.428 3.4h3.429v3.428h3.429v3.429h-.002 3.431V6.828h3.427V3.4h3.43v13.714H24v3.429H13.714v-3.428h-3.428v-3.429h-3.43v3.428h3.43v3.429H0v-3.429h3.428V3.4zm10.286 13.715h3.428v-3.429h-3.427v3.429z"],
  xai: ["xAI", "M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z"],
  together: ["Together", "M23.197 4.503A6 6 0 0015 2.307a5.973 5.973 0 00-2.995 4.933l5.996.008v.515h-5.996c.039.937.298 1.87.8 2.74a6 6 0 1010.39-6z", "M.805 4.5A6 6 0 003 12.697a5.972 5.972 0 005.77.127L5.779 7.627l.446-.257 2.997 5.192A6 6 0 10.804 4.5z", "M12 23.894a6 6 0 005.999-6c0-2.13-1.1-3.996-2.775-5.06l-3.005 5.189-.444-.258 2.997-5.192A6 6 0 1012 23.894z"],
  fireworks: ["Fireworks", "M14.8 5l-2.801 6.795L9.195 5H7.397l3.072 7.428a1.64 1.64 0 003.038.002L16.598 5H14.8zm1.196 10.352l5.124-5.244-.699-1.669-5.596 5.739a1.664 1.664 0 00-.343 1.807 1.642 1.642 0 001.516 1.012L16 17l8-.02-.699-1.669-7.303.041h-.002zM2.88 10.104l.699-1.669 5.596 5.739c.468.479.603 1.189.343 1.807a1.643 1.643 0 01-1.516 1.012l-8-.018-.002.002.699-1.669 7.303.042-5.122-5.246z"],
  ollama: ["Ollama", "M7.905 1.09c.216.085.411.225.588.41.295.306.544.744.734 1.263.191.522.315 1.1.362 1.68a5.054 5.054 0 012.049-.636l.051-.004c.87-.07 1.73.087 2.48.474.101.053.2.11.297.17.05-.569.172-1.134.36-1.644.19-.52.439-.957.733-1.264a1.67 1.67 0 01.589-.41c.257-.1.53-.118.796-.042.401.114.745.368 1.016.737.248.337.434.769.561 1.287.23.934.27 2.163.115 3.645l.053.04.026.019c.757.576 1.284 1.397 1.563 2.35.435 1.487.216 3.155-.534 4.088l-.018.021.002.003c.417.762.67 1.567.724 2.4l.002.03c.064 1.065-.2 2.137-.814 3.19l-.007.01.01.024c.472 1.157.62 2.322.438 3.486l-.006.039a.651.651 0 01-.747.536.648.648 0 01-.54-.742c.167-1.033.01-2.069-.48-3.123a.643.643 0 01.04-.617l.004-.006c.604-.924.854-1.83.8-2.72-.046-.779-.325-1.544-.8-2.273a.644.644 0 01.18-.886l.009-.006c.243-.159.467-.565.58-1.12a4.229 4.229 0 00-.095-1.974c-.205-.7-.58-1.284-1.105-1.683-.595-.454-1.383-.673-2.38-.61a.653.653 0 01-.632-.371c-.314-.665-.772-1.141-1.343-1.436a3.288 3.288 0 00-1.772-.332c-1.245.099-2.343.801-2.67 1.686a.652.652 0 01-.61.425c-1.067.002-1.893.252-2.497.703-.522.39-.878.935-1.066 1.588a4.07 4.07 0 00-.068 1.886c.112.558.331 1.02.582 1.269l.008.007c.212.207.257.53.109.785-.36.622-.629 1.549-.673 2.44-.05 1.018.186 1.902.719 2.536l.016.019a.643.643 0 01.095.69c-.576 1.236-.753 2.252-.562 3.052a.652.652 0 01-1.269.298c-.243-1.018-.078-2.184.473-3.498l.014-.035-.008-.012a4.339 4.339 0 01-.598-1.309l-.005-.019a5.764 5.764 0 01-.177-1.785c.044-.91.278-1.842.622-2.59l.012-.026-.002-.002c-.293-.418-.51-.953-.63-1.545l-.005-.024a5.352 5.352 0 01.093-2.49c.262-.915.777-1.701 1.536-2.269.06-.045.123-.09.186-.132-.159-1.493-.119-2.73.112-3.67.127-.518.314-.95.562-1.287.27-.368.614-.622 1.015-.737.266-.076.54-.059.797.042zm4.116 9.09c.936 0 1.8.313 2.446.855.63.527 1.005 1.235 1.005 1.94 0 .888-.406 1.58-1.133 2.022-.62.375-1.451.557-2.403.557-1.009 0-1.871-.259-2.493-.734-.617-.47-.963-1.13-.963-1.845 0-.707.398-1.417 1.056-1.946.668-.537 1.55-.849 2.485-.849zm0 .896a3.07 3.07 0 00-1.916.65c-.461.37-.722.835-.722 1.25 0 .428.21.829.61 1.134.455.347 1.124.548 1.943.548.799 0 1.473-.147 1.932-.426.463-.28.7-.686.7-1.257 0-.423-.246-.89-.683-1.256-.484-.405-1.14-.643-1.864-.643zm.662 1.21l.004.004c.12.151.095.37-.056.49l-.292.23v.446a.375.375 0 01-.376.373.375.375 0 01-.376-.373v-.46l-.271-.218a.347.347 0 01-.052-.49.353.353 0 01.494-.051l.215.172.22-.174a.353.353 0 01.49.051zm-5.04-1.919c.478 0 .867.39.867.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zm8.706 0c.48 0 .868.39.868.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zM7.44 2.3l-.003.002a.659.659 0 00-.285.238l-.005.006c-.138.189-.258.467-.348.832-.17.692-.216 1.631-.124 2.782.43-.128.899-.208 1.404-.237l.01-.001.019-.034c.046-.082.095-.161.148-.239.123-.771.022-1.692-.253-2.444-.134-.364-.297-.65-.453-.813a.628.628 0 00-.107-.09L7.44 2.3zm9.174.04l-.002.001a.628.628 0 00-.107.09c-.156.163-.32.45-.453.814-.29.794-.387 1.776-.23 2.572l.058.097.008.014h.03a5.184 5.184 0 011.466.212c.086-1.124.038-2.043-.128-2.722-.09-.365-.21-.643-.349-.832l-.004-.006a.659.659 0 00-.285-.239h-.004z"],
  lmstudio: ["LM Studio", "M2.84 2a1.273 1.273 0 100 2.547h14.107a1.273 1.273 0 100-2.547H2.84zM7.935 5.33a1.273 1.273 0 000 2.548H22.04a1.274 1.274 0 000-2.547H7.935zM3.624 9.935c0-.704.57-1.274 1.274-1.274h14.106a1.274 1.274 0 010 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM1.273 12.188a1.273 1.273 0 100 2.547H15.38a1.274 1.274 0 000-2.547H1.273zM3.624 16.792c0-.704.57-1.274 1.274-1.274h14.106a1.273 1.273 0 110 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM13.029 18.849a1.273 1.273 0 100 2.547h9.698a1.273 1.273 0 100-2.547h-9.698z", "M2.84 2a1.273 1.273 0 100 2.547h10.287a1.274 1.274 0 000-2.547H2.84zM7.935 5.33a1.273 1.273 0 000 2.548H18.22a1.274 1.274 0 000-2.547H7.935zM3.624 9.935c0-.704.57-1.274 1.274-1.274h10.286a1.273 1.273 0 010 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM1.273 12.188a1.273 1.273 0 100 2.547H11.56a1.274 1.274 0 000-2.547H1.273zM3.624 16.792c0-.704.57-1.274 1.274-1.274h10.286a1.273 1.273 0 110 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM13.029 18.849a1.273 1.273 0 100 2.547h5.78a1.273 1.273 0 100-2.547h-5.78z"],
  github: ["GitHub", "M12 0c6.63 0 12 5.276 12 11.79-.001 5.067-3.29 9.567-8.175 11.187-.6.118-.825-.25-.825-.56 0-.398.015-1.665.015-3.242 0-1.105-.375-1.813-.81-2.181 2.67-.295 5.475-1.297 5.475-5.822 0-1.297-.465-2.344-1.23-3.169.12-.295.54-1.503-.12-3.125 0 0-1.005-.324-3.3 1.209a11.32 11.32 0 00-3-.398c-1.02 0-2.04.133-3 .398-2.295-1.518-3.3-1.209-3.3-1.209-.66 1.622-.24 2.83-.12 3.125-.765.825-1.23 1.887-1.23 3.169 0 4.51 2.79 5.527 5.46 5.822-.345.294-.66.81-.765 1.577-.69.31-2.415.81-3.495-.973-.225-.354-.9-1.223-1.845-1.209-1.005.015-.405.56.015.781.51.28 1.095 1.327 1.23 1.666.24.663 1.02 1.93 4.035 1.385 0 .988.015 1.916.015 2.196 0 .31-.225.664-.825.56C3.303 21.374-.003 16.867 0 11.791 0 5.276 5.37 0 12 0z"],
};

function providerIdentity(id) {
  return Object.hasOwn(PROVIDER_MARKS, id) ? PROVIDER_MARKS[id] : null;
}

function providerMark(id) {
  const mark = providerIdentity(id);
  if (!mark) return icon("providers");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("fill-rule", "evenodd");
  svg.classList.add("provider-logo");
  for (const shape of mark.slice(1)) {
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", shape);
    svg.append(path);
  }
  return svg;
}

const SECTION_LABELS = {
  overview: "Overview", providers: "Providers", routes: "Routes", usage: "Usage", access: "Access", settings: "Settings",
};
const SECTION_DESCRIPTIONS = {
  overview: "",
  providers: "Manage Upstream Accounts and inspect Provider configuration.",
  routes: "Switch the active Route Profile or inspect configured Routes.",
  usage: "Quota Windows by period and unit alongside monthly budget thresholds and warnings.",
  access: "Copy the inference endpoint and a usable Route name, then configure a client from your terminal.",
  settings: "",
};
const GROUPS = {
  providers: [["Providers", ["provider"]], ["Upstream Accounts", ["account", "credential_form", "note"]]],
  usage: [["Budget", ["stat", "alert", "note"]], ["Quota Windows", ["meter", "empty"]]],
  settings: [["Privacy", ["privacy"]], ["Advanced Gateway settings", ["stat", "note"]]],
};
const PAIRING_STATUS = {
  idle: ["Pairing required", "lock"],
  locked: ["Locked", "lock", "Pair again to open a new session in this tab."],
  reauth: ["Pair again", "lock", "The Gateway ended this session. Pair again to resume synchronization."],
  exchanging: ["Pairing browser", "waiting"],
  rejected: ["Code rejected", "offline", "The code was rejected or expired. Run arahkan pair for a new code."],
  unreachable: ["Gateway unreachable", "offline", "Check the Gateway connection and retry pairing."],
  unavailable: ["Pairing unavailable", "offline", "The Gateway could not create a session. Try pairing again."],
};
const CONNECTION_STATUS = {
  ...PAIRING_STATUS,
  live: ["Live", "connected"],
  stale: ["Snapshot stale", "offline"],
  loading: ["Loading snapshot", "waiting"],
  reconnecting: ["Reconnecting", "waiting"],
};

function icon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[id]);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.65");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let lastSection;
let lastStatus;
let errorMessage = "";

function applyTheme() {
  const theme = document.documentElement.dataset.theme ?? "system";
  const dark = theme === "system" ? systemTheme.matches : theme === "dark";
  $("theme-toggle").setAttribute("aria-pressed", String(dark));
  $("theme-toggle").replaceChildren(icon(dark ? "moon" : "sun"), el("span", null, "Dark mode"));
  for (const input of $("appearance").querySelectorAll("input[name=theme]")) {
    input.checked = input.value === theme;
  }
}

function selectTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* Use the theme for this page. */ }
  applyTheme();
}

function initTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") document.documentElement.dataset.theme = saved;
  } catch { /* Theme controls still work when storage is unavailable. */ }
  applyTheme();
  systemTheme.addEventListener("change", applyTheme);
  $("theme-toggle").addEventListener("click", () => {
    selectTheme($("theme-toggle").getAttribute("aria-pressed") === "true" ? "light" : "dark");
  });
  $("appearance").addEventListener("change", (event) => selectTheme(event.target.value));
}

function setNotice(id, text) {
  const node = $(id);
  if (node.textContent !== text) node.textContent = text;
  node.hidden = !text;
}

function showBanner(text) {
  errorMessage = text;
  setNotice("banner", text);
}

function showFeedback(text) {
  showBanner("");
  setNotice("feedback", text);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function actionButton(label, glyph, action) {
  const button = el("button");
  button.type = "button";
  button.append(icon(glyph), el("span", null, label));
  if (action) button.addEventListener("click", action);
  return button;
}

function animateValue(node) {
  if (reducedMotion.matches) return;
  node.classList.remove("changed");
  node.getBoundingClientRect();
  node.classList.add("changed");
}

// Keep focused inputs and buttons mounted as updates arrive.
function reconcile(parent, items, keyFor, updateItem) {
  const existing = new Map(Array.from(parent.children, (node) => [node.dataset.key, node]));
  const keys = items.map(keyFor);
  const wanted = new Set(keys);
  for (const [key, node] of existing) {
    if (!wanted.has(key)) {
      node.remove();
      existing.delete(key);
    }
  }
  let next = parent.firstElementChild;
  items.forEach((item, index) => {
    const key = keys[index];
    const node = updateItem(existing.get(key), item, index);
    node.dataset.key = key;
    if (node !== next) parent.insertBefore(node, next);
    next = node.nextElementSibling;
  });
}

function credentialForm(row) {
  const form = el("form", "credential");
  const input = document.createElement("input");
  input.type = "password";
  input.autocomplete = "new-password";
  input.required = true;
  const label = el("label", null, "New credential for " + row.value);
  const detail = el("p", "entry-detail", row.detail);
  const button = actionButton("Save", "save");
  button.type = "submit";
  form.append(label, detail, input, button);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!synchronized || view.read_only || input.disabled) return;
    const secret = input.value;
    input.value = "";
    if (!secret) return;
    showFeedback("");
    await push({ type: "submit_credential", id: row.value, secret });
  });
  return form;
}

function renderEntry(node, row, index) {
  const kind = row.kind;
  if (!node) {
    node = el("li", "entry");
    node.dataset.kind = kind;
    if (kind === "privacy") node.tabIndex = -1;
    if (kind === "credential_form") {
      node.append(credentialForm(row));
    } else {
      const description = el("div");
      const name = el("div", "entry-name");
      if (kind === "provider") name.append(providerMark(row.label));
      name.append(el("span", null, row.label));
      description.append(name, el("div", "entry-detail"));
      const end = el("div", "entry-end");
      end.append(el("span", "datum"));
      node.append(description, end);
      if (kind === "meter") {
        const meter = document.createElement("meter");
        meter.max = 100;
        meter.setAttribute("aria-label", "Quota used for " + row.label);
        node.append(meter);
      }
    }
  }
  if (kind === "credential_form") {
    const input = node.querySelector("input");
    input.id = "credential-" + index;
    node.querySelector("label").htmlFor = input.id;
    if (!row.enabled) input.value = "";
    input.disabled = node.querySelector("button").disabled = !row.enabled || !synchronized;
    return node;
  }
  const value = node.querySelector(".datum");
  if (value.textContent !== row.value) {
    if (node.isConnected) animateValue(node);
    value.textContent = row.value;
  }
  value.hidden = !row.value;
  if (kind === "privacy") node.toggleAttribute("data-active", row.value === "On");
  const detail = node.querySelector(".entry-detail");
  if (detail.textContent !== row.detail) detail.textContent = row.detail;
  detail.hidden = !row.detail;
  const meter = node.querySelector("meter");
  if (meter) meter.value = 100 - row.percent;
  const end = node.querySelector(".entry-end");
  let button = end.querySelector("button");
  if (!row.action) {
    if (button && document.activeElement === button) node.focus({ preventScroll: true });
    button?.remove();
    button = null;
  } else {
    const glyph = row.action === "enable_privacy_mode" ? "lock" : row.action.split(":")[0];
    if (!button || button.dataset.glyph !== glyph) {
      button?.remove();
      button = actionButton("", glyph, (event) =>
        runAction(event.currentTarget.dataset.action));
      button.dataset.glyph = glyph;
      end.append(button);
    }
    const label = kind === "profile" ? "Switch"
      : row.action === "enable_privacy_mode" ? (privacyPending ? "Enabling…" : "Enable")
      : row.action.endsWith(":true") ? "Enable" : "Disable";
    if (button.lastChild.textContent !== label) button.lastChild.textContent = label;
    button.setAttribute("aria-label", label + " " + row.label);
    button.dataset.action = row.action;
    button.disabled = !row.enabled || !synchronized;
    if (kind === "privacy") button.setAttribute("aria-disabled", String(button.disabled || privacyPending));
    button.hidden = kind === "profile" && row.value === "Active";
  }
  end.hidden = !row.value && (!button || button.hidden);
  return node;
}

function emptyState(title, description, glyph) {
  const node = el("div", "empty");
  node.append(icon(glyph), el("p", "entry-name", title), el("p", "muted", description));
  return node;
}

function renderGroup(node, group) {
  if (!node) {
    node = el("section", "group");
    node.append(el("h2", "group-title", group.title), el("ul", "entry-list"));
  }
  const list = node.querySelector("ul");
  const entries = group.rows.filter((row) => row.kind !== "empty");
  const occurrences = new Map();
  reconcile(list, entries, (row) => {
    const base = JSON.stringify([row.kind, row.label, row.kind === "credential_form" ? row.value : ""]);
    const occurrence = (occurrences.get(base) ?? 0) + 1;
    occurrences.set(base, occurrence);
    return base + ":" + occurrence;
  }, renderEntry);
  list.hidden = !entries.length;
  const empty = group.rows.find((row) => row.kind === "empty");
  const message = node.querySelector(".empty");
  if (empty && !message) node.append(emptyState(empty.label, empty.value, group.glyph));
  else if (empty) {
    message.children[1].textContent = empty.label;
    message.children[2].textContent = empty.value;
  } else {
    message?.remove();
  }
  return node;
}

function renderContent() {
  const rows = $("rows");
  const waiting = view.section !== "settings" && !view.last_sync_ms;
  const loading = waiting && !gatewayUnavailable;
  rows.setAttribute("aria-busy", String(loading));
  if (waiting) {
    const mode = loading ? "loading" : "unreachable";
    if (rows.firstElementChild?.dataset.mode === mode) return;
    const status = loading
      ? el("div", "loading")
      : emptyState("Gateway unreachable", "Reconnect to load the Gateway snapshot.", "offline");
    if (loading) {
      const skeleton = el("div", "skeleton");
      skeleton.setAttribute("aria-hidden", "true");
      skeleton.append(el("span"), el("span"));
      status.append(el("p", null, "Loading " + (SECTION_LABELS[view.section] ?? "Gateway snapshot")), skeleton);
    }
    status.dataset.mode = mode;
    rows.replaceChildren(status);
    return;
  }
  rows.querySelector(":scope > :not(.group)")?.remove();
  const empty = view.rows.length === 1 && view.rows[0].kind === "empty";
  const groups = GROUPS[view.section].map(([title, kinds]) => ({
    title, glyph: view.section, rows: view.rows.filter((row) => kinds.includes(row.kind)),
  })).filter((group) => group.rows.length);
  if (!groups.length && empty) {
    groups.push({ title: view.title, glyph: view.section, rows: view.rows });
  }
  reconcile(rows, groups, (group) => group.title, renderGroup);
}

function updateText(node, text, animate = false) {
  if (node.textContent === text) return;
  node.textContent = text;
  if (animate && node.isConnected) animateValue(node);
}

const ATTENTION_ICONS = { reauth: "lock", budget: "budget", bottleneck: "quota", setup: "providers" };

function updateMark(node, provider, glyph) {
  const id = provider || glyph;
  if (node.dataset.mark === id) return;
  node.dataset.mark = id;
  node.replaceChildren(provider ? providerMark(provider) : icon(glyph));
}

function renderAttention(node, row) {
  if (!node) {
    node = el("li", "attention-row");
    const heading = el("div", "attention-heading");
    heading.append(el("strong"), el("span", "first-action", "First action"));
    const body = el("div", "attention-body");
    body.append(heading, el("p", "muted"));
    const link = el("a", "overview-link");
    link.append(el("span"), icon("arrow"));
    node.append(el("span", "row-mark"), body, link);
  }
  node.dataset.kind = row.kind;
  node.dataset.priority = String(row.first);
  const setupIcon = row.kind === "setup" && Object.hasOwn(ICONS, row.destination)
    ? row.destination
    : ATTENTION_ICONS[row.kind];
  updateMark(node.firstChild, row.provider_id, setupIcon);
  updateText(node.querySelector("strong"), row.label);
  updateText(node.querySelector("p"), [row.provider_id && (providerIdentity(row.provider_id)?.[0] ?? row.provider_id),
    row.detail, row.value, row.status].filter(Boolean).join(" · "), true);
  const link = node.lastChild;
  const action = "Open " + SECTION_LABELS[row.destination];
  link.href = "#" + row.destination;
  const context = row.detail || row.value;
  link.setAttribute("aria-label", action + " for " + row.label.toLowerCase() + (context ? ", " + context : ""));
  updateText(link.firstChild, action);
  node.querySelector(".first-action").hidden = !row.first || row.kind === "setup";
  return node;
}

function renderQuota(node, row) {
  if (!node) {
    node = el("li", "quota-line");
    const identity = el("div", "quota-identity");
    const name = el("div");
    name.append(el("strong"), el("span", "muted"));
    identity.append(el("span", "row-mark"), name);
    const window = el("div", "quota-window");
    window.append(el("span"), el("span", "muted"));
    const meter = document.createElement("meter");
    meter.max = 10_000;
    const capacity = el("div", "quota-capacity");
    capacity.append(meter, el("span", "datum"));
    node.append(identity, window, el("span", "quota-status"), capacity, el("time", "quota-reset"));
  }
  const [identity, window, status, capacity, reset] = node.children;
  updateMark(identity.firstChild, row.provider_id, "providers");
  updateText(identity.querySelector("strong"), providerIdentity(row.provider_id)?.[0] ?? (row.provider_id || row.label));
  const account = row.provider_id ? [row.label, row.detail === "Upstream Account" ? "" : row.detail] : ["", row.detail];
  updateText(identity.querySelector(".muted"), account.filter(Boolean).join(" · "));
  updateText(window.firstChild, row.metric);
  updateText(window.lastChild, row.period);
  const bottleneck = row.bottleneck ? "Bottleneck · " : "";
  updateText(status, bottleneck + row.status, true);
  node.dataset.status = row.status.split(" · ")[0].toLowerCase();
  node.dataset.bottleneck = String(row.bottleneck);
  const meter = capacity.firstChild;
  const known = row.remaining_bps != null;
  meter.hidden = !known;
  if (known) {
    meter.value = meter.max - row.remaining_bps;
    meter.setAttribute("aria-label", row.metric + " used for " + row.label);
  }
  updateText(capacity.lastChild, row.value, true);
  capacity.hidden = !known;
  const resetInfo = formatResetInfo(row.reset_ms, Date.now());
  if (resetInfo.known) {
    reset.dateTime = resetInfo.iso;
    updateText(reset, resetInfo.absolute);
  } else {
    reset.removeAttribute("datetime");
    updateText(reset, resetInfo.absolute);
  }
  return node;
}

function reconcileOverview(parent, rows, renderRow) {
  const occurrences = new Map();
  const items = rows.map((row, index) => {
    const identity = JSON.stringify([row.kind, row.key ?? ""]);
    const count = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, count);
    return { row, first: index === 0, key: identity + ":" + count };
  });
  const active = document.activeElement;
  const focused = parent.contains(active);
  const activeKind = focused ? active.closest(".attention-row")?.dataset.kind : undefined;
  if (focused) {
    // Retaining the mounted order keeps a focused link from moving during a refresh.
    const positions = new Map(Array.from(parent.children, (child, index) => [child.dataset.key, index]));
    items.sort((a, b) => (positions.get(a.key) ?? Infinity) - (positions.get(b.key) ?? Infinity));
  }
  reconcile(parent, items, (item) => item.key, (node, { row, first }) => renderRow(node, { ...row, first }));
  if (focused && !parent.contains(document.activeElement)) {
    const links = Array.from(parent.querySelectorAll("a"));
    const target = links.find((link) => link.closest(".attention-row").dataset.kind === activeKind) ??
      links.find((link) => link.hash === active.hash) ?? links[0] ?? $("section-title");
    target.focus();
  }
}

function renderOverview() {
  const overview = view.section === "overview" && view.last_sync_ms > 0;
  $("overview-status").hidden = $("overview-content").hidden = !overview;
  if (!overview) {
    $("attention").replaceChildren();
    $("quota-rows").replaceChildren();
    return;
  }

  const activeProfile = view.rows.find((row) => row.kind === "stat");
  const profile = $("overview-profile");
  if (!profile.firstChild) profile.append(icon("routes"), el("span", null, activeProfile.label), el("strong"));
  updateText(profile.lastChild, activeProfile.value, true);
  $("overview-status").dataset.state = synchronized && !readFailures.snapshot ? "live" : "stale";
  updateText(
    $("snapshot-status"),
    readFailures.snapshot
      ? "Quota snapshot unavailable · read-only"
      : synchronized
        ? "Snapshot current"
        : "Snapshot stale · read-only",
  );
  const routes = view.rows.find((row) => row.kind === "inventory" && row.label === "Routes");
  $("overview-routes").hidden = !routes || overviewReadFailures.includes("Gateway configuration");
  if (routes) updateText($("overview-routes"), routes.value + (routes.value === "1" ? " Route configured" : " Routes configured"));

  const privacy = view.rows.find((row) => row.kind === "privacy");
  const partial = overviewReadFailures.length > 0;
  const retry = $("overview-retry");
  if (!partial && document.activeElement === retry) $("section-title").focus();
  $("overview-notice").hidden = !partial && !privacy;
  retry.hidden = !partial || !session.token;
  updateText($("overview-read-status"), partial ? overviewReadFailures.join(" and ") + " could not be loaded." : "");
  updateText($("overview-privacy"), privacy ? privacy.label + " · " + privacy.value : "");

  const attention = view.rows.filter((row) => Object.hasOwn(ATTENTION_ICONS, row.kind) &&
    (row.kind !== "setup" || !partial));
  reconcileOverview($("attention"), attention, renderAttention);
  $("attention").hidden = !attention.length;
  $("attention-clear").hidden = Boolean(attention.length);
  updateText($("attention-clear"), synchronized ? "No warnings reported in this snapshot." : "No warnings in the last snapshot.");
  const setup = attention.some((row) => row.kind === "setup");
  const title = $("attention-title");
  const heading = setup ? "Set up this Gateway" : "Needs attention";
  if (title.lastChild.textContent !== heading) {
    title.replaceChildren(icon(setup ? "providers" : "offline"), heading);
  }
  const quotas = view.rows.filter((row) => row.kind === "meter");
  $("quota-ledger").hidden = setup && !quotas.length;
  $("quota-columns").hidden = !quotas.length;
  $("quota-legend").hidden = !quotas.some((row) => row.remaining_bps != null);
  reconcileOverview($("quota-rows"), quotas, renderQuota);
  const empty = !quotas.length && view.rows.find((row) => row.kind === "empty");
  $("quota-empty").hidden = !empty;
  if (empty) updateText($("quota-empty"), empty.label + ". " + empty.value);
}

let detailsIdSeq = 0;

function conditionTone(status) {
  switch (status) {
    case "Reauthentication required": return "accent";
    case "No credentials":
    case "Stale": return "warning";
    case "Observed": return "ready";
    case "Estimated": return "info";
    default: return "muted";
  }
}

function providerDisplayName(row) {
  if (!row.provider_id) return row.label;
  return providerIdentity(row.provider_id)?.[0] ?? row.label;
}

function orderedByMountedKeys(parent, items, keyFor, keepInPlace) {
  const mounted = Array.from(parent.children, (child) => child.dataset.key);
  const keys = preserveRowOrder(mounted, items.map(keyFor), keepInPlace);
  const byKey = new Map(items.map((item) => [keyFor(item), item]));
  return keys.map((key) => byKey.get(key)).filter(Boolean);
}

function renderAccountItem(node, row, providerRow) {
  if (!node) {
    const detailsId = "account-details-" + (++detailsIdSeq);
    node = el("li", "account-item");
    const summary = el("div", "account-summary");

    const identity = el("div", "account-identity");
    identity.append(el("strong", "account-label"), el("span", "account-id muted"));

    const tierCell = el("div", "account-cell account-tier");
    tierCell.append(el("span", "mobile-field-label", "Tier"), el("span", "tier-value"));

    const availCell = el("div", "account-cell account-availability");
    availCell.append(el("span", "mobile-field-label", "Status"), el("span", "status-indicator"));

    const condCell = el("div", "account-cell account-condition");
    condCell.append(el("span", "mobile-field-label", "Condition"), el("span", "status-indicator"));

    const credCell = el("div", "account-cell account-credential");
    credCell.append(el("span", "mobile-field-label", "Credential"), el("span", "datum"));

    const actions = el("div", "account-actions");
    const detailsBtn = actionButton("Details", "chevron_down", () => {
      const key = node.dataset.key;
      if (expandedAccounts.has(key)) expandedAccounts.delete(key);
      else expandedAccounts.add(key);
      renderProvidersSection();
    });
    detailsBtn.className = "details-button";
    detailsBtn.dataset.icon = "chevron_down";
    detailsBtn.setAttribute("aria-controls", detailsId);
    detailsBtn.setAttribute("aria-expanded", "false");
    actions.append(detailsBtn);

    summary.append(identity, tierCell, availCell, condCell, credCell, actions);

    const inlineError = el("p", "account-error");
    inlineError.setAttribute("role", "alert");
    inlineError.append(icon("offline"), el("span", null));
    inlineError.lastChild.append(el("strong", null, "Toggle failed:"), el("span"));
    inlineError.hidden = true;

    const details = el("div", "account-details");
    details.id = detailsId;
    details.hidden = true;
    const grid = el("dl", "account-detail-grid");
    for (const [term, mono] of [
      ["Account ID", true],
      ["Provider", false],
      ["Tier", false],
      ["Availability", false],
      ["Condition", false],
      ["Credential", true],
      ["Observation", false],
      ["Monthly budget", true],
    ]) {
      const pair = el("div");
      pair.append(el("dt", null, term), el("dd", mono ? "datum" : null));
      grid.append(pair);
    }
    const guidance = el("p", "account-guidance");
    details.append(grid, guidance);

    node.append(summary, inlineError, details);
  }

  const [summary, inlineError, details] = node.children;
  const [identity, tierCell, availCell, condCell, credCell, actions] = summary.children;
  const pending = row.account_id ? pendingAccountToggles.get(row.account_id) : null;
  const expanded = expandedAccounts.has(row.key);
  node.dataset.expanded = String(expanded);

  updateText(identity.firstChild, row.label);
  const rawId = row.account_id && row.account_id !== row.label ? row.account_id : "";
  updateText(identity.lastChild, rawId);

  updateText(tierCell.lastChild, row.tier || "Unset");

  const availText = pending
    ? (pending.targetEnabled ? `${row.value} · Enabling…` : `${row.value} · Disabling…`)
    : row.value;
  const availTone = pending ? "info" : (row.value === "Enabled" ? "ready" : "muted");
  availCell.lastChild.dataset.tone = availTone;
  updateText(availCell.lastChild, availText, true);

  condCell.lastChild.dataset.tone = conditionTone(row.status);
  updateText(condCell.lastChild, row.status, true);

  updateText(credCell.lastChild, row.credential, true);

  const detailsBtn = actions.querySelector(".details-button");
  detailsBtn.setAttribute("aria-expanded", String(expanded));
  detailsBtn.setAttribute("aria-label", (expanded ? "Hide details for " : "Show details for ") + row.label);
  const wantIcon = expanded ? "chevron_up" : "chevron_down";
  if (detailsBtn.dataset.icon !== wantIcon) {
    detailsBtn.dataset.icon = wantIcon;
    detailsBtn.firstChild.replaceWith(icon(wantIcon));
  }
  updateText(detailsBtn.lastChild, expanded ? "Hide details" : "Details");

  let toggleBtn = actions.querySelector(".toggle-button");
  if (!row.action) {
    if (toggleBtn && document.activeElement === toggleBtn) detailsBtn.focus({ preventScroll: true });
    toggleBtn?.remove();
  } else {
    if (!toggleBtn) {
      toggleBtn = actionButton("", "toggle_account", (event) => {
        const button = event.currentTarget;
        if (button.disabled || button.getAttribute("aria-disabled") === "true") return;
        runAction(button.dataset.action);
      });
      toggleBtn.className = "toggle-button";
      actions.append(toggleBtn);
    }
    const wantEnable = row.action.endsWith(":true");
    const label = pending
      ? (pending.targetEnabled ? "Enabling…" : "Disabling…")
      : (wantEnable ? "Enable" : "Disable");
    updateText(toggleBtn.lastChild, label);
    toggleBtn.setAttribute("aria-label", `${label} ${row.label}`);
    toggleBtn.dataset.action = row.action;
    toggleBtn.dataset.pending = String(Boolean(pending));
    toggleBtn.setAttribute("aria-busy", String(Boolean(pending)));
    const blocked = !row.enabled || !synchronized;
    // Keep keyboard focus mounted on the button while a toggle is pending.
    toggleBtn.disabled = blocked && !pending;
    toggleBtn.setAttribute("aria-disabled", String(blocked || Boolean(pending)));
  }

  const rowError = row.account_id ? (accountErrors.get(row.account_id) ?? "") : "";
  inlineError.hidden = !rowError;
  if (rowError) updateText(inlineError.lastChild.lastChild, rowError);

  details.hidden = !expanded;
  const values = [
    row.account_id || "Redacted",
    providerRow ? providerDisplayName(providerRow) : (row.provider_id || "Redacted"),
    row.tier || "Unset",
    availText,
    row.status,
    row.credential,
    row.observation || "No observations recorded.",
    row.budget || "Not configured",
  ];
  const grid = details.firstChild;
  values.forEach((text, i) => {
    updateText(grid.children[i].lastChild, text, expanded && (i === 3 || i === 4 || i === 6));
  });
  const guidance = details.lastChild;
  guidance.dataset.tone = conditionTone(row.status);
  updateText(guidance, row.guidance);
  return node;
}

function renderProviderGroup(node, group) {
  const { provider, empty, accounts } = group;
  if (!node) {
    node = el("section", "group provider-group");
    const head = el("header", "provider-head");
    const identity = el("div", "provider-identity");
    const mark = el("span", "provider-mark");
    const titleBlock = el("div", "provider-title-block");
    const headingLine = el("div", "provider-heading-line");
    headingLine.append(el("h2", "provider-name"), el("span", "provider-tag"));
    titleBlock.append(headingLine, el("p", "provider-meta muted"));
    identity.append(mark, titleBlock);
    head.append(identity, el("span", "provider-count datum"));

    const emptyBox = el("div", "provider-empty");
    emptyBox.append(icon("providers"), el("p", "entry-name"), el("p", "muted"));
    emptyBox.hidden = true;

    const columns = el("div", "account-columns");
    columns.setAttribute("aria-hidden", "true");
    for (const label of ["Upstream Account", "Tier", "Status", "Condition", "Credential", "Actions"]) {
      columns.append(el("span", null, label));
    }
    columns.hidden = true;

    const list = el("ul", "account-list");
    list.hidden = true;
    node.append(head, emptyBox, columns, list);
  }

  const [head, emptyBox, columns, list] = node.children;
  const [identity, count] = head.children;
  const [mark, titleBlock] = identity.children;
  const [headingLine, meta] = titleBlock.children;

  const hasBrandLogo = Boolean(
    provider.provider_id && provider.status !== "Custom Provider" && providerIdentity(provider.provider_id),
  );
  updateMark(mark, hasBrandLogo ? provider.provider_id : "", "providers");
  updateText(headingLine.firstChild, providerDisplayName(provider));
  const tag = headingLine.lastChild;
  tag.hidden = !provider.status;
  if (provider.status) updateText(tag, provider.status);
  updateText(meta, provider.detail);
  updateText(count, provider.value, true);

  emptyBox.hidden = !empty;
  if (empty) {
    updateText(emptyBox.children[1], empty.label);
    updateText(emptyBox.children[2], empty.detail || empty.value);
  }

  const hadFocus = list.contains(document.activeElement);
  const hasAccounts = accounts.length > 0;
  columns.hidden = !hasAccounts;
  list.hidden = !hasAccounts;
  if (!hasAccounts) {
    list.replaceChildren();
    if (hadFocus) $("section-title").focus({ preventScroll: true });
    return node;
  }

  const inUse = hadFocus || accounts.some((item) => expandedAccounts.has(item.key));
  const ordered = orderedByMountedKeys(list, accounts, (item) => item.key, inUse);

  reconcile(list, ordered, (item) => item.key, (child, item) => renderAccountItem(child, item, provider));

  if (hadFocus && !list.contains(document.activeElement)) {
    const fallback = list.querySelector("button") ?? $("section-title");
    fallback.focus({ preventScroll: true });
  }
  return node;
}

function renderProvidersSection() {
  const active = view.section === "providers" && view.last_sync_ms > 0;
  $("providers-content").hidden = !active;
  if (!active) {
    $("provider-groups").replaceChildren();
    return;
  }

  const readError = view.rows.find((row) => row.kind === "read_error");
  const configPartialFailure = overviewReadFailures.includes("Gateway configuration");
  const stale = !synchronized && view.last_sync_ms > 0;
  const privacy = view.rows.find((row) => row.kind === "privacy");
  const alertRow = view.rows.find((row) => row.kind === "alert");
  const emptyRow = view.rows.find((row) => row.kind === "empty");
  const noteRow = view.rows.find((row) => row.kind === "note");

  const needsRetry = Boolean(readError || configPartialFailure);
  const noticeParts = [];
  if (readError) noticeParts.push(`${readError.label}. ${readError.value}`);
  else if (configPartialFailure) noticeParts.push("Gateway configuration could not be reloaded. Showing the last known Providers and Upstream Accounts.");
  if (stale) noticeParts.push("Snapshot stale. Upstream Account toggles are paused until synchronization returns.");
  if (privacy) noticeParts.push(`${privacy.label}. ${privacy.value}`);
  const noticeText = noticeParts.join(" ");
  const retry = $("providers-retry");
  if (!needsRetry && document.activeElement === retry) $("section-title").focus();
  $("providers-notice").hidden = !noticeText;
  const noticeEl = $("providers-notice-text");
  const noticeGlyph = needsRetry || stale ? "offline" : "lock";
  if (noticeText) {
    if (noticeEl.dataset.glyph !== noticeGlyph) {
      noticeEl.dataset.glyph = noticeGlyph;
      noticeEl.replaceChildren(icon(noticeGlyph), el("span", null, noticeText));
    } else {
      updateText(noticeEl.lastChild, noticeText);
    }
  } else {
    noticeEl.replaceChildren();
    delete noticeEl.dataset.glyph;
  }
  retry.hidden = !needsRetry || !session.token;

  const alertEl = $("providers-alert");
  alertEl.hidden = !alertRow;
  if (alertRow) {
    const alertText = `${alertRow.value}. ${alertRow.detail}`;
    if (!alertEl.firstChild) {
      const span = el("span");
      span.append(el("strong", null, alertRow.label + ": "), el("span", null, alertText));
      alertEl.replaceChildren(icon("offline"), span);
    } else {
      updateText(alertEl.lastChild.firstChild, alertRow.label + ": ");
      updateText(alertEl.lastChild.lastChild, alertText);
    }
  }

  const container = $("provider-groups");
  const containerHadFocus = container.contains(document.activeElement);
  if (emptyRow) {
    if (container.firstElementChild?.dataset.mode !== "empty") {
      const box = el("div", "panel");
      box.dataset.mode = "empty";
      box.append(emptyState(emptyRow.label, emptyRow.value, "providers"));
      container.replaceChildren(box);
    }
  } else {
    container.querySelector(":scope > :not(.provider-group)")?.remove();
    const groups = [];
    for (const row of view.rows) {
      if (row.kind === "provider") {
        groups.push({ provider: row, empty: null, accounts: [] });
      } else if (row.kind === "provider_empty" && groups.length) {
        groups.at(-1).empty = row;
      } else if (row.kind === "account" && groups.length) {
        groups.at(-1).accounts.push(row);
      }
    }
    const anyExpanded = groups.some((g) => g.accounts.some((a) => expandedAccounts.has(a.key)));
    const orderedGroups = orderedByMountedKeys(
      container,
      groups,
      (group) => group.provider.key,
      containerHadFocus || anyExpanded,
    );
    reconcile(container, orderedGroups, (group) => group.provider.key, renderProviderGroup);
  }
  if (containerHadFocus && !container.contains(document.activeElement)) {
    const fallback = container.querySelector("button") ?? $("section-title");
    fallback.focus({ preventScroll: true });
  }

  $("providers-admin-note").hidden = !noteRow;
  if (noteRow) updateText($("providers-admin-note"), noteRow.detail);
}

const ROUTE_STRATEGIES = {
  "priority-fallback": ["Priority fallback", "Tries eligible Targets in the order shown and falls back when the policy permits."],
  weighted: ["Weighted", "Higher configured weights give eligible Targets a larger share of first attempts."],
  "round-robin": ["Round robin", "Rotates the first attempt across eligible Targets."],
  "lowest-latency": ["Lowest latency", "Prefers eligible Targets with the lowest measured latency."],
  "cost-aware": ["Cost aware", "Prefers free-tier Targets, then lower configured costs among eligible Targets."],
  "quota-aware": ["Quota aware", "Prefers eligible Targets with more quota remaining."],
};

const ROUTE_TARGET_STATUS = {
  configured: "Configured",
  serving: "Serving",
  unobserved: "Unobserved",
  cooldown: "Cooldown",
  reauth: "Reauthentication required",
  stale: "Activity stale",
};
const SPILLOVER_STATUS = { ...ROUTE_TARGET_STATUS, active: "Active", inactive: "Inactive", unavailable: "Activity unavailable" };

function routeStatusTone(status) {
  if (status === "serving" || status === "active") return "serving";
  return ["cooldown", "reauth", "stale"].includes(status) ? "stopped" : "";
}

function routeSvg(tag, className) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  node.setAttribute("class", className);
  return node;
}

function routeNode(tag, className, mark, title, detail) {
  const node = el(tag, `route-node ${className}`);
  const copy = el("div");
  copy.append(el("strong", null, title), el("small", null, detail));
  node.append(mark, copy);
  return node;
}

function routePath(node, path) {
  if (!node) {
    node = routeSvg("g", "route-path");
    const pulse = routeSvg("path", "route-pulse");
    pulse.setAttribute("pathLength", "100");
    node.append(routeSvg("path", "route-line"), routeSvg("path", "route-arrow"), pulse);
  }
  const { start, end, turn, vertical, serving, paid, width } = path;
  const line = turn === undefined
    ? `M ${start.x} ${start.y} L ${end.x} ${end.y}`
    : `M ${start.x} ${start.y} H ${turn} V ${end.y} H ${end.x}`;
  const arrow = vertical
    ? `M ${end.x - 4} ${end.y - 6} L ${end.x} ${end.y} L ${end.x + 4} ${end.y - 6}`
    : `M ${end.x - 6} ${end.y - 4} L ${end.x} ${end.y} L ${end.x - 6} ${end.y + 4}`;
  node.children[0].setAttribute("d", line);
  node.children[1].setAttribute("d", arrow);
  node.children[2].setAttribute("d", line);
  node.toggleAttribute("data-flow", Boolean(serving));
  node.toggleAttribute("data-paid", Boolean(paid));
  node.style.setProperty("--route-width", `${width ?? 1.5}px`);
  return node;
}

// The Route graph projects the shared view. Deadlines use Gateway wall-clock
// timestamps so replaying a snapshot never renews the animation.
export function createRouteGraph(container, gatewayNow = Date.now) {
  const lines = routeSvg("svg", "route-lines");
  lines.setAttribute("aria-hidden", "true");
  const client = routeNode("div", "", icon("client"), "Client", "Inference request");
  const brand = el("img");
  brand.src = "./favicon.png";
  brand.alt = "";
  brand.width = brand.height = 20;
  const gateway = routeNode("div", "route-gateway-node", brand, "Arahkan", "");
  const targets = el("ol", "route-targets");
  targets.setAttribute("aria-label", "Targets, Tier Pools, and paid spillover");
  const announcement = el("p", "route-announcement");
  announcement.setAttribute("role", "status");
  container.classList.add("route-graph");
  container.replaceChildren(lines, client, gateway, targets, announcement);
  let branches = [];
  let previous;
  let deadlineTimer;
  const compact = matchMedia("(max-width: 790px)");

  function draw() {
    if (!container.clientWidth || !branches.length) return;
    const origin = container.getBoundingClientRect();
    const point = (node, horizontal, vertical) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left - origin.left + rect.width * horizontal, y: rect.top - origin.top + rect.height * vertical };
    };
    const mobile = compact.matches;
    const serving = branches.filter((branch) => branch.serving).map((branch) => branch.key);
    const input = {
      key: `input:${JSON.stringify(serving)}`,
      start: mobile ? point(client, .5, 1) : point(client, 1, .5),
      end: mobile ? point(gateway, .5, 0) : point(gateway, 0, .5),
      vertical: mobile,
      serving: serving.length > 0,
    };
    const paths = branches.map((branch, index) => {
      const end = point(targets.children[index], 0, .5);
      if (!mobile) {
        const start = point(gateway, 1, .5);
        return { ...branch, start, end, turn: (start.x + end.x) / 2 };
      }
      const rail = point(gateway, 0, 1);
      rail.x += (end.x - rail.x) / 2;
      return { ...branch, start: rail, end, turn: rail.x };
    });
    // Put observed paths above the shared static rail.
    paths.sort((a, b) => Number(a.serving) - Number(b.serving));
    reconcile(lines, [input, ...paths], (path) => path.key, routePath);
  }

  const resize = new ResizeObserver(draw);
  resize.observe(container);

  function update(route, { stale = false, redacted = false } = {}) {
    clearTimeout(deadlineTimer);
    const nowMs = gatewayNow();
    const activity = route && describeRouteActivity(route, { stale, redacted, nowMs });
    if (route && !stale && !redacted) {
      const deadlines = [...route.targets, route.pool_target, route.paid_target].flatMap((target) => (
        [target?.serving_until_ms, target?.cooldown_until_ms].filter((time) => Number.isSafeInteger(time) && time > nowMs)
      ));
      if (deadlines.length) {
        const delay = Math.min(...deadlines) - nowMs;
        deadlineTimer = setTimeout(() => update(route, { stale, redacted }), Math.min(delay, 2_147_483_647));
      }
    }
    const next = JSON.stringify([route, activity, redacted], (key, value) =>
      key === "serving_until_ms" || key === "cooldown_until_ms" ? undefined : value);
    if (previous === next) return;
    previous = next;
    if (!route) {
      branches = [];
      targets.replaceChildren();
      lines.replaceChildren();
      updateText(gateway.querySelector("small"), "");
      updateText(announcement, "");
      return;
    }
    updateText(gateway.querySelector("small"), route.name);
    const weighted = route.strategy === "weighted";
    const priority = route.strategy === "priority-fallback";
    const largest = route.targets.reduce((max, target) => Math.max(max, target.weight), 1);
    const reports = [];
    const cards = route.targets.map((target, index) => {
      const statusId = activity.targets[index];
      const serving = statusId === "serving";
      const mark = providerMark(target.provider);
      const title = target.provider
        ? providerIdentity(target.provider)?.[0] ?? target.provider
        : "Target";
      const ambiguous = !redacted && route.targets.some((other) => other.provider === target.provider
        && other.account === target.account && other.account_id !== target.account_id);
      const account = redacted ? target.account
        : `Upstream Account · ${target.account}${ambiguous ? ` (${target.account_id})` : ""}`;
      const node = routeNode("li", "", mark, title, account);
      const copy = node.lastElementChild;
      copy.append(el("span", "route-model", target.model));
      const status = el("div", "route-node-status");
      if (priority) status.append(el("span", null, `Order ${index + 1}`));
      if (weighted) status.append(el("span", null, `Weight ${target.weight}`));
      const label = el("span", null, ROUTE_TARGET_STATUS[statusId]);
      label.dataset.tone = routeStatusTone(statusId);
      if (["cooldown", "reauth"].includes(statusId)) {
        reports.push(`${ROUTE_TARGET_STATUS[statusId]} for ${target.model} on ${target.account}`);
      }
      status.append(label);
      node.append(status);
      const key = JSON.stringify([route.name, index, target.account_id, target.model]);
      return { node, key, serving, width: weighted ? 1.5 + 3 * (target.weight / largest) : 1.5 };
    });
    const configuredPools = route.tier_pools.length > 0 || !route.targets.length;
    if (configuredPools || activity.pool) {
      const target = activity.pool && route.pool_target;
      const pools = redacted ? "Hidden in Privacy Mode"
        : route.tier_pools.join(", ") || (target ? "Selected by the Gateway" : "None configured");
      const node = routeNode("li", "", target ? providerMark(target.provider) : icon("providers"),
        target ? "Tier Pool Target" : "Configured Tier Pools", pools);
      if (target) node.lastElementChild.append(el("span", "route-model", routeObservedTarget(target)));
      const status = el("span", "route-node-status", target ? ROUTE_TARGET_STATUS[activity.pool] : "Membership resolved by the Gateway");
      if (target) {
        status.dataset.tone = routeStatusTone(activity.pool);
        if (["cooldown", "reauth"].includes(activity.pool)) {
          reports.push(`${ROUTE_TARGET_STATUS[activity.pool]} for ${target.model} on ${target.account}`);
        }
      }
      node.append(status);
      cards.push({ node, key: "pools", serving: activity.pool === "serving" });
    }
    const allowed = activity.spillover !== "blocked";
    const serving = activity.spillover === "active";
    const target = redacted ? null : route.paid_target;
    const policy = target && !route.allow_paid_spillover ? "Allowed by active Route Profile"
      : configuredPools ? (allowed ? "Allowed by configuration" : "Blocked by configuration")
        : "No Tier Pools configured for this Route";
    const paid = routeNode("li", "route-paid-node", target ? providerMark(target.provider) : icon("routes"), "Paid spillover", policy);
    if (target) paid.lastElementChild.append(el("span", "route-model", routeObservedTarget(target)));
    if (allowed && (configuredPools || target || activity.spillover !== "unavailable")) {
      const paidStatus = el("span", "route-node-status", SPILLOVER_STATUS[activity.spillover]);
      paidStatus.dataset.tone = routeStatusTone(activity.spillover);
      paid.append(paidStatus);
      if (activity.spillover !== "unavailable") {
        const targetLabel = target && (serving || ["cooldown", "reauth"].includes(activity.spillover))
          ? ` for ${target.model} on ${target.account}` : "";
        reports.push(`Paid spillover · ${SPILLOVER_STATUS[activity.spillover]}${targetLabel}`);
      }
    }
    cards.push({ node: paid, key: `paid:${route.name}`, serving, paid: true });
    targets.replaceChildren(...cards.map((card) => card.node));
    branches = cards;
    if (stale && !redacted) reports.unshift("Route activity is stale");
    else if (cards.some((card) => card.serving && !card.paid)) reports.unshift("Route serving traffic");
    updateText(announcement, reports.join(". "));
    draw();
  }
  return update;
}

function routeObservedTarget(target) {
  const provider = providerIdentity(target.provider)?.[0] ?? target.provider;
  return `${provider} · ${target.account} · ${target.model}`;
}

function renderRouteProfile(routes) {
  const active = routes.active_profile;
  const select = $("route-profile-select");
  const button = $("route-profile-submit");
  const profiles = routes.available_profiles;
  updateText($("route-active-profile"), active || "Awaiting Gateway");
  updateText($("route-profile-lifetime"), routes.default_profile
    ? `Applies at runtime. The Gateway returns to ${routes.default_profile} after restart.`
    : "Applies at runtime. The Gateway returns to its default after restart.");
  if (profileDraft && !profiles.includes(profileDraft)) profileDraft = "";
  reconcile(select, profiles, (profile) => profile, (node, profile) => {
    if (node) return node;
    const option = el("option", null, profile);
    option.value = profile;
    return option;
  });
  const choice = profileDraft || active;
  if (select.value !== choice) select.value = choice;
  if (select.selectedIndex === -1 && profiles.length) select.selectedIndex = 0;
  $("route-profile-form").hidden = !profiles.length;
  button.setAttribute("aria-disabled", String(pendingProfile || view.read_only || !synchronized || readFailures.profile
    || select.value === active || !profiles.includes(select.value)));
  button.setAttribute("aria-busy", String(pendingProfile));
  updateText(button.lastElementChild, pendingProfile ? "Applying…" : "Apply");
}

function renderRoutesSection() {
  const routes = view.routes;
  const content = $("routes-content");
  const select = $("route-select");
  if (!routes) {
    if (!content.hidden) {
      select.replaceChildren();
      updateRouteGraph();
    }
    content.hidden = true;
    return;
  }
  content.hidden = false;
  renderRouteProfile(routes);
  const unavailable = [readFailures.config && "Route configuration", readFailures.profile && "Route Profiles"].filter(Boolean);
  $("routes-notice").hidden = !unavailable.length;
  updateText($("routes-notice-text"), unavailable.length ? `Could not refresh ${unavailable.join(" or ")} from the Gateway.` : "");

  let fragment = location.hash;
  if (fragment.startsWith("#routes/") && !/^#routes\/@[1-9]\d*$/.test(fragment)) {
    fragment = "#routes";
    history.replaceState(null, "", fragment);
  }
  routeChoices = indexRouteChoices(routeChoices, routes);
  const options = (routeChoices?.choices ?? []).map(({ key, name }, index) => ({
    key, name: routes.redacted ? `Redacted Route ${index + 1}` : name, route: routes.chains[index],
  }));
  reconcile(select, options, (option) => option.key, (node, { name, key }) => {
    if (!node) node = el("option");
    updateText(node, name);
    if (node.value !== key) node.value = key;
    return node;
  });
  const selected = fragment.startsWith("#routes/") ? options.find((option) => option.key === fragment) : options[0];
  const route = selected?.route;
  if (route && fragment === "#routes") {
    history.replaceState(null, "", selected.key);
  }
  if (select.value !== (selected?.key ?? "")) select.value = selected?.key ?? "";
  $("route-picker").hidden = !options.length;
  $("route-detail").hidden = !route;
  $("route-empty").hidden = Boolean(route);
  const stale = routes.activity_stale || view.read_only || !synchronized || readFailures.config || readFailures.snapshot;
  updateRouteGraph(route, { stale, redacted: routes.redacted });
  if (!route) {
    updateText($("route-strategy-name"), "");
    updateText($("route-strategy-description"), "");
    updateText($("route-empty"), !routes.loaded
      ? (readFailures.config ? "Retry reads to load the Route configuration." : "Waiting for Route configuration.")
      : options.length ? "This Route detail is unavailable. Choose a Route to open the current configuration."
      : "No Routes configured. Add a [[routes]] entry in arahkan.toml and restart the Gateway.");
    return;
  }
  const [name, description] = Object.hasOwn(ROUTE_STRATEGIES, route.strategy)
    ? ROUTE_STRATEGIES[route.strategy] : [route.strategy, "Strategy details are unavailable."];
  updateText($("route-strategy-name"), name);
  updateText($("route-strategy-description"), description);
  updateText($("route-observation"), routes.redacted ? "Route activity is hidden in Privacy Mode."
    : stale ? "Last known configuration. Live Route activity is unavailable."
      : "Strategy shown is configured for this Route. Flow shows recently observed Gateway activity.");
}

function usageStatusTone(status, bottleneck) {
  if (status === "Hard cap" || status === "Exhausted" || status === "Exhausted · Stale") return "accent";
  if (bottleneck || status === "Soft warning" || status === "Stale") return "warning";
  if (status === "Measured" || status === "Configured") return "ready";
  if (status === "Estimated") return "info";
  return "muted";
}

function buildPaceSvg(elapsedPct) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 100 8");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("usage-meter-pace-svg");
  const halo = document.createElementNS(svg.namespaceURI, "line");
  halo.setAttribute("x1", String(elapsedPct));
  halo.setAttribute("x2", String(elapsedPct));
  halo.setAttribute("y1", "0");
  halo.setAttribute("y2", "8");
  halo.setAttribute("vector-effect", "non-scaling-stroke");
  halo.classList.add("usage-meter-pace-halo");
  const line = document.createElementNS(svg.namespaceURI, "line");
  line.setAttribute("x1", String(elapsedPct));
  line.setAttribute("x2", String(elapsedPct));
  line.setAttribute("y1", "0");
  line.setAttribute("y2", "8");
  line.setAttribute("vector-effect", "non-scaling-stroke");
  line.classList.add("usage-meter-pace-line");
  svg.append(halo, line);
  return svg;
}

function syncPaceMarker(track, resetMs, periodSec, nowMs, showPace) {
  const existingSvg = track.querySelector(".usage-meter-pace-svg");
  const elapsed = showPace ? computeElapsedWindowPct(resetMs, periodSec, nowMs) : null;
  if (elapsed == null) {
    existingSvg?.remove();
    return false;
  }
  if (existingSvg) {
    for (const line of existingSvg.children) {
      line.setAttribute("x1", String(elapsed));
      line.setAttribute("x2", String(elapsed));
    }
  } else {
    track.append(buildPaceSvg(elapsed));
  }
  return true;
}

function renderUsageReadError({ boxId, textId, retryId, failed, text, pending, idleLabel }) {
  const retryBtn = $(retryId);
  if (!failed && document.activeElement === retryBtn) $("section-title").focus();
  $(boxId).hidden = !failed;
  if (!failed) return;
  const target = $(textId);
  if (!target.firstChild) target.replaceChildren(icon("offline"), el("span", null, text));
  else updateText(target.lastChild, text);
  retryBtn.hidden = !session.token;
  retryBtn.dataset.pending = String(pending);
  retryBtn.setAttribute("aria-busy", String(pending));
  retryBtn.setAttribute("aria-disabled", String(pending));
  updateText(retryBtn.lastChild, pending ? "Retrying…" : idleLabel);
}

function renderBudgetAlertRow(node, row) {
  if (!node) {
    node = el("li", "usage-budget-alert");
    const mark = el("span", "usage-budget-alert-mark");
    const body = el("div", "usage-budget-alert-body");
    const title = el("div", "usage-budget-alert-title");
    title.append(el("strong"), el("span", "usage-budget-alert-scope"));
    body.append(title);
    const figure = el("div", "usage-budget-alert-figure");
    figure.append(el("span", "datum"), el("span", "muted"));
    node.append(mark, body, figure);
  }
  const hardCap = row.status === "Hard cap";
  node.dataset.severity = hardCap ? "hard_cap" : "soft_warning";
  updateMark(node.querySelector(".usage-budget-alert-mark"), row.provider_id, hardCap ? "offline" : "budget");
  updateText(node.querySelector(".usage-budget-alert-title strong"), row.label);
  const scopePrefix = row.provider_id ? (providerIdentity(row.provider_id)?.[0] ?? row.provider_id) + " · " : "";
  updateText(node.querySelector(".usage-budget-alert-scope"), scopePrefix + row.detail);
  updateText(node.querySelector(".usage-budget-alert-figure .datum"), row.value, true);
  const budgetNote = node.querySelector(".usage-budget-alert-figure .muted");
  updateText(budgetNote, row.budget);
  budgetNote.hidden = !row.budget;
  return node;
}

function renderBudgetRow(node, row) {
  if (!node) {
    node = el("li", "usage-budget-row");
    const identity = el("div", "usage-budget-identity");
    const text = el("div");
    text.append(el("strong"), el("p", "usage-budget-detail"));
    identity.append(el("span", "row-mark"), text);
    const status = el("span", "status-indicator");
    const amount = el("span", "datum usage-budget-amount");
    node.append(identity, status, amount);
  }
  const isGlobal = row.kind === "budget_global";
  updateMark(node.querySelector(".row-mark"), row.provider_id, isGlobal ? "budget" : "providers");
  const providerName = row.provider_id ? (providerIdentity(row.provider_id)?.[0] ?? row.provider_id) : "";
  const titleText = providerName && !row.label.toLowerCase().includes(providerName.toLowerCase())
    ? `${providerName} · ${row.label}`
    : row.label;
  updateText(node.querySelector(".usage-budget-identity strong"), titleText);
  updateText(node.querySelector(".usage-budget-detail"), row.detail);
  const status = node.querySelector(".status-indicator");
  status.dataset.tone = usageStatusTone(row.status, false);
  updateText(status, row.status, true);
  updateText(node.querySelector(".usage-budget-amount"), row.value, true);
  return node;
}

function renderUsageWindowRow(node, row, nowMs) {
  if (!node) {
    node = el("li", "usage-window-item usage-window-grid");
    const identity = el("div", "usage-window-identity");
    const idText = el("div");
    idText.append(el("strong"), el("span", "usage-window-scope"));
    identity.append(el("span", "row-mark"), idText);

    const unitCell = el("div", "usage-window-cell");
    unitCell.append(
      el("span", "mobile-field-label", "Unit & Period"),
      el("span", "usage-window-metric"),
      el("span", "usage-window-period"),
    );

    const obsCell = el("div", "usage-window-cell");
    obsCell.append(
      el("span", "mobile-field-label", "Source & Confidence"),
      el("span", "status-indicator"),
      el("span", "usage-window-source"),
      el("span", "usage-bottleneck-tag", "Bottleneck"),
    );

    const meterBlock = el("div", "usage-meter-block");
    meterBlock.append(el("span", "mobile-field-label", "Usage & Remaining"));
    const meterRow = el("div", "usage-meter-row");
    const track = el("div", "usage-meter-track");
    const meter = document.createElement("meter");
    meter.min = 0;
    meter.max = 10_000;
    track.append(meter);
    meterRow.append(track, el("span", "datum usage-meter-pct"));
    meterBlock.append(meterRow, el("span", "usage-meter-capacity"));

    const resetCell = el("div", "usage-window-reset");
    resetCell.append(
      el("span", "mobile-field-label", "Reset · UTC"),
      el("time"),
      el("span", "usage-window-countdown"),
    );

    node.append(identity, unitCell, obsCell, meterBlock, resetCell);
  }

  const hasBrandLogo = Boolean(row.provider_id && providerIdentity(row.provider_id));
  updateMark(node.querySelector(".usage-window-identity .row-mark"), hasBrandLogo ? row.provider_id : "", "providers");
  const providerName = row.provider_id ? (providerIdentity(row.provider_id)?.[0] ?? row.provider_id) : "";
  updateText(node.querySelector(".usage-window-identity strong"), providerName || row.label);
  const scopeParts = providerName ? [row.label, row.detail] : [row.detail];
  updateText(node.querySelector(".usage-window-scope"), scopeParts.filter(Boolean).join(" · "));

  updateText(node.querySelector(".usage-window-metric"), row.metric);
  updateText(node.querySelector(".usage-window-period"), row.period);

  const statusNode = node.querySelector(".status-indicator");
  statusNode.dataset.tone = usageStatusTone(row.status, row.bottleneck);
  updateText(statusNode, row.status, true);
  // Preserve explicit confidence alongside source when status is Exhausted or Redacted.
  const sourceDetail = row.confidence && row.confidence !== row.status
    ? `${row.confidence} · ${row.source}`
    : row.source;
  updateText(node.querySelector(".usage-window-source"), sourceDetail);
  node.querySelector(".usage-bottleneck-tag").hidden = !row.bottleneck;

  node.dataset.status = row.status.toLowerCase();
  node.dataset.confidence = row.confidence.toLowerCase();
  node.dataset.bottleneck = String(row.bottleneck);
  node.dataset.resetMs = row.reset_ms ? String(row.reset_ms) : "";
  node.dataset.periodSec = row.period_sec ? String(row.period_sec) : "";

  const track = node.querySelector(".usage-meter-track");
  const meter = track.querySelector("meter");
  const known = row.remaining_bps != null;
  track.hidden = !known;
  const freshPace = known && synchronized && row.confidence !== "Stale";
  if (known) {
    meter.value = meter.max - row.remaining_bps;
    meter.setAttribute("aria-label", `${row.metric} used for ${row.label} (${row.period})`);
  }
  syncPaceMarker(track, row.reset_ms, row.period_sec, nowMs, freshPace);
  updateText(node.querySelector(".usage-meter-pct"), row.value, true);
  updateText(node.querySelector(".usage-meter-capacity"), row.capacity, true);

  const resetInfo = formatResetInfo(row.reset_ms, nowMs);
  const timeEl = node.querySelector(".usage-window-reset time");
  const countEl = node.querySelector(".usage-window-countdown");
  if (resetInfo.known) {
    timeEl.dateTime = resetInfo.iso;
    updateText(timeEl, resetInfo.absolute);
    updateText(countEl, resetInfo.countdown);
  } else {
    timeEl.removeAttribute("datetime");
    updateText(timeEl, resetInfo.absolute);
    updateText(countEl, "");
  }
  return node;
}

function updateUsageCountdowns() {
  if (!view || view.section !== "usage" || !view.last_sync_ms) return;
  const nowMs = Date.now();
  let anyPace = false;
  for (const node of $("usage-window-rows").children) {
    const resetMs = Number(node.dataset.resetMs || 0);
    const periodSec = Number(node.dataset.periodSec || 0);
    const timeEl = node.querySelector(".usage-window-reset time");
    const countEl = node.querySelector(".usage-window-countdown");
    const info = formatResetInfo(resetMs, nowMs);
    if (info.known) {
      timeEl.dateTime = info.iso;
      if (timeEl.textContent !== info.absolute) timeEl.textContent = info.absolute;
      if (countEl.textContent !== info.countdown) countEl.textContent = info.countdown;
    }
    const track = node.querySelector(".usage-meter-track");
    if (track && !track.hidden) {
      const freshPace = synchronized && node.dataset.confidence !== "stale";
      if (syncPaceMarker(track, resetMs, periodSec, nowMs, freshPace)) anyPace = true;
    }
  }
  $("usage-legend-pace").hidden = !anyPace;
}

function renderUsageSection() {
  const active = view.section === "usage" && view.last_sync_ms > 0;
  $("usage-content").hidden = !active;
  if (!active) {
    $("usage-budget-alerts").replaceChildren();
    $("usage-budget-list").replaceChildren();
    $("usage-window-rows").replaceChildren();
    return;
  }

  const nowMs = Date.now();
  const stale = !synchronized && !readFailures.snapshot && view.last_sync_ms > 0;
  const privacy = view.rows.find((row) => row.kind === "privacy");
  const noticeParts = [];
  if (stale) noticeParts.push("Snapshot stale. Showing the last synchronized Quota Windows and budgets until synchronization returns.");
  if (privacy) noticeParts.push(`${privacy.label}. ${privacy.value}`);
  const noticeText = noticeParts.join(" ");
  $("usage-notice").hidden = !noticeText;
  const noticeEl = $("usage-notice-text");
  const noticeGlyph = stale ? "offline" : "lock";
  if (noticeText) {
    if (noticeEl.dataset.glyph !== noticeGlyph) {
      noticeEl.dataset.glyph = noticeGlyph;
      noticeEl.replaceChildren(icon(noticeGlyph), el("span", null, noticeText));
    } else {
      updateText(noticeEl.lastChild, noticeText);
    }
  } else {
    noticeEl.replaceChildren();
    delete noticeEl.dataset.glyph;
  }

  const budgetAlerts = view.rows.filter((row) => row.kind === "budget_alert");
  const budgetRows = view.rows.filter((row) => row.kind === "budget_global" || row.kind === "budget_account");
  const budgetErrorRow = view.rows.find((row) => row.kind === "budget_read_error");
  const budgetNote = view.rows.find((row) => row.kind === "note");
  const budgetFailed = Boolean(budgetErrorRow || readFailures.budgets || readFailures.config);

  updateText(
    $("usage-budgets-meta"),
    privacy ? "Monetary figures redacted" : (budgetRows.length ? "USD · Monthly" : ""),
  );

  const budgetForbidden = readFailureStatuses.budgets === 403 || readFailureStatuses.config === 403;
  const budgetErrText = budgetForbidden
    ? "This session does not have permission to read budget configuration (HTTP 403)."
    : budgetErrorRow
      ? `${budgetErrorRow.label}. ${budgetErrorRow.value}`
      : (readFailures.budgets && readFailures.config
        ? "Budget and configuration reads could not be refreshed. Available Usage data remains visible."
        : readFailures.budgets
          ? "The Gateway budgets read could not be refreshed. Available Usage data remains visible."
          : "Per-Upstream Account budget configuration could not be refreshed. Available Usage data remains visible.");
  renderUsageReadError({
    boxId: "usage-budget-error",
    textId: "usage-budget-error-text",
    retryId: "usage-budget-retry",
    failed: budgetFailed,
    text: budgetErrText,
    pending: usageRetryPending.budgets,
    idleLabel: "Retry budget read",
  });

  const alertsList = $("usage-budget-alerts");
  alertsList.hidden = !budgetAlerts.length;
  reconcile(alertsList, budgetAlerts, (row) => row.key, renderBudgetAlertRow);

  const budgetsList = $("usage-budget-list");
  budgetsList.hidden = !budgetRows.length;
  reconcile(budgetsList, budgetRows, (row) => row.key, renderBudgetRow);

  $("usage-budget-note").hidden = !budgetNote;
  if (budgetNote) updateText($("usage-budget-note"), budgetNote.detail);

  const windows = view.rows.filter((row) => row.kind === "meter");
  const snapshotErrorRow = view.rows.find((row) => row.kind === "snapshot_read_error");
  const quotaEmptyRow = view.rows.find((row) => row.kind === "quota_empty");
  const snapshotFailed = Boolean(snapshotErrorRow || readFailures.snapshot);

  const distinctUnits = new Set(windows.map((row) => row.metric)).size;
  updateText(
    $("usage-windows-meta"),
    windows.length
      ? `${windows.length} ${windows.length === 1 ? "window" : "windows"} · ${distinctUnits} ${distinctUnits === 1 ? "unit" : "units"}`
      : "",
  );

  const snapErrText = readFailureStatuses.snapshot === 403
    ? "This session does not have permission to read the Gateway quota snapshot (HTTP 403)."
    : snapshotErrorRow
      ? `${snapshotErrorRow.label}. ${snapshotErrorRow.value}`
      : "The Gateway quota snapshot could not be refreshed. Configured budgets remain visible.";
  renderUsageReadError({
    boxId: "usage-snapshot-error",
    textId: "usage-snapshot-error-text",
    retryId: "usage-snapshot-retry",
    failed: snapshotFailed,
    text: snapErrText,
    pending: usageRetryPending.snapshot,
    idleLabel: "Retry snapshot read",
  });

  const windowList = $("usage-window-rows");
  const listHadFocus = windowList.contains(document.activeElement);
  const orderedWindows = orderedByMountedKeys(windowList, windows, (row) => row.key, listHadFocus);
  $("usage-window-columns").hidden = !orderedWindows.length;
  windowList.hidden = !orderedWindows.length;
  reconcile(windowList, orderedWindows, (row) => row.key, (node, row) => renderUsageWindowRow(node, row, nowMs));

  const emptyBox = $("usage-window-empty");
  emptyBox.hidden = !quotaEmptyRow;
  if (quotaEmptyRow) {
    if (!emptyBox.firstChild) {
      emptyBox.replaceChildren(icon("quota"), el("p", "entry-name", quotaEmptyRow.label), el("p", "muted", quotaEmptyRow.value));
    } else {
      updateText(emptyBox.children[1], quotaEmptyRow.label);
      updateText(emptyBox.children[2], quotaEmptyRow.value);
    }
  }

  const anyObservedMeter = orderedWindows.some((row) => row.remaining_bps != null);
  const anyWarningMeter = orderedWindows.some(
    (row) => row.remaining_bps != null && (
      row.bottleneck || row.status === "Exhausted" || row.status === "Exhausted · Stale" || row.status === "Stale"
    ),
  );
  const anyPace = synchronized && orderedWindows.some(
    (row) => row.remaining_bps != null && row.confidence !== "Stale"
      && computeElapsedWindowPct(row.reset_ms, row.period_sec, nowMs) != null,
  );
  $("usage-window-legend").hidden = !anyObservedMeter;
  $("usage-legend-bottleneck").hidden = !anyWarningMeter;
  $("usage-legend-pace").hidden = !anyPace;
}

function resetAccessCopyTimers() {
  for (const [button, timer] of accessState.copyTimers) {
    clearTimeout(timer);
    delete button.dataset.copied;
    delete button.dataset.copyError;
  }
  accessState.copyTimers.clear();
}

function resetAccessState({ keepTool = true } = {}) {
  resetAccessCopyTimers();
  accessState.manualAddress = "";
  accessState.manualRoute = "";
  accessState.selectedRoute = "";
  if (!keepTool) accessState.selectedTool = CONNECT_TOOLS[0].slug;
  accessState.editAddressOpen = false;
  accessState.addressDirty = false;
  accessState.addressError = "";
  accessState.copyStatusText = "";
  accessState.copyStatusTone = "ready";
  accessState.lastRedacted = false;
}

function clearAccessDom() {
  resetAccessCopyTimers();
  $("access-address-input").value = "";
  $("access-address-input").removeAttribute("aria-invalid");
  $("access-route-manual").value = "";
  $("access-route-select").replaceChildren();
  $("access-route-meta").replaceChildren();
  for (const id of [
    "access-root-value",
    "access-openai-value",
    "access-route-single",
    "access-control-origin",
    "access-cmd-preview",
    "access-cmd-apply",
    "access-cmd-restore",
    "access-copy-status",
    "access-address-error",
  ]) {
    const node = $(id);
    node.textContent = "";
    if (id === "access-copy-status" || id === "access-address-error") node.hidden = true;
  }
  for (const [id, , idleLabel] of ACCESS_COPY_CONTROLS) {
    const button = $(id);
    button.dataset.copyValue = "";
    setCopyButtonState(button, "idle", idleLabel);
  }
}

function setIconNotice(node, glyph, text) {
  if (!text) {
    node.replaceChildren();
    delete node.dataset.glyph;
    return;
  }
  if (node.dataset.glyph !== glyph) {
    node.dataset.glyph = glyph;
    node.replaceChildren(icon(glyph), el("span", null, text));
  } else {
    updateText(node.lastChild, text);
  }
}

function hideKeepingFocus(node, shouldHide, fallback = $("section-title")) {
  if (shouldHide && !node.hidden && node.contains(document.activeElement)) {
    fallback.focus({ preventScroll: true });
  }
  node.hidden = shouldHide;
}

function setCopyButtonState(button, state, idleLabel) {
  const glyph = state === "copied" ? "connected" : state === "error" ? "offline" : "copy";
  const label = state === "copied" ? "Copied" : state === "error" ? "Copy failed" : idleLabel;
  if (!button.firstChild || button.dataset.glyph !== glyph) {
    button.dataset.glyph = glyph;
    button.replaceChildren(icon(glyph), el("span", null, label));
  } else {
    updateText(button.lastChild, label);
  }
  button.dataset.copied = String(state === "copied");
  button.dataset.copyError = String(state === "error");
}

function syncCopyButton(button, value, idleLabel, disabled) {
  button.disabled = disabled;
  button.dataset.copyValue = value;
  if (disabled) {
    const timer = accessState.copyTimers.get(button);
    if (timer) {
      clearTimeout(timer);
      accessState.copyTimers.delete(button);
    }
    setCopyButtonState(button, "idle", idleLabel);
  } else if (button.dataset.copied !== "true" && button.dataset.copyError !== "true") {
    setCopyButtonState(button, "idle", idleLabel);
  }
}

async function copyAccessValue(text, description, button, idleLabel) {
  if (!text) return;
  let copied = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch { /* fall back to execCommand copy below */ }
  }
  if (!copied) {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    document.body.append(area);
    const active = document.activeElement;
    try {
      area.select();
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    } finally {
      area.remove();
      if (active instanceof HTMLElement) active.focus({ preventScroll: true });
    }
  }
  const previousTimer = accessState.copyTimers.get(button);
  if (previousTimer) clearTimeout(previousTimer);
  const status = $("access-copy-status");
  if (!copied) {
    setCopyButtonState(button, "error", idleLabel);
    accessState.copyStatusTone = "warning";
    accessState.copyStatusText = `Could not copy ${description} automatically. Select the value and copy it manually.`;
    status.dataset.tone = "warning";
    updateText(status, accessState.copyStatusText);
    status.hidden = false;
    accessState.copyTimers.set(button, setTimeout(() => {
      accessState.copyTimers.delete(button);
      setCopyButtonState(button, "idle", idleLabel);
    }, 2000));
    return;
  }
  setCopyButtonState(button, "copied", idleLabel);
  accessState.copyStatusTone = "ready";
  accessState.copyStatusText = `Copied ${description}.`;
  status.dataset.tone = "ready";
  updateText(status, accessState.copyStatusText, true);
  status.hidden = false;
  accessState.copyTimers.set(button, setTimeout(() => {
    accessState.copyTimers.delete(button);
    setCopyButtonState(button, "idle", idleLabel);
  }, 2000));
}

function accessAddressPromptText(access, baseStatus, controlOrigin) {
  if (baseStatus === "redacted") {
    return "Privacy Mode redacts the Gateway bind host. Enter the inference address reachable from your client to copy endpoints and CLI commands.";
  }
  if (baseStatus === "wildcard") {
    const bind = access.bind_host && access.bind_port ? `${access.bind_host}:${access.bind_port}` : "all interfaces";
    return `This Gateway binds ${bind}, so a client-facing address cannot be inferred. Enter the hostname or IP address your client can reach.`;
  }
  if (baseStatus === "remote_unknown") {
    return `Connected through remote Control Plane ${controlOrigin}. The inference endpoint is separate and cannot be inferred; enter the address reachable by your client.`;
  }
  if (baseStatus === "known") {
    return "Override the detected inference endpoint if clients reach this Gateway through a reverse proxy, tunnel, or different hostname.";
  }
  return "The Gateway did not report a reachable inference address. Enter the http:// or https:// address your client can reach.";
}

function renderAccessSection() {
  const active = view.section === "access" && view.last_sync_ms > 0;
  const content = $("access-content");
  if (!active) {
    if (!content.hidden) clearAccessDom();
    content.hidden = true;
    return;
  }
  content.hidden = false;

  const access = view.access ?? { loaded: false, redacted: false, has_accounts: false, endpoint_status: "unavailable", routes: [], route_count: 0 };
  if (access.redacted && !accessState.lastRedacted) {
    resetAccessState({ keepTool: true });
    $("access-address-input").value = "";
    $("access-route-manual").value = "";
  }
  accessState.lastRedacted = Boolean(access.redacted);

  const controlOrigin = session.origin || location.origin;
  const endpoint = resolveAccessEndpoint(access, controlOrigin, accessState.manualAddress);
  const configFailed = !access.loaded || readFailures.config;
  const stale = !synchronized && view.last_sync_ms > 0;

  const noticeParts = [];
  if (!access.loaded) {
    noticeParts.push("Gateway configuration could not be loaded. Retry reads to inspect the inference endpoint and configured Routes.");
  } else if (readFailures.config) {
    noticeParts.push("Gateway configuration could not be refreshed. Showing the last known client setup details.");
  }
  if (stale) noticeParts.push("Snapshot stale. Setup values reflect the last synchronized Gateway configuration.");
  if (access.redacted) {
    noticeParts.push("Privacy Mode active. Bind host and Route names are redacted until you enter values reachable by your client.");
  }
  const noticeText = noticeParts.join(" ");
  const retryBtn = $("access-retry");
  hideKeepingFocus(retryBtn, !configFailed || !session.token);
  $("access-notice").hidden = !noticeText;
  setIconNotice($("access-notice-text"), configFailed || stale ? "offline" : "lock", noticeText);

  const metaParts = [];
  if (endpoint.status === "manual") {
    metaParts.push("Custom address");
  } else if (endpoint.status === "known") {
    metaParts.push(access.tls_enabled
      ? "HTTPS · TLS enabled"
      : (endpoint.cleartextRemote ? "HTTP · non-loopback" : "HTTP · loopback"));
  } else if (access.loaded) {
    metaParts.push("Address required");
  } else {
    metaParts.push("Configuration unavailable");
  }
  if (access.loaded) {
    if (access.redacted && access.route_count > 0) metaParts.push(`${access.route_count} redacted ${access.route_count === 1 ? "Route" : "Routes"}`);
    else metaParts.push(`${access.route_count} ${access.route_count === 1 ? "Route" : "Routes"}`);
  }
  updateText($("access-endpoint-meta"), metaParts.join(" · "));

  const showAddressBox = access.loaded && (endpoint.needsManual || accessState.editAddressOpen);
  hideKeepingFocus($("access-address-box"), !showAddressBox);
  if (showAddressBox) {
    setIconNotice(
      $("access-address-prompt"),
      endpoint.needsManual ? "offline" : "access",
      accessAddressPromptText(access, endpoint.baseStatus, controlOrigin),
    );
    const addrInput = $("access-address-input");
    if (!accessState.addressDirty && document.activeElement !== addrInput && !accessState.addressError) {
      addrInput.value = accessState.manualAddress || endpoint.rootUrl || "";
    }
    addrInput.setAttribute("aria-invalid", String(Boolean(accessState.addressError)));
    setNotice("access-address-error", accessState.addressError);
    const clearBtn = $("access-address-clear");
    clearBtn.hidden = !accessState.manualAddress && !accessState.editAddressOpen;
    updateText(clearBtn, accessState.manualAddress && endpoint.baseStatus === "known" ? "Use Gateway address"
      : accessState.manualAddress ? "Clear address" : "Cancel");
  } else {
    setNotice("access-address-error", "");
  }

  const cleartextEl = $("access-cleartext-warning");
  cleartextEl.hidden = !endpoint.cleartextRemote;
  setIconNotice(
    cleartextEl,
    "offline",
    endpoint.cleartextRemote
      ? "This address uses plain http:// on a non-loopback host. arahkan connect refuses tokens over non-loopback http://; use https:// for remote Gateways."
      : "",
  );

  const hasEndpoint = Boolean(endpoint.rootUrl);
  updateText(
    $("access-root-value"),
    hasEndpoint ? endpoint.rootUrl
      : !access.loaded ? "Unavailable until Gateway configuration loads"
        : "Enter a client-reachable address above",
  );
  $("access-root-value").dataset.empty = String(!hasEndpoint);
  updateText(
    $("access-root-hint"),
    !access.loaded
      ? "Retry reads above to load the Gateway bind host and port."
      : endpoint.status === "manual"
        ? "Using your entered client-reachable address. Pass this URL to arahkan connect --base-url or Anthropic-compatible clients."
        : hasEndpoint
          ? "Root inference listener derived from Gateway configuration. Pass to arahkan connect --base-url or Anthropic-compatible clients."
          : "Inference endpoint could not be derived automatically from the current Gateway address.",
  );

  const editAddrBtn = $("access-edit-address");
  hideKeepingFocus(editAddrBtn, !access.loaded || endpoint.needsManual || accessState.editAddressOpen);
  updateText(editAddrBtn, accessState.manualAddress ? "Change address" : "Use custom address");

  const copyRootBtn = $("access-copy-root");
  // Keep one primary CTA per state: "Use address" owns primary styling while the address form is open.
  copyRootBtn.classList.toggle("primary", !showAddressBox);
  syncCopyButton(copyRootBtn, endpoint.rootUrl, "Copy endpoint", !hasEndpoint);

  updateText(
    $("access-openai-value"),
    hasEndpoint ? endpoint.openaiUrl
      : !access.loaded ? "Unavailable until Gateway configuration loads"
        : "Available once an inference address is set",
  );
  $("access-openai-value").dataset.empty = String(!hasEndpoint);
  syncCopyButton($("access-copy-openai"), endpoint.openaiUrl, "Copy /v1 URL", !hasEndpoint);

  updateText($("access-control-origin"), controlOrigin);

  // Route selection, redacted manual Route input, unavailable config, or empty-Route guidance
  const routes = access.routes ?? [];
  const routeSelect = $("access-route-select");
  const hasRoutes = routes.length > 0;
  const redactedWithRoutes = access.loaded && access.redacted && access.route_count > 0;
  const noRoutes = access.loaded && access.route_count === 0;
  const configUnavailable = !access.loaded;

  let chosenRoute = "";
  let chosenRouteObj = null;
  if (hasRoutes) {
    if (!routes.some((entry) => entry.name === accessState.selectedRoute)) {
      accessState.selectedRoute = routes[0].name;
    }
    chosenRoute = accessState.selectedRoute;
    chosenRouteObj = routes.find((entry) => entry.name === chosenRoute) ?? routes[0];
    reconcile(routeSelect, routes, (entry) => entry.name, (node, entry) => {
      if (!node) node = el("option");
      updateText(node, entry.name);
      if (node.value !== entry.name) node.value = entry.name;
      return node;
    });
    if (routeSelect.value !== chosenRoute) routeSelect.value = chosenRoute;
  } else if (redactedWithRoutes) {
    chosenRoute = accessState.manualRoute.trim();
  }

  hideKeepingFocus($("access-route-picker"), routes.length <= 1);
  $("access-route-single").hidden = routes.length !== 1;
  if (routes.length === 1) updateText($("access-route-single"), chosenRoute);

  hideKeepingFocus($("access-route-manual-wrap"), !redactedWithRoutes);
  if (redactedWithRoutes) {
    const manualInput = $("access-route-manual");
    if (document.activeElement !== manualInput && manualInput.value !== accessState.manualRoute) {
      manualInput.value = accessState.manualRoute;
    }
  }

  const routeMeta = $("access-route-meta");
  routeMeta.hidden = !chosenRouteObj && !redactedWithRoutes;
  if (chosenRouteObj) {
    const metaNodes = [];
    for (const providerId of chosenRouteObj.provider_ids ?? []) {
      const chip = el("span", "access-provider-chip");
      chip.append(providerMark(providerId), el("span", null, providerIdentity(providerId)?.[0] ?? providerId));
      metaNodes.push(chip);
    }
    const strategyLabel = ROUTE_STRATEGIES[chosenRouteObj.strategy]?.[0] ?? chosenRouteObj.strategy;
    const summaryParts = [strategyLabel];
    if (chosenRouteObj.target_count > 0) {
      summaryParts.push(`${chosenRouteObj.target_count} ${chosenRouteObj.target_count === 1 ? "Target" : "Targets"}`);
    }
    if (chosenRouteObj.tier_pool_count > 0) {
      summaryParts.push(`${chosenRouteObj.tier_pool_count} ${chosenRouteObj.tier_pool_count === 1 ? "Tier Pool" : "Tier Pools"}`);
    }
    metaNodes.push(el("span", "muted", summaryParts.join(" · ")));
    routeMeta.replaceChildren(...metaNodes);
  } else if (redactedWithRoutes) {
    routeMeta.replaceChildren(el(
      "span",
      "muted",
      `${access.route_count} configured ${access.route_count === 1 ? "Route is" : "Routes are"} hidden in Privacy Mode.`,
    ));
  }

  const showRouteEmpty = noRoutes || configUnavailable;
  $("access-route-empty").hidden = !showRouteEmpty;
  if (configUnavailable) {
    updateText($("access-route-empty-title"), "Gateway configuration unavailable");
    updateText(
      $("access-route-empty-body"),
      "Retry reads above to load configured Routes from the Gateway.",
    );
    $("access-link-providers").hidden = true;
    $("access-link-routes").hidden = true;
  } else if (noRoutes) {
    updateText(
      $("access-route-empty-title"),
      access.has_accounts ? "No Routes configured on this Gateway" : "No Upstream Accounts or Routes configured",
    );
    updateText(
      $("access-route-empty-body"),
      access.has_accounts
        ? "Clients send requests to a Route name. Add a [[routes]] entry in arahkan.toml referencing an Upstream Account or Tier Pool, then restart the Gateway."
        : "Add a Provider, an [[accounts]] entry, and a [[routes]] entry in arahkan.toml, then restart the Gateway before connecting a client.",
    );
    $("access-link-providers").hidden = access.has_accounts;
    $("access-link-routes").hidden = false;
  }

  hideKeepingFocus($("access-route-actions"), showRouteEmpty);
  syncCopyButton($("access-copy-route"), chosenRoute, "Copy Route", !chosenRoute);

  const statusEl = $("access-copy-status");
  statusEl.dataset.tone = accessState.copyStatusTone;
  statusEl.hidden = !accessState.copyStatusText;
  if (accessState.copyStatusText) updateText(statusEl, accessState.copyStatusText);

  // Terminal CLI setup commands
  const toolSelect = $("access-tool-select");
  if (!toolSelect.children.length) {
    for (const tool of CONNECT_TOOLS) {
      const opt = el("option", null, `${tool.name} (${tool.slug})`);
      opt.value = tool.slug;
      toolSelect.append(opt);
    }
  }
  if (toolSelect.value !== accessState.selectedTool) toolSelect.value = accessState.selectedTool;

  const cli = buildConnectCommands({
    toolSlug: accessState.selectedTool,
    route: chosenRoute,
    baseUrl: endpoint.rootUrl,
  });
  updateText(
    $("access-tool-note"),
    cli.tool.mode === "ui-only"
      ? `${cli.tool.targetHint} · prints UI steps and modifies no local files.`
      : `Target file: ${cli.tool.targetHint} · saves a backup before writing.`,
  );

  const blockedEl = $("access-cli-blocked");
  blockedEl.hidden = cli.ready;
  if (!cli.ready) {
    const blockedMsg = configUnavailable
      ? "Retry reads above to load Gateway configuration before generating --print-only and apply commands."
      : cli.missing === "both"
        ? (noRoutes
          ? "Configure a Route on this Gateway and enter a client-reachable address above to generate --print-only and apply commands."
          : "Enter a client-reachable inference address and Route name above to generate --print-only and apply commands.")
        : cli.missing === "address"
          ? "Enter a client-reachable inference address above to generate --print-only and apply commands."
          : (noRoutes
            ? "Configure at least one Route in arahkan.toml so arahkan connect has a --route value to target."
            : "Enter a known Route name above to generate --print-only and apply commands.");
    setIconNotice(blockedEl, "offline", blockedMsg);
  } else {
    setIconNotice(blockedEl, "offline", "");
  }

  hideKeepingFocus($("access-cmd-preview-row"), !cli.ready);
  hideKeepingFocus($("access-cmd-apply-row"), !cli.ready);
  if (cli.ready) {
    updateText($("access-cmd-preview"), cli.preview);
    syncCopyButton($("access-copy-preview"), cli.preview, "Copy preview", false);

    updateText($("access-cmd-apply"), cli.apply);
    updateText(
      $("access-cmd-apply-note"),
      cli.tool.mode === "ui-only"
        ? "Prints step-by-step Settings UI values for this tool without modifying any file on disk."
        : "Updates the tool configuration in place and stores a restore backup under Arahkan's backup directory.",
    );
    syncCopyButton($("access-copy-apply"), cli.apply, "Copy apply", false);
  }

  updateText(
    $("access-cmd-restore-label"),
    cli.ready ? "3. Restore previous configuration" : "Restore previous configuration",
  );
  updateText($("access-cmd-restore"), cli.restore);
  updateText(
    $("access-cmd-restore-note"),
    cli.tool.mode === "ui-only"
      ? "Prints instructions for disconnecting this tool in its Settings UI (no files were modified)."
      : "Restores the most recent backup (or removes a file created by connect). Do not combine --restore with --route, --base-url, or --print-only.",
  );
  syncCopyButton($("access-copy-restore"), cli.restore, "Copy restore", false);

  updateText($("access-cmd-list"), cli.list);
  syncCopyButton($("access-copy-list"), cli.list, "Copy list", false);
}

const syncTimeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

function renderGateway() {
  const metadata = view.gateway_panel.filter((row) => row.kind === "stat");
  reconcile($("gateway-panel"), metadata, (row) => row.label, (node, row) => {
    if (!node) {
      node = el("div");
      node.append(el("dt", null, row.label), el("dd", "datum"));
    }
    const sync = row.label === "Last sync" && view.last_sync_ms;
    const value = row.label === "Control Plane origin" ? session.origin || location.origin
      : row.label === "Connection" ? CONNECTION_STATUS[lastStatus][0]
      : sync ? syncTimeFormat.format(sync) : row.value;
    if (node.lastChild.textContent !== value) node.lastChild.textContent = value;
    if (sync) node.lastChild.title = new Date(sync).toLocaleString();
    else node.lastChild.removeAttribute("title");
    return node;
  });
  const needsPairing = !session.token;
  $("pair-help").hidden = !needsPairing;
  $("pair-form").hidden = !needsPairing;
  $("session-actions").hidden = needsPairing;
  $("session-help").hidden = needsPairing || view.section !== "settings";
  $("gateway-panel").hidden = false;
  $("origin-details").hidden = false;
  $("connection-stale").hidden = synchronized || !view.last_sync_ms;
  $("reconnect").hidden = needsPairing;
  $("lock").hidden = needsPairing;
  $("sign-out").hidden = needsPairing;

  const disabled = pairingStatus === "exchanging";
  $("pair-code").disabled = $("remember").disabled = $("pair-submit").disabled = disabled;
  $("pair-code").required = !retryCode;
  $("pair-code").setAttribute("aria-invalid", String(pairingStatus === "rejected"));
  $("pair-submit").lastChild.textContent = disabled ? "Pairing browser" : retryCode ? "Retry pairing" : "Pair browser";
  const notice = $("pair-notice");
  const [, glyph, message] = PAIRING_STATUS[pairingStatus] ?? [];
  if (notice.dataset.state !== pairingStatus) {
    notice.dataset.state = pairingStatus;
    notice.replaceChildren(...(message ? [icon(glyph), el("span", null, message)] : []));
  }
  notice.hidden = !needsPairing || !message;
}

async function runAction(action) {
  const parsed = parseRowAction(action);
  if (!parsed || (parsed.type === "enable_privacy_mode" && privacyPending)) return;
  if (parsed.type === "toggle_account") {
    if (pendingAccountToggles.has(parsed.id) || !synchronized) return;
    const ticket = session.ticket();
    pendingAccountToggles.set(parsed.id, { targetEnabled: parsed.enabled });
    accountErrors.delete(parsed.id);
    showFeedback("");
    render();
    try {
      await push(parsed);
    } finally {
      if (session.isCurrent(ticket) && pendingAccountToggles.has(parsed.id)) {
        pendingAccountToggles.delete(parsed.id);
        render();
      }
    }
    return;
  }
  showFeedback("");
  if (parsed.type === "lock" || parsed.type === "sign_out") {
    await push({ type: parsed.type });
    return;
  }
  if (synchronized) await push(parsed);
}

function renderNavigation() {
  reconcile($("nav-links"), view.nav, (item) => item.id, (node, item) => {
    if (!node) {
      node = el("a");
      node.href = "#" + item.id;
      node.append(icon(item.id), el("span", null, SECTION_LABELS[item.id]));
    }
    if (item.active) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
    return node;
  });
}

async function selectSection(focus = false) {
  const id = location.hash.startsWith("#routes/") ? "routes" : location.hash.slice(1);
  const section = view.nav.find((item) => item.id === id)?.id ?? "overview";
  if (section !== view.section) {
    if (view.section === "access") {
      accessState.copyStatusText = "";
      accessState.copyStatusTone = "ready";
      accessState.editAddressOpen = false;
      accessState.addressDirty = false;
      accessState.addressError = "";
    }
    await push({ type: "select_section", id: section });
  } else if (section === "routes") renderRoutesSection();
  if (focus) {
    $("section-title").focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function renderProviders() {
  const ids = [...new Set(view.provider_ids)];
  $("provider-summary").hidden = !ids.length;
  reconcile($("provider-list"), ids, (id) => id, (node, id) => {
    if (node) return node;
    const name = id === "redacted" ? "Provider identities redacted"
      : providerIdentity(id)?.[0] ?? id;
    node = el("li");
    node.append(providerMark(id), el("span", null, name));
    return node;
  });
}

function render() {
  if (!view) return;
  const dashboard = Boolean(session.token || view.last_sync_ms);
  const origin = session.origin || location.origin;
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname);
  const gateway = local ? "Local Gateway" : new URL(origin).host;
  const status = synchronized ? "live"
    : session.token && view.connection === "reconnecting" ? "reconnecting"
    : view.last_sync_ms && session.token ? "stale"
    : session.token ? (gatewayUnavailable ? "unreachable" : "loading")
    : pairingStatus;
  if (status !== lastStatus) {
    lastStatus = status;
    const [label, glyph, detail] = CONNECTION_STATUS[status];
    const connection = $("connection");
    connection.dataset.state = status;
    connection.replaceChildren(icon(glyph), el("span", null, label));
    if (!dashboard && detail) connection.setAttribute("aria-label", label + ". " + detail);
    else connection.removeAttribute("aria-label");
    animateValue(connection);
  }
  const stamp = $("last-sync");
  stamp.hidden = !view.last_sync_ms;
  if (view.last_sync_ms) {
    const sync = syncTimeFormat.format(view.last_sync_ms);
    stamp.dateTime = new Date(view.last_sync_ms).toISOString();
    if (stamp.textContent !== `Last sync ${sync}`) stamp.textContent = `Last sync ${sync}`;
  }
  $("shell").dataset.mode = dashboard ? "dashboard" : "pairing";
  $("shell").dataset.section = view.section;
  $("sidebar").hidden = !dashboard;
  $("dashboard-content").hidden = !dashboard;
  const context = dashboard ? gateway : "";
  if ($("header-origin").textContent !== context) $("header-origin").textContent = context;
  $("page-context").hidden = !dashboard;
  if ($("page-context").textContent !== gateway) $("page-context").textContent = gateway;
  const title = dashboard ? view.title : "Pair this browser";
  if ($("section-title").textContent !== title) $("section-title").textContent = title;
  const description = dashboard ? SECTION_DESCRIPTIONS[view.section] : "";
  if ($("section-description").textContent !== description) $("section-description").textContent = description;
  const settings = dashboard && view.section === "settings";
  const workspace = $("workspace");
  const panel = $("panel-title").parentElement;
  if (settings && workspace.firstElementChild !== panel) workspace.prepend(panel);
  if (!settings && workspace.lastElementChild !== panel) workspace.append(panel);
  $("appearance").hidden = !settings;
  if (!dashboard) {
    $("overview-profile").replaceChildren();
    $("overview-routes").textContent = "";
    $("overview-privacy").textContent = "";
  }
  if (view.section !== lastSection || !dashboard) {
    lastSection = view.section;
    $("rows").replaceChildren();
    renderNavigation();
  }
  setNotice("banner", errorMessage);
  renderOverview();
  renderProvidersSection();
  renderRoutesSection();
  renderUsageSection();
  renderAccessSection();
  $("rows").hidden = ["overview", "providers", "routes", "usage", "access"].some((id) => !$(id + "-content").hidden);
  if (dashboard && !$("rows").hidden) renderContent();
  renderProviders();
  renderGateway();
}

// ---------- Boot ----------

function takePairingLink() {
  const link = readPairingLink(location.hash, Object.keys(SECTION_LABELS));
  if (!link) return null;
  history.replaceState(null, "", location.pathname + location.search + link.destination);
  // Pairing links are same-origin and supersede any remembered session.
  session.lock();
  resetConnection();
  session.origin = "";
  sessionStorage.removeItem(ORIGIN_KEY);
  resetPairing("idle");
  return link;
}

function clearOriginError() {
  $("gateway-origin").removeAttribute("aria-invalid");
  setNotice("origin-error", "");
}

async function boot() {
  const link = takePairingLink();

  initTheme();
  $("attention-title").prepend(icon("offline"));
  $("quota-title").prepend(icon("quota"));
  $("usage-budgets-title").prepend(icon("budget"));
  $("usage-windows-title").prepend(icon("quota"));
  $("access-endpoint-title").prepend(icon("access"));
  $("access-cli-title").prepend(icon("terminal"));
  $("access-permissions-title").prepend(icon("lock"));
  $("access-retry").prepend(icon("retry"));
  $("access-retry").addEventListener("click", reconnectNow);
  $("access-edit-address").addEventListener("click", () => {
    accessState.editAddressOpen = true;
    accessState.addressDirty = false;
    accessState.addressError = "";
    renderAccessSection();
    $("access-address-input").focus();
  });
  $("access-address-input").addEventListener("input", () => {
    accessState.addressDirty = true;
    if (!accessState.addressError) return;
    accessState.addressError = "";
    setNotice("access-address-error", "");
    $("access-address-input").removeAttribute("aria-invalid");
  });
  $("access-address-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const raw = $("access-address-input").value;
    const normalized = normalizeInferenceAddress(raw);
    if (!normalized.ok) {
      accessState.addressError = normalized.error;
      renderAccessSection();
      $("access-address-input").focus();
      return;
    }
    accessState.manualAddress = normalized.rootUrl;
    accessState.editAddressOpen = false;
    accessState.addressDirty = false;
    accessState.addressError = "";
    accessState.copyStatusTone = "ready";
    accessState.copyStatusText = `Inference endpoint set to ${normalized.rootUrl}.`;
    renderAccessSection();
    $("access-copy-root").focus();
  });
  $("access-address-clear").addEventListener("click", () => {
    accessState.manualAddress = "";
    accessState.editAddressOpen = false;
    accessState.addressDirty = false;
    accessState.addressError = "";
    accessState.copyStatusText = "";
    accessState.copyStatusTone = "ready";
    $("access-address-input").value = "";
    renderAccessSection();
    if (!$("access-address-box").hidden) $("access-address-input").focus();
    else if (!$("access-edit-address").hidden) $("access-edit-address").focus();
    else $("section-title").focus();
  });
  $("access-route-select").addEventListener("change", ({ target }) => {
    accessState.selectedRoute = target.value;
    renderAccessSection();
  });
  $("access-route-manual").addEventListener("input", ({ target }) => {
    accessState.manualRoute = target.value;
    renderAccessSection();
  });
  $("access-tool-select").addEventListener("change", ({ target }) => {
    accessState.selectedTool = target.value;
    renderAccessSection();
  });
  for (const [id, description, idleLabel] of ACCESS_COPY_CONTROLS) {
    const button = $(id);
    setCopyButtonState(button, "idle", idleLabel);
    button.addEventListener("click", () => {
      if (button.disabled) return;
      const value = button.dataset.copyValue || "";
      const detail = id === "access-copy-route" && value ? `Route name ${value}` : description;
      copyAccessValue(value, detail, button, idleLabel);
    });
  }
  $("route-profile-title").prepend(icon("switch_profile"));
  $("route-chain-title").prepend(icon("routes"));
  $("routes-retry").prepend(icon("retry"));
  $("routes-retry").addEventListener("click", reconnectNow);
  updateRouteGraph = createRouteGraph($("route-graph"), () => routeActivityClock
    ? routeActivityClock.gatewayMs + performance.now() - routeActivityClock.startedAt
    : Date.now());
  $("route-select").addEventListener("change", ({ target }) => {
    if (!target.value || target.value === location.hash) return;
    history.pushState(null, "", target.value);
    renderRoutesSection();
  });
  $("route-profile-select").addEventListener("change", ({ target }) => {
    profileDraft = target.value;
    renderRouteProfile(view.routes);
  });
  const applyProfile = $("route-profile-submit");
  applyProfile.replaceChildren(icon("switch_profile"), el("span", null, "Apply"));
  $("route-profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (applyProfile.getAttribute("aria-disabled") === "true") return;
    const ticket = session.ticket();
    pendingProfile = true;
    showFeedback("");
    renderRouteProfile(view.routes);
    try {
      await push({ type: "switch_profile", profile: $("route-profile-select").value });
    } finally {
      if (session.isCurrent(ticket)) {
        pendingProfile = false;
        render();
      }
    }
  });
  $("overview-retry").prepend(icon("retry"));
  $("overview-retry").addEventListener("click", reconnectNow);
  $("providers-retry").prepend(icon("retry"));
  $("providers-retry").addEventListener("click", reconnectNow);
  $("usage-budget-retry").replaceChildren(icon("retry"), el("span", null, "Retry budget read"));
  $("usage-budget-retry").addEventListener("click", (event) => {
    if (event.currentTarget.getAttribute("aria-disabled") === "true") return;
    retryUsageRead("budgets");
  });
  $("usage-snapshot-retry").replaceChildren(icon("retry"), el("span", null, "Retry snapshot read"));
  $("usage-snapshot-retry").addEventListener("click", (event) => {
    if (event.currentTarget.getAttribute("aria-disabled") === "true") return;
    retryUsageRead("snapshot");
  });
  $("provider-groups").addEventListener("focusout", () => {
    queueMicrotask(() => {
      if (view.section === "providers" && !$("provider-groups").contains(document.activeElement)) {
        renderProvidersSection();
      }
    });
  });
  $("attention").addEventListener("focusout", () => {
    queueMicrotask(() => {
      if (view.section === "overview" && !$("attention").contains(document.activeElement)) renderOverview();
    });
  });
  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    $("section-title").focus();
  });
  const reconnect = actionButton("Retry connection", "retry", () => { showFeedback(""); reconnectNow(); });
  reconnect.id = "reconnect";
  const signOut = actionButton("Sign out", "sign_out", () => runAction("sign_out"));
  signOut.id = "sign-out";
  const lockButton = actionButton("Lock", "lock", () => runAction("lock"));
  lockButton.id = "lock";
  $("session-actions").append(reconnect, lockButton, signOut);
  const submit = actionButton("Pair browser", "lock");
  submit.id = "pair-submit";
  submit.type = "submit";
  submit.className = "primary";
  $("pair-form").querySelector("button").replaceWith(submit);
  $("gateway-origin").value = session.origin;
  await instantiate();
  if (!link && session.restore(session.origin)) $("remember").checked = true;
  await push({ type: "set_origin", origin: session.origin });
  await selectSection();
  $("pair-code").addEventListener("input", () => {
    if (!retryCode) return;
    retryCode = "";
    renderGateway();
  });
  $("pair-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    showFeedback("");
    const code = $("pair-code").value.trim() || retryCode;
    $("pair-code").value = "";
    await exchangePairingCode(code, true);
  });
  $("gateway-origin").addEventListener("input", clearOriginError);
  $("origin-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    showFeedback("");
    clearOriginError();
    const input = $("gateway-origin");
    const entered = input.value.trim().replace(/\/$/, "");
    if (!isAllowedGatewayOrigin(entered)) {
      input.setAttribute("aria-invalid", "true");
      setNotice("origin-error", "Use an HTTPS origin or a loopback HTTP origin (localhost, 127.0.0.1, or [::1]).");
      input.focus();
      return;
    }
    const normalized = entered ? new URL(entered).origin : "";
    const origin = normalized === location.origin ? "" : normalized;
    if (session.switchOrigin(origin)) {
      resetConnection();
      resetPairing("idle");
      if (origin) sessionStorage.setItem(ORIGIN_KEY, origin);
      else sessionStorage.removeItem(ORIGIN_KEY);
      const ticket = session.ticket();
      await push({ type: "set_origin", origin });
      if (!session.isCurrent(ticket)) return;
      showFeedback("Control Plane origin changed. Pair with this Gateway to continue.");
      $("origin-details").open = false;
      $("pair-code").focus();
    } else {
      $("origin-details").open = false;
      $("origin-details").querySelector("summary").focus();
    }
    input.value = origin;
  });
  $("app").addEventListener("click", followSectionLink);
  $("nav-links").addEventListener("click", followSectionLink);
  window.addEventListener("hashchange", async () => {
    const nextLink = takePairingLink();
    if (nextLink) {
      showFeedback("");
      $("gateway-origin").value = "";
      clearOriginError();
      const ticket = session.ticket();
      await push({ type: "set_origin", origin: session.origin });
      if (!session.isCurrent(ticket)) return;
      await selectSection();
      if (session.isCurrent(ticket)) await exchangePairingCode(nextLink.code, true);
      return;
    }
    if (location.hash !== "#section-title") selectSection();
  });
  window.addEventListener("online", reconnectNow);
  window.addEventListener("offline", () => {
    if (!session.token) return;
    resetConnection();
    gatewayUnavailable = true;
    push({ type: "connection", state: "disconnected_stale" });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !eventsConnection.active) reconnectNow();
  });
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => push({ type: "render" }), 150);
  });
  setInterval(async () => {
    const now = Date.now();
    updateUsageCountdowns();
    if (session.token && lastFrameAt && now - lastFrameAt > STALE_AFTER_MS) {
      synchronized = false;
      await push({ type: "tick", now_ms: now });
      if (session.token && eventsConnection.active && now - lastStaleRestartAt > STALE_AFTER_MS) {
        lastStaleRestartAt = now;
        eventsConnection.restart(runEvents);
      }
    }
  }, 5_000);

  if (link) await exchangePairingCode(link.code, true);
  else connectEvents();
}

function followSectionLink(event) {
  const link = event.target.closest('a[href^="#"]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (location.hash !== link.hash) history.pushState(null, "", link.hash);
  selectSection(true);
}

boot().catch((error) => {
  $("panel-title").textContent = "Dashboard unavailable";
  $("pair-help").textContent = "Reload to try starting the Dashboard again.";
  $("connection").textContent = "Startup failed";
  showBanner("Dashboard failed to start: " + error.message);
});
