// Arahkan Dashboard host. Thin zero-dependency ESM shell around the
// zero-import surface.wasm: the WASM module owns the Dashboard reducer and
// view tree (pkg/ui-shared), this host owns networking, token custody, SSE,
// and pixels. State JSON stays opaque here so a WASM trap can be recovered
// by re-instantiating the module from the cached state without dropping SSE.

export const ABI_VERSION = 1;

const STALE_AFTER_MS = 35_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const TRAP_LIMIT = 3;
const TRAP_WINDOW_MS = 60_000;
const SESSION_KEY = "arahkan.session";
const ORIGIN_KEY = "arahkan.gateway_origin";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let wasm = null; // { instance, exports }
let state = null; // opaque DashboardState JSON from the bridge
let view = null;
let sessionToken = null; // memory by default; sessionStorage only on opt-in
let gatewayOrigin = sessionStorage.getItem(ORIGIN_KEY) ?? "";
let lastEventId = null;
let lastFrameAt = 0;
let backoffMs = BACKOFF_MIN_MS;
let reconnectTimer = null;
let sseAbort = null;
let trapTimes = [];
let gpuDevice = null;
let gpuShader = null;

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
  wasm = { instance, exports: instance.exports };
}

function callBridge(fnName, payload) {
  const input = encoder.encode(JSON.stringify(payload));
  const { exports } = wasm;
  const inPtr = exports.blood_alloc(input.length, 16) >>> 0;
  if (!inPtr) throw new Error("blood_alloc failed");
  let outCap = 64 * 1024;
  try {
    new Uint8Array(exports.memory.buffer, inPtr, input.length).set(input);
    for (;;) {
      const outPtr = exports.blood_alloc(outCap, 16) >>> 0;
      if (!outPtr) throw new Error("blood_alloc failed");
      try {
        const written = exports[fnName](inPtr, input.length, outPtr, outCap) >>> 0;
        if (written > outCap) {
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
        exports.blood_free(outPtr, outCap);
      }
    }
  } finally {
    exports.blood_free(inPtr, input.length);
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
  const payload = { state, width: window.innerWidth, event };
  try {
    const reply = callBridge("push_gateway_event", payload);
    state = reply.state;
    view = reply.view;
  } catch (error) {
    if (!(await recoverFromTrap(error))) return;
    const reply = callBridge("push_gateway_event", payload);
    state = reply.state;
    view = reply.view;
  }
  render();
  await drainCommands();
}

async function drainCommands() {
  if (!state) return;
  let reply;
  try {
    reply = callBridge("drain_gateway_commands", { state });
  } catch (error) {
    if (!(await recoverFromTrap(error))) return;
    reply = callBridge("drain_gateway_commands", { state });
  }
  state = reply.state;
  for (const command of reply.commands) {
    await executeCommand(command);
  }
}

async function executeCommand(command) {
  if (command.kind === "lock") return lock(false);
  if (command.kind === "sign_out") return lock(true);
  if (!sessionToken) return;
  try {
    const response = await api(command.path, {
      method: command.method,
      body: command.body || undefined,
    });
    if (!response.ok) {
      showBanner(`Gateway rejected ${command.kind}: HTTP ${response.status}`);
      return;
    }
    await refreshState();
  } catch {
    showBanner("Gateway unreachable. The change was not applied.");
  }
}

// ---------- Gateway API ----------

function api(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  if (options.body) headers["Content-Type"] = "application/json";
  return fetch(`${gatewayOrigin}${path}`, { ...options, headers });
}

async function refreshState() {
  if (!sessionToken) return;
  const now = Date.now();
  const [snapshot, config, profile] = await Promise.all([
    api("/api/v1/snapshot").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    api("/api/v1/config").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    api("/api/v1/profile").then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  if (config) await push({ type: "config", config, now_ms: now });
  if (profile) await push({ type: "profile", profile_response: profile });
  if (snapshot) await push({ type: "snapshot", snapshot, now_ms: now });
}

// ---------- SSE over fetch() ----------

function scheduleReconnect() {
  if (reconnectTimer || !sessionToken) return;
  const jitter = Math.random() * 0.5 + 0.75; // 0.75x..1.25x
  const delay = Math.min(backoffMs * jitter, BACKOFF_MAX_MS);
  backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectEvents();
  }, delay);
}

function reconnectNow() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  backoffMs = BACKOFF_MIN_MS;
  sseAbort?.abort();
  connectEvents();
}

async function connectEvents() {
  if (!sessionToken || sseAbort) return;
  const abort = new AbortController();
  sseAbort = abort;
  await push({ type: "connection", state: "connecting", now_ms: Date.now() });
  try {
    const headers = { Authorization: `Bearer ${sessionToken}` };
    if (lastEventId) headers["Last-Event-ID"] = lastEventId;
    const response = await fetch(`${gatewayOrigin}/api/v1/events`, {
      headers,
      signal: abort.signal,
    });
    if (response.status === 401) {
      await lock(true);
      showBanner("Session expired. Pair this browser again.");
      return;
    }
    if (!response.ok || !response.body) throw new Error(`events: HTTP ${response.status}`);
    backoffMs = BACKOFF_MIN_MS;
    lastFrameAt = Date.now();
    await push({ type: "connection", state: "connected", now_ms: Date.now() });
    await refreshState();
    const reader = response.body.getReader();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      lastFrameAt = Date.now();
      buffer += decoder.decode(value, { stream: true });
      let split;
      while ((split = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        await handleFrame(frame);
      }
    }
    throw new Error("event stream closed");
  } catch (error) {
    if (abort.signal.aborted) return;
    await push({ type: "connection", state: "reconnecting", now_ms: Date.now() });
    scheduleReconnect();
  } finally {
    if (sseAbort === abort) sseAbort = null;
  }
}

async function handleFrame(frame) {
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
  if (event === "snapshot" && data.length) {
    try {
      await push({ type: "snapshot", snapshot: JSON.parse(data.join("\n")), now_ms: now });
      return;
    } catch { /* fall through to the generic event */ }
  }
  if (seq > 0) await push({ type: "gateway_event", seq, kind: event, now_ms: now });
  if (event === "config.changed" || event === "profile.changed" || event === "account.changed") {
    await refreshState();
  }
}

// ---------- Pairing, lock, sign out ----------

async function exchangePairingCode(code) {
  const response = await fetch(`${gatewayOrigin}/api/v1/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!response.ok) throw new Error(`pairing exchange: HTTP ${response.status}`);
  const session = await response.json();
  sessionToken = session.access_token;
  if ($("remember").checked) sessionStorage.setItem(SESSION_KEY, sessionToken);
  await push({ type: "set_origin", origin: gatewayOrigin });
  connectEvents();
}

async function lock(signOut) {
  if (signOut && sessionToken) {
    await api("/api/v1/auth/logout", { method: "POST" }).catch(() => null);
    sessionStorage.removeItem(SESSION_KEY);
  }
  sessionToken = null;
  lastEventId = null;
  sseAbort?.abort();
  sseAbort = null;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (view?.connection !== "locked") {
    await push({ type: "lock" });
  }
}

// ---------- Rendering ----------

// Inline SVG icons (currentColor, no emoji, no CDN).
const ICONS = {
  overview: "M4 5a1 1 0 0 1 1-1h4v7H4V5Zm11-1h4a1 1 0 0 1 1 1v4h-5V4ZM4 15h5v5H5a1 1 0 0 1-1-1v-4Zm11 0h5v4a1 1 0 0 1-1 1h-4v-5Z",
  providers: "M12 3v3m0 12v3M5 8h14M7 8v8m10-8v8M5 16h14M9 21h6",
  routes: "M6 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm12-8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 13v-1a4 4 0 0 1 4-4h5",
  usage: "M4 20V10m6 10V4m6 16v-8m4 8H2",
  settings: "M4 8h10M18 8h2M4 16h4m4 0h8M14 5v6M8 13v6",
};
const SHORT_LABELS = { overview: "overview", providers: "providers", routes: "routes", usage: "usage", settings: "settings" };
function icon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[id] ?? ICONS.overview);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.8");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}
let lastSection = null;
const lastRowValues = new Map();


function showBanner(text) {
  const banner = $("banner");
  banner.textContent = text;
  banner.hidden = !text;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function drawMeter(canvas, percent) {
  const fraction = Math.max(0, Math.min(100, percent)) / 100;
  canvas.width = canvas.clientWidth || 180;
  canvas.height = 8;
  if (gpuDevice && gpuShader) {
    try {
      const context = canvas.getContext("webgpu");
      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({ device: gpuDevice, format });
      const uniforms = gpuDevice.createBuffer({
        size: 8,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      gpuDevice.queue.writeBuffer(
        uniforms, 0, new Float32Array([fraction * canvas.width, 0]),
      );
      const pipeline = gpuDevice.createRenderPipeline({
        layout: "auto",
        vertex: { module: gpuShader, entryPoint: "vertex_main" },
        fragment: { module: gpuShader, entryPoint: "fragment_main", targets: [{ format }] },
        primitive: { topology: "triangle-list" },
      });
      const bindGroup = gpuDevice.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniforms } }],
      });
      const encoderGpu = gpuDevice.createCommandEncoder();
      const pass = encoderGpu.beginRenderPass({
        colorAttachments: [{
          view: context.getCurrentTexture().createView(),
          loadOp: "clear", storeOp: "store",
          clearValue: { r: 0.957, g: 0.965, b: 0.973, a: 1 },
        }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
      gpuDevice.queue.submit([encoderGpu.finish()]);
      return;
    } catch {
      gpuDevice = null; // fall through to Canvas 2D permanently
    }
  }
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--surface-2").trim() || "#f3ecec";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#b91c1c";
  ctx.fillRect(0, 0, canvas.width * fraction, canvas.height);
}

function renderRow(row) {
  const node = el("div", `row ${row.kind}`);
  const key = `${row.kind}:${row.label}`;
  if (lastRowValues.has(key) && lastRowValues.get(key) !== row.value) node.classList.add("changed");
  lastRowValues.set(key, row.value);
  const left = el("div");
  left.append(el("div", "label", row.label));
  if (row.detail) left.append(el("div", "detail", row.detail));
  node.append(left);
  const right = el("div", "value");
  if (row.kind === "meter") {
    const wrap = el("div", "meter-wrap");
    const meter = el("div", "meter-bar");
    const canvas = document.createElement("canvas");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `${row.label}: ${row.value}`);
    meter.append(canvas);
    wrap.append(meter, el("div", "detail", row.value));
    right.append(wrap);
    requestAnimationFrame(() => drawMeter(canvas, row.percent));
  } else if (row.kind === "credential_form") {
    const form = el("form", "credential");
    const input = document.createElement("input");
    input.type = "password";
    input.autocomplete = "new-password";
    input.placeholder = "New credential (write-only)";
    input.disabled = !row.enabled;
    input.setAttribute("aria-label", `New credential for ${row.value}`);
    const button = el("button", "secondary", "Save");
    button.type = "submit";
    button.disabled = !row.enabled;
    form.append(input, button);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const secret = input.value;
      input.value = "";
      if (!secret) return;
      await push({ type: "submit_credential", id: row.value, secret });
    });
    right.append(form);
  } else {
    if (row.value) right.append(el("div", null, row.value));
    if (row.action) {
      const button = el("button", "secondary", actionLabel(row));
      button.type = "button";
      button.disabled = !row.enabled;
      button.addEventListener("click", () => runAction(row.action));
      right.append(button);
    }
  }
  node.append(right);
  return node;
}

function actionLabel(row) {
  if (row.action.startsWith("toggle_account:")) {
    return row.action.endsWith(":true") ? "Enable" : "Disable";
  }
  if (row.action.startsWith("switch_profile:")) return "Switch";
  if (row.action === "lock") return "Lock";
  if (row.action === "sign_out") return "Sign Out";
  return "Apply";
}

async function runAction(action) {
  if (action === "lock") return push({ type: "lock" });
  if (action === "sign_out") return push({ type: "sign_out" });
  const [kind, a, b] = action.split(":");
  if (kind === "switch_profile") await push({ type: "switch_profile", profile: a });
  else if (kind === "toggle_account") {
    await push({ type: "toggle_account", id: a, enabled: b === "true" });
  }
}

function render() {
  if (!view) return;
  $("connection").dataset.state = view.connection;
  $("connection-label").textContent = view.connection.replaceAll("_", " ");
  $("section-title").textContent = view.title;
  showBanner(view.banner);
  const nav = $("nav");
  nav.replaceChildren(...view.nav.map((item) => {
    const button = el("button");
    button.type = "button";
    button.append(icon(item.id), el("span", "nav-label", SHORT_LABELS[item.id] ?? item.title));
    button.setAttribute("aria-label", item.title);
    if (item.active) button.setAttribute("aria-current", "page");
    button.addEventListener("click", () =>
      push({ type: "select_section", id: item.id }));
    return button;
  }));
  const rowsEl = $("rows");
  rowsEl.classList.toggle("section-enter", view.section !== lastSection);
  lastSection = view.section;
  rowsEl.replaceChildren(...view.rows.map(renderRow));
  $("gateway-panel").replaceChildren(...view.gateway_panel.map(renderRow));
  $("pair-form").hidden = view.connection !== "locked";
}

// ---------- Boot ----------

async function initGpu() {
  if (!navigator.gpu) return;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return;
    gpuDevice = await adapter.requestDevice();
    const shaderText = await fetch(new URL("./ui.wgsl", import.meta.url))
      .then((r) => (r.ok ? r.text() : null))
      .catch(() => null);
    if (!shaderText) {
      gpuDevice = null;
      return;
    }
    gpuShader = gpuDevice.createShaderModule({ code: shaderText });
  } catch {
    gpuDevice = null; // Canvas 2D fallback
  }
}

async function boot() {
  await instantiate();
  initGpu();
  $("gateway-origin").value = gatewayOrigin;
  await push({ type: "set_origin", origin: gatewayOrigin });
  await push({ type: "render" });

  const fragment = new URLSearchParams(location.hash.slice(1));
  const pairCode = fragment.get("pair");
  if (pairCode) {
    history.replaceState(null, "", location.pathname + location.search);
    try {
      await exchangePairingCode(pairCode);
    } catch {
      showBanner("That pairing code was rejected or has expired. Request a new one with arahkan pair.");
    }
  } else {
    const remembered = sessionStorage.getItem(SESSION_KEY);
    if (remembered) {
      sessionToken = remembered;
      connectEvents();
    }
  }

  $("pair-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = $("pair-code").value.trim();
    $("pair-code").value = "";
    if (!code) return;
    try {
      await exchangePairingCode(code);
    } catch {
      showBanner("That pairing code was rejected or has expired.");
    }
  });
  $("origin-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    gatewayOrigin = $("gateway-origin").value.trim().replace(/\/$/, "");
    if (gatewayOrigin) sessionStorage.setItem(ORIGIN_KEY, gatewayOrigin);
    else sessionStorage.removeItem(ORIGIN_KEY);
    await push({ type: "set_origin", origin: gatewayOrigin });
    if (sessionToken) reconnectNow();
  });
  $("retry").addEventListener("click", reconnectNow);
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
    if (sessionToken && lastFrameAt && now - lastFrameAt > STALE_AFTER_MS) {
      await push({ type: "tick", now_ms: now });
    }
  }, 5_000);
}

boot().catch((error) => showBanner(`Dashboard failed to start: ${error.message}`));
