// Arahkan Dashboard host. Thin zero-dependency ESM shell around the
// zero-import surface.wasm: the WASM module owns the Dashboard reducer and
// view tree (pkg/ui-shared), this host owns networking, token custody, SSE,
// and pixels. State JSON stays opaque here so a WASM trap can be recovered
// by re-instantiating the module from the cached state without dropping SSE.

import {
  SessionCustody,
  SseConnection,
  isAllowedGatewayOrigin,
  parseRowAction,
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
let loadingGateway = false;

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

async function push(event) {
  const ticket = session.ticket();
  let reply;
  try {
    reply = callBridge("push_gateway_event", { state, width: window.innerWidth, event });
  } catch (error) {
    if (!(await recoverFromTrap(error))) return;
    if (!session.isCurrent(ticket)) return;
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

async function executeCommand(command) {
  if (command.kind === "lock") return lock(false);
  if (command.kind === "sign_out") return lock(true);
  if (!session.token) return;
  const ticket = session.ticket();
  const messages = {
    switch_profile: ["switch the Route Profile", "Route Profile switched."],
    toggle_account: ["change the Upstream Account", "Upstream Account updated."],
    submit_credential: ["save the credential", "Credential saved."],
    enable_privacy_mode: ["enable Privacy Mode", "Privacy Mode enabled."],
  };
  const [action, success] = messages[command.kind] ?? ["apply the change", "Change saved."];
  try {
    const response = await api(command.path, {
      method: command.method,
      body: command.body || undefined,
    });
    if (!session.isCurrent(ticket)) return;
    if (!response.ok) {
      showBanner(`Could not ${action}. The Gateway returned HTTP ${response.status}.`);
      return;
    }
    await refreshState();
    if (session.isCurrent(ticket)) showFeedback(success);
  } catch {
    if (session.isCurrent(ticket)) showBanner("The Gateway connection dropped before confirming the change.");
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

async function refreshState() {
  if (!session.token) return;
  const ticket = session.ticket();
  const now = Date.now();
  const [snapshot, config, profile] = await Promise.all([
    api("/api/v1/snapshot").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    api("/api/v1/config").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    api("/api/v1/profile").then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  if (!session.isCurrent(ticket)) return;
  // Apply the snapshot before the other envelopes advance the shared sequence.
  if (snapshot) await push({ type: "snapshot", snapshot, now_ms: now });
  if (!session.isCurrent(ticket)) return;
  if (config) await push({ type: "config", config, now_ms: now });
  if (!session.isCurrent(ticket)) return;
  if (profile) await push({ type: "profile", profile_response: profile });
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
  loadingGateway = !view?.last_sync_ms;
  const connection = loadingGateway ? "connecting" : "reconnecting";
  await push({ type: "connection", state: connection, now_ms: Date.now() });
  if (signal.aborted || !session.isCurrent(ticket)) return;
  try {
    const headers = { Authorization: `Bearer ${ticket.token}` };
    if (lastEventId) headers["Last-Event-ID"] = lastEventId;
    const response = await fetch(`${ticket.origin}/api/v1/events`, {
      headers,
      signal,
    });
    if (signal.aborted || !session.isCurrent(ticket)) return;
    if (response.status === 401) {
      await lock(true);
      showBanner("Session expired. Pair this browser again.");
      return;
    }
    if (!response.ok || !response.body) throw new Error(`events: HTTP ${response.status}`);
    backoffMs = BACKOFF_MIN_MS;
    lastFrameAt = Date.now();
    lastStaleRestartAt = 0;
    await push({ type: "connection", state: "connected", now_ms: Date.now() });
    await refreshState();
    if (signal.aborted || !session.isCurrent(ticket)) return;
    loadingGateway = false;
    render();
    const reader = response.body.getReader();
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
        await handleFrame(frame, ticket);
      }
    }
    throw new Error("event stream closed");
  } catch (error) {
    if (signal.aborted || !session.isCurrent(ticket)) return;
    loadingGateway = false;
    await push({ type: "connection", state: "reconnecting", now_ms: Date.now() });
    if (session.isCurrent(ticket)) scheduleReconnect();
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

async function handleFrame(frame, ticket) {
  if (!session.isCurrent(ticket)) return;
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
        await push({ type: "snapshot", snapshot: parsed, now_ms: now });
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
          await push({ type: "snapshot", snapshot: parsed, now_ms: now });
          appliedSnapshot = true;
        }
      } catch { /* fall through to refreshState */ }
    }
    if (!appliedSnapshot && seq > 0 && session.isCurrent(ticket)) {
      await push({ type: "gateway_event", seq, kind: event, now_ms: now });
    }
    if (session.isCurrent(ticket)) await refreshState();
    return;
  }
  if (seq > 0) await push({ type: "gateway_event", seq, kind: event, now_ms: now });
  if (event === "account.changed" && session.isCurrent(ticket)) {
    await refreshState();
  }
}

// ---------- Pairing, lock, sign out ----------

async function exchangePairingCode(code) {
  const origin = session.origin;
  if (!isAllowedGatewayOrigin(origin)) {
    throw new Error("Disallowed Gateway origin");
  }
  const generation = session.generation;
  const response = await fetch(`${origin}/api/v1/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!response.ok) throw new Error(`pairing exchange: HTTP ${response.status}`);
  const sessionReply = await response.json();
  // A lock or origin switch during the exchange invalidates it; the
  // new token must not resurrect a session the user just closed.
  if (generation !== session.generation || origin !== session.origin) return;
  session.adopt(sessionReply.access_token, origin, $("remember").checked);
  await push({ type: "set_origin", origin: session.origin });
  connectEvents();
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
      headers: { Authorization: `Bearer ${revokeToken}` },
      signal: controller.signal,
    })
      .catch(() => null)
      .finally(() => clearTimeout(timer));
  }
  // Always clears the remembered token, even when none is held in
  // memory, and invalidates every in-flight request from this session.
  session.lock();
  loadingGateway = false;
  lastEventId = null;
  lastFrameAt = 0;
  lastStaleRestartAt = 0;
  eventsConnection.stop();
  const lockedTicket = session.ticket();
  if (view?.connection !== "locked") {
    await push({ type: "lock" });
  }
  if (logout) {
    const response = await logout;
    if (session.isCurrent(lockedTicket)) {
      if (response && (response.status === 204 || response.ok)) {
        showFeedback("Signed out. Session revoked on the Gateway.");
      } else {
        showBanner("Signed out locally, but the Gateway could not confirm session revocation.");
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
  settings: "M4 8h6m4 0h6M4 16h10m4 0h2M10 5v6M14 13v6",
  connected: "M12 8v8 M8 12h8 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  waiting: "M12 7v5l3 2 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  offline: "M12 7v6 M12 17h.01 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  lock: "M6 10h12v10H6z M8 10V7a4 4 0 0 1 8 0v3",
  sign_out: "M11 4H5v16h6 M10 12h10 M16 8l4 4-4 4",
  retry: "M19 9a7.5 7.5 0 1 0 .5 5 M19 4v5h-5",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  moon: "M19.8 14.2A8 8 0 0 1 9.8 4.2 8 8 0 1 0 19.8 14.2Z",
  toggle_account: "M4 9h16v6H4z M8 12h.01",
  switch_profile: "M4 8h15m-4-4 4 4-4 4 M20 16H5m4-4-4 4 4 4",
  save: "M5 4h12l2 2v14H5z M8 4v5h8V4 M8 20v-6h8v6",
};
const SECTION_DESCRIPTIONS = {
  overview: "Routing configuration and upstream quota.",
  providers: "Upstream endpoints, account access, and credentials.",
  routes: "Switch the active Route Profile or inspect configured Routes.",
  usage: "Observed Quota Windows and budget warnings.",
  settings: "Gateway defaults, privacy, and network access.",
};
const GROUPS = {
  overview: [["Upstream quota", ["meter", "alert", "empty"]]],
  providers: [["Providers", ["provider"]], ["Upstream Accounts", ["account", "credential_form", "note"]]],
  routes: [["Route Profiles", ["profile"]], ["Routes", ["route", "empty", "note"]]],
  usage: [["Budget", ["stat", "alert", "note"]], ["Quota Windows", ["meter", "empty"]]],
  settings: [["Gateway configuration", ["stat", "empty", "note"]]],
};
const STATUS = {
  locked: ["Locked", "lock"],
  connecting: ["Connecting", "waiting"],
  connected: ["Connected", "connected"],
  reconnecting: ["Reconnecting", "waiting"],
  disconnected_stale: ["Disconnected", "offline"],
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
let lastConnection;
let errorMessage = "";

function applyTheme() {
  const theme = document.documentElement.dataset.theme;
  const dark = theme ? theme === "dark" : systemTheme.matches;
  $("theme-toggle").setAttribute("aria-pressed", String(dark));
  $("theme-toggle").replaceChildren(icon(dark ? "moon" : "sun"), el("span", null, "Dark mode"));
}

function initTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") document.documentElement.dataset.theme = saved;
  } catch { /* The toggle still works when storage is unavailable. */ }
  applyTheme();
  systemTheme.addEventListener("change", applyTheme);
  $("theme-toggle").addEventListener("click", () => {
    const theme = $("theme-toggle").getAttribute("aria-pressed") === "true" ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* Use the theme for this page. */ }
    applyTheme();
  });
}

function setNotice(id, text) {
  const node = $(id);
  if (node.textContent !== text) node.textContent = text;
  node.hidden = !text;
}

function showBanner(text) {
  errorMessage = text;
  setNotice("banner", text || view?.banner || "");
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
    if (view.read_only || input.disabled) return;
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
    if (kind === "credential_form") {
      node.append(credentialForm(row));
    } else {
      const description = el("div");
      description.append(el("div", "entry-name", row.label), el("div", "entry-detail"));
      const end = el("div", "entry-end");
      end.append(el("span", "datum"));
      node.append(description, end);
      if (kind === "meter") {
        const meter = document.createElement("meter");
        meter.max = 100;
        meter.setAttribute("aria-label", "Quota remaining for " + row.label);
        node.append(meter);
      }
    }
  }
  if (kind === "credential_form") {
    const input = node.querySelector("input");
    input.id = "credential-" + index;
    node.querySelector("label").htmlFor = input.id;
    if (!row.enabled) input.value = "";
    input.disabled = node.querySelector("button").disabled = !row.enabled;
    return node;
  }
  const value = node.querySelector(".datum");
  if (value.textContent !== row.value) {
    if (node.isConnected) animateValue(node);
    value.textContent = row.value;
  }
  value.hidden = !row.value;
  const detail = node.querySelector(".entry-detail");
  if (detail.textContent !== row.detail) detail.textContent = row.detail;
  detail.hidden = !row.detail;
  const meter = node.querySelector("meter");
  if (meter) meter.value = row.percent;
  const end = node.querySelector(".entry-end");
  let button = end.querySelector("button");
  if (!row.action) {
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
      : row.action === "enable_privacy_mode" ? "Enable"
      : row.action.endsWith(":true") ? "Enable" : "Disable";
    if (button.lastChild.textContent !== label) button.lastChild.textContent = label;
    button.setAttribute("aria-label", label + " " + row.label);
    button.dataset.action = row.action;
    button.disabled = !row.enabled;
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
  const locked = view.connection === "locked";
  const loading = loadingGateway;
  rows.setAttribute("aria-busy", String(loading));
  if (locked || loading) {
    const mode = locked ? "locked" : "loading";
    if (rows.firstElementChild?.dataset.mode === mode) return;
    let status;
    if (locked) {
      status = emptyState("Pair this browser",
        "Run arahkan ui on the Gateway, or enter a code from arahkan pair.", "lock");
    } else {
      status = el("div", "loading");
      status.setAttribute("role", "status");
      const skeleton = el("div", "skeleton");
      skeleton.setAttribute("aria-hidden", "true");
      skeleton.append(el("span"), el("span"));
      status.append(el("p", null, "Loading Gateway data"), skeleton);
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

function renderSummary() {
  const host = $("summary");
  const overview = view.section === "overview" && view.connection !== "locked" && !loadingGateway;
  const rows = overview ? view.rows.filter((row) => row.kind === "inventory" || row.kind === "stat") : [];
  host.hidden = !rows.length;
  if (!rows.length) {
    host.replaceChildren();
    return;
  }
  if (!host.firstChild) host.append(el("dl", "summary"));
  reconcile(host.firstChild, rows, (row) => row.label, (node, row) => {
    if (!node) {
      node = el("div", row.kind === "stat" ? "featured" : null);
      node.append(el("dt", null, row.label), el("dd", "datum", row.value));
    } else if (node.lastChild.textContent !== row.value) {
      node.lastChild.textContent = row.value;
      animateValue(node.lastChild);
    }
    return node;
  });
}

const syncTimeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

function renderGateway() {
  const metadata = view.gateway_panel.filter((row) => row.kind === "stat" && row.label !== "Connection");
  reconcile($("gateway-panel"), metadata, (row) => row.label, (node, row) => {
    if (!node) {
      node = el("div");
      node.append(el("dt", null, row.label), el("dd", "datum"));
    }
    const sync = row.label === "Last sync" && view.last_sync_ms;
    const value = sync ? syncTimeFormat.format(sync) : row.value;
    if (node.lastChild.textContent !== value) node.lastChild.textContent = value;
    if (sync) node.lastChild.title = new Date(sync).toLocaleString();
    else node.lastChild.removeAttribute("title");
    return node;
  });
  const locked = view.connection === "locked";
  $("pair-form").hidden = !locked;
  $("session-actions").hidden = locked;
}

async function runAction(action) {
  showFeedback("");
  const parsed = parseRowAction(action);
  if (!parsed) return;
  if (parsed.type === "lock" || parsed.type === "sign_out") {
    await push({ type: parsed.type });
    $("pair-code").focus();
    return;
  }
  await push(parsed);
}

function renderNavigation() {
  reconcile($("nav-links"), view.nav, (item) => item.id, (node, item) => {
    if (!node) {
      node = el("a");
      node.href = "#" + item.id;
      node.append(icon(item.id), el("span", null, item.id));
      node.setAttribute("aria-label", item.title);
      node.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (location.hash !== node.hash) history.pushState(null, "", node.hash);
        selectSection(true);
      });
    }
    if (item.active) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
    return node;
  });
}

async function selectSection(focus = false) {
  const id = location.hash.slice(1);
  const section = view.nav.find((item) => item.id === id)?.id ?? "overview";
  if (section !== view.section) await push({ type: "select_section", id: section });
  if (focus) {
    $("section-title").focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function render() {
  if (!view) return;
  if (view.connection !== lastConnection) {
    lastConnection = view.connection;
    const [label, glyph] = STATUS[view.connection];
    $("connection").dataset.state = view.connection;
    $("connection").replaceChildren(icon(glyph), el("span", null, label));
    $("app").dataset.connection = view.connection;
  }
  if (view.section !== lastSection) {
    lastSection = view.section;
    $("section-title").textContent = view.title;
    $("section-description").textContent = SECTION_DESCRIPTIONS[view.section];
    $("rows").replaceChildren();
    $("rows").classList.remove("section-enter");
    requestAnimationFrame(() => $("rows").classList.add("section-enter"));
    renderNavigation();
  }
  setNotice("banner", errorMessage || view.banner);
  renderSummary();
  renderContent();
  renderGateway();
}

// ---------- Boot ----------

async function boot() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const hasPairFragment = fragment.has("pair");
  const pairCode = fragment.get("pair");
  if (hasPairFragment) {
    // Same-origin pairing always binds to this page's Gateway and clears
    // any previously remembered session so a failed attempt cannot leave
    // stale authority behind for auto-restore on reload.
    session.lock();
    session.origin = "";
    sessionStorage.removeItem(ORIGIN_KEY);
    history.replaceState(null, "", location.pathname + location.search);
  }

  initTheme();
  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    $("section-title").focus();
  });
  $("session-actions").append(
    actionButton("Reconnect", "retry", () => { showFeedback(""); reconnectNow(); }),
    actionButton("Lock", "lock", () => runAction("lock")),
    actionButton("Sign out", "sign_out", () => runAction("sign_out")),
  );
  $("gateway-origin").value = session.origin;
  await instantiate();
  await push({ type: "set_origin", origin: session.origin });
  await selectSection();

  if (hasPairFragment) {
    if (pairCode) {
      try {
        await exchangePairingCode(pairCode);
      } catch {
        showBanner("That pairing code was rejected or expired. Run arahkan pair for a new code.");
      }
    } else {
      showBanner("That pairing code was rejected or expired. Run arahkan pair for a new code.");
    }
  } else if (session.restore(session.origin)) {
    $("remember").checked = true;
    connectEvents();
  }

  $("pair-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    showFeedback("");
    const code = $("pair-code").value.trim();
    $("pair-code").value = "";
    if (!code) return;
    const button = $("pair-form").querySelector("button");
    button.disabled = true;
    try {
      await exchangePairingCode(code);
    } catch {
      showBanner("That pairing code was rejected or expired. Run arahkan pair for a new code.");
    } finally {
      button.disabled = false;
    }
  });
  $("origin-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    showFeedback("");
    const origin = $("gateway-origin").value.trim().replace(/\/$/, "");
    if (!isAllowedGatewayOrigin(origin)) {
      showBanner("Gateway origin must use HTTPS or a loopback HTTP address (127.0.0.1, localhost, or [::1]).");
      return;
    }
    // Switching origin locks the previous session first, remembered
    // token included, so it is never sent to the new Gateway.
    if (session.switchOrigin(origin)) {
      eventsConnection.stop();
      lastEventId = null;
      lastFrameAt = 0;
      lastStaleRestartAt = 0;
      loadingGateway = false;
      if (view?.connection !== "locked") await push({ type: "lock" });
    }
    if (session.origin) sessionStorage.setItem(ORIGIN_KEY, session.origin);
    else sessionStorage.removeItem(ORIGIN_KEY);
    await push({ type: "set_origin", origin: session.origin });
    $("origin-details").open = false;
    $("origin-details").querySelector("summary").focus();
    showFeedback("Gateway origin updated.");
  });
  window.addEventListener("hashchange", () => {
    if (location.hash !== "#section-title") selectSection();
  });
  window.addEventListener("online", reconnectNow);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") reconnectNow();
  });
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => push({ type: "render" }), 150);
  });
  setInterval(async () => {
    const now = Date.now();
    if (session.token && lastFrameAt && now - lastFrameAt > STALE_AFTER_MS) {
      await push({ type: "tick", now_ms: now });
      if (session.token && eventsConnection.active && now - lastStaleRestartAt > STALE_AFTER_MS) {
        lastStaleRestartAt = now;
        eventsConnection.restart(runEvents);
      }
    }
  }, 5_000);
}

boot().catch((error) => {
  $("rows").replaceChildren();
  $("rows").setAttribute("aria-busy", "false");
  showBanner("Dashboard failed to start: " + error.message);
});
