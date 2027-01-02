import assert from "node:assert/strict";
import test from "node:test";

import {
  CONNECT_TOOLS,
  buildConnectCommands,
  describeRouteActivity,
  indexRouteChoices,
  normalizeInferenceAddress,
  resolveAccessEndpoint,
  SessionCustody,
  SseConnection,
  classifyAccountToggleResponse,
  computeElapsedWindowPct,
  formatResetInfo,
  isAllowedGatewayOrigin,
  mergeReadFailures,
  preserveRowOrder,
  readPairingLink,
  requestPairingSession,
  parseRowAction,
} from "./dashboard-session.js";

test("Route activity expires by its Gateway deadline and stops for cooldown", () => {
  const route = {
    targets: [{ activity: "serving", serving_until_ms: 8000 }, { activity: "cooldown", cooldown_until_ms: 9000 }],
    allow_paid_spillover: true,
    pool_target: { activity: "cooldown", cooldown_until_ms: 8500 },
    paid_target: { activity: "serving", serving_until_ms: 9000 },
  };
  assert.deepEqual(describeRouteActivity(route, { nowMs: 8000 }), {
    targets: ["unobserved", "cooldown"], spillover: "active", pool: "cooldown",
  });
  assert.deepEqual(describeRouteActivity(route, { nowMs: 9000 }), {
    targets: ["unobserved", "unobserved"], spillover: "inactive", pool: "unobserved",
  });
  assert.deepEqual(describeRouteActivity({
    targets: [],
    allow_paid_spillover: false,
    paid_target: { activity: "reauth" },
  }, { nowMs: 8000 }), {
    targets: [], spillover: "reauth",
  });
  assert.deepEqual(describeRouteActivity(route, { stale: true, nowMs: 8000 }), {
    targets: ["stale", "stale"], spillover: "stale", pool: "stale",
  });
});

test("Route graph uses observed Target states and fails closed when activity is absent or stale", () => {
  const targets = [
    { activity: "serving" }, { activity: "cooldown" }, { activity: "reauth" },
    { activity: "unobserved" }, { activity: "stale" }, {}, { activity: "unknown" },
  ];
  const route = { targets, allow_paid_spillover: true };
  assert.deepEqual(describeRouteActivity(route), {
    targets: ["serving", "cooldown", "reauth", "unobserved", "stale", "configured", "configured"],
    spillover: "unavailable",
  });
  assert.deepEqual(describeRouteActivity({ ...route, spillover_activity: "active" }, { stale: true }), {
    targets: Array(7).fill("stale"), spillover: "stale",
  });
  assert.deepEqual(describeRouteActivity({ ...route, spillover_activity: "active" }, { redacted: true }), {
    targets: Array(7).fill("configured"), spillover: "unavailable",
  });
});

test("Route graph allows paid flow only while the configured branch is observed active", () => {
  const route = { targets: [], allow_paid_spillover: true };
  for (const activity of ["active", "inactive", "stale"]) {
    assert.equal(describeRouteActivity({ ...route, spillover_activity: activity }).spillover, activity);
  }
  assert.equal(describeRouteActivity({ ...route, allow_paid_spillover: false, spillover_activity: "active" }).spillover, "blocked");
});

test("Route detail fragments stay opaque and preserve selection through configuration reordering", () => {
  const first = { name: "private-alpha", strategy: "weighted", targets: [{ weight: 3 }] };
  const second = { name: "private-beta", strategy: "priority-fallback", targets: [{ weight: 1 }] };
  const config = { loaded: true, redacted: false, chains: [first, second] };
  const initial = indexRouteChoices(null, config);
  assert.deepEqual(initial.choices.map(({ key }) => key), ["#routes/@1", "#routes/@2"]);
  const changed = indexRouteChoices(initial, { ...config, chains: [second, first] });
  assert.deepEqual(changed.choices.map(({ key }) => key), ["#routes/@2", "#routes/@1"]);

  const maskedWait = indexRouteChoices(changed, { loaded: false, redacted: true, chains: [] });
  assert.ok(!JSON.stringify(maskedWait).includes("private-"));
  const beta = { ...second, name: "Redacted Route 1" };
  const alpha = { ...first, name: "Redacted Route 2" };
  const masked = { ...config, redacted: true, chains: [beta, alpha] };
  const hidden = indexRouteChoices(maskedWait, masked);
  assert.deepEqual(hidden.choices.map(({ key }) => key), ["#routes/@2", "#routes/@1"]);
  assert.deepEqual(indexRouteChoices(hidden, masked), hidden);
  const shortened = indexRouteChoices(hidden, { ...masked, chains: [alpha] });
  assert.deepEqual(shortened.choices, [{ name: "", key: "#routes/@3" }]);
});

test("A pairing link restores only a known Dashboard destination", () => {
  const destinations = ["overview", "routes"];
  assert.deepEqual(readPairingLink("#pair=one-time&section=routes", destinations),
    { code: "one-time", destination: "#routes" });
  assert.deepEqual(readPairingLink("#pair=&section=https%3A%2F%2Fexample.com", destinations),
    { code: "", destination: "" });
  assert.equal(readPairingLink("#routes", destinations), null);
});

test("The pairing exchange distinguishes rejected codes from transport failure", async () => {
  const reply = (status) => () => Promise.resolve(new Response(null, { status }));
  assert.equal((await requestPairingSession("", "fixture", reply(401))).status, "rejected");
  assert.equal((await requestPairingSession("", "fixture", reply(429))).status, "unavailable");
  const unreachable = () => Promise.reject(new TypeError("Failed to fetch"));
  assert.equal((await requestPairingSession("", "fixture", unreachable)).status, "unreachable");
  const accepted = await requestPairingSession("", "fixture", async (url, request) => {
    assert.equal(url, "/api/v1/auth/exchange");
    assert.equal(request.method, "POST");
    assert.deepEqual(JSON.parse(request.body), { code: "fixture" });
    return Response.json({ access_token: "fixture-session" });
  });
  assert.deepEqual(accepted, { status: "accepted", token: "fixture-session" });
});

function memoryStorage() {
  const entries = new Map();
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
    entries,
  };
}

test("Lock removes the remembered token even without an in-memory session", () => {
  const storage = memoryStorage();
  const custody = new SessionCustody(storage);
  custody.adopt("token-a", "http://127.0.0.1:8787", true);
  custody.token = null; // e.g. a pairing fragment superseded the restore
  custody.lock();
  assert.equal(storage.entries.size, 0);
  assert.equal(custody.restore("http://127.0.0.1:8787"), null);
});

test("A remembered token is bound to its Gateway origin", () => {
  const storage = memoryStorage();
  const custody = new SessionCustody(storage);
  custody.adopt("token-a", "http://127.0.0.1:8787", true);

  const switched = new SessionCustody(storage);
  assert.equal(switched.restore("https://gateway.example"), null);
  assert.equal(storage.entries.size, 0, "foreign-origin token must be discarded");

  custody.adopt("token-a", "http://127.0.0.1:8787", true);
  const restored = new SessionCustody(storage);
  assert.equal(restored.restore("http://127.0.0.1:8787"), "token-a");
  assert.equal(restored.token, "token-a");
});

test("Switching Gateway origin locks and invalidates in-flight work", () => {
  const storage = memoryStorage();
  const custody = new SessionCustody(storage);
  custody.origin = "http://127.0.0.1:8787";
  custody.adopt("token-a", custody.origin, true);
  const ticket = custody.ticket();

  assert.equal(custody.switchOrigin("https://gateway.example"), true);
  assert.equal(custody.token, null);
  assert.equal(storage.entries.size, 0);
  assert.equal(custody.isCurrent(ticket), false);
  assert.equal(custody.switchOrigin("https://gateway.example"), false);
});

test("Manual reconnect replaces a live stream instead of killing it", async () => {
  const connection = new SseConnection();
  const started = [];
  const run = (signal) =>
    new Promise((resolve) => {
      started.push(signal);
      signal.addEventListener("abort", resolve, { once: true });
    });

  assert.equal(connection.start(run), true);
  assert.equal(connection.start(run), false, "second start is a no-op while live");
  assert.equal(connection.restart(run), true);
  assert.equal(started.length, 2, "restart must start a replacement stream");
  assert.equal(started[0].aborted, true);
  assert.equal(started[1].aborted, false);
  connection.stop();
  assert.equal(started[1].aborted, true);
  await Promise.resolve();
  assert.equal(connection.active, false);
});

test("Scheduled reconnect fires once and stop cancels it", async () => {
  const connection = new SseConnection();
  let runs = 0;
  const run = async () => { runs += 1; };
  assert.equal(connection.schedule(run, 5), true);
  assert.equal(connection.schedule(run, 5), false);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(runs, 1);
  connection.schedule(run, 5);
  connection.stop();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(runs, 1);
});

test("isAllowedGatewayOrigin accepts same-origin, loopback HTTP, and HTTPS only", () => {
  for (const ok of [
    "",
    "http://127.0.0.1:8787",
    "http://localhost:8787",
    "http://[::1]:8787",
    "https://gateway.example",
    "https://gateway.example:8443",
  ]) {
    assert.equal(isAllowedGatewayOrigin(ok), true, `expected allowed: ${ok}`);
  }
  for (const bad of [
    "http://gateway.example",
    "http://192.0.2.10:8787",
    "ftp://gateway.example",
    "javascript:alert(1)",
    "https://user:pass@gateway.example",
    "https://gateway.example/api",
    "https://gateway.example?x=1",
    "https://gateway.example#frag",
    "not a url",
  ]) {
    assert.equal(isAllowedGatewayOrigin(bad), false, `expected rejected: ${bad}`);
  }
});

test("SessionCustody rejects non-loopback HTTP origins on adopt, switchOrigin, and restore", () => {
  const storage = memoryStorage();
  const custody = new SessionCustody(storage);
  assert.throws(() => custody.adopt("token-a", "http://remote.example", true));
  assert.throws(() => custody.switchOrigin("http://remote.example"));
  storage.setItem("arahkan.session", JSON.stringify({ token: "stale", origin: "http://remote.example" }));
  assert.equal(custody.restore("http://remote.example"), null);
  assert.equal(storage.entries.size, 0);
});

test("parseRowAction preserves colons and reserved characters in account IDs", () => {
  assert.deepEqual(parseRowAction("toggle_account:team:prod:true"), {
    type: "toggle_account", id: "team:prod", enabled: true,
  });
  assert.deepEqual(parseRowAction("toggle_account:team:prod:false"), {
    type: "toggle_account", id: "team:prod", enabled: false,
  });
  assert.deepEqual(parseRowAction("toggle_account:team-prod:true"), {
    type: "toggle_account", id: "team-prod", enabled: true,
  });
  assert.deepEqual(parseRowAction("toggle_account:team?prod#1:true"), {
    type: "toggle_account", id: "team?prod#1", enabled: true,
  });
  assert.deepEqual(parseRowAction("switch_profile:free-first"), {
    type: "switch_profile", profile: "free-first",
  });
  assert.deepEqual(parseRowAction("enable_privacy_mode"), { type: "enable_privacy_mode" });
  assert.deepEqual(parseRowAction("lock"), { type: "lock" });
  assert.deepEqual(parseRowAction("sign_out"), { type: "sign_out" });
  assert.equal(parseRowAction("toggle_account::true"), null);
});

test("Scheduled reconnect passes an active AbortSignal directly to the stream runner", async () => {
  const connection = new SseConnection();
  const signals = [];
  const runEvents = async (signal) => {
    signals.push(signal);
  };
  assert.equal(connection.schedule(runEvents, 5), true);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(signals.length, 1);
  assert.ok(signals[0] instanceof AbortSignal);
  assert.equal(signals[0].aborted, false);
});

test("classifyAccountToggleResponse distinguishes confirmed, permission, persistence, conflict, and ambiguous outcomes", () => {
  const confirmed = classifyAccountToggleResponse(
    200,
    { seq: 8, accounts: [{ id: "claude-team", enabled: false }] },
    "claude-team",
    false,
  );
  assert.equal(confirmed.outcome, "confirmed");
  assert.equal(confirmed.reread, true);

  const ambiguous200 = classifyAccountToggleResponse(
    200,
    { seq: 8, accounts: [{ id: "claude-team", enabled: true }] },
    "claude-team",
    false,
  );
  assert.equal(ambiguous200.outcome, "ambiguous");
  assert.equal(ambiguous200.reread, true);

  const unauth = classifyAccountToggleResponse(401, { error: "unauthorized" }, "claude-team", false);
  assert.equal(unauth.outcome, "reauth");
  assert.match(unauth.message, /pair/i);

  const forbidden = classifyAccountToggleResponse(403, { error: "admin_required" }, "claude-team", false);
  assert.equal(forbidden.outcome, "forbidden");
  assert.equal(forbidden.reread, true);
  assert.match(forbidden.message, /permission/i);

  const notPersistent = classifyAccountToggleResponse(
    503,
    { error: "config_not_persistent", message: "started without a config file" },
    "claude-team",
    false,
  );
  assert.equal(notPersistent.outcome, "not_persistent");
  assert.match(notPersistent.message, /--config/);

  const unwritable = classifyAccountToggleResponse(
    503,
    { error: "config_unavailable", message: "could not be saved" },
    "claude-team",
    false,
  );
  assert.equal(unwritable.outcome, "config_unavailable");
  assert.equal(unwritable.reread, true);
  assert.match(unwritable.message, /permissions/i);

  const conflict = classifyAccountToggleResponse(409, { error: "seq_conflict" }, "claude-team", false);
  assert.equal(conflict.outcome, "conflict");
  assert.equal(conflict.reread, true);

  const lost = classifyAccountToggleResponse(null, null, "claude-team", false);
  assert.equal(lost.outcome, "connection_lost");
  assert.equal(lost.reread, true);
  assert.match(lost.message, /connection/i);

  const gateway500 = classifyAccountToggleResponse(500, null, "claude-team", false);
  assert.equal(gateway500.outcome, "ambiguous");
  assert.equal(gateway500.reread, true);
});

test("preserveRowOrder defers reordering while a row is in use and restores Gateway order when idle", () => {
  assert.deepEqual(
    preserveRowOrder(["a", "b", "c"], ["c", "a", "d"], true),
    ["a", "c", "d"],
  );
  assert.deepEqual(
    preserveRowOrder(["a", "b", "c"], ["c", "a", "d"], false),
    ["c", "a", "d"],
  );
});

test("formatResetInfo distinguishes unknown reset, explicit UTC with countdown, and elapsed reset", () => {
  const now = Date.UTC(2027, 0, 2, 12, 0, 0);
  assert.deepEqual(formatResetInfo(null, now), {
    known: false,
    absolute: "Reset unknown",
    countdown: "",
    iso: "",
  });
  assert.deepEqual(formatResetInfo(0, now), {
    known: false,
    absolute: "Reset unknown",
    countdown: "",
    iso: "",
  });

  const underMin = formatResetInfo(now + 25_000, now);
  assert.equal(underMin.known, true);
  assert.match(underMin.absolute, /UTC$/);
  assert.equal(underMin.countdown, "in <1m");

  const mins = formatResetInfo(now + 44 * 60_000, now);
  assert.equal(mins.countdown, "in 44m");

  const hours = formatResetInfo(now + (2 * 3600 + 4 * 60) * 1000, now);
  assert.equal(hours.countdown, "in 2h 04m");
  assert.match(hours.absolute, /14:04 UTC$/);

  const days = formatResetInfo(now + (3 * 86400 + 20 * 3600) * 1000, now);
  assert.equal(days.countdown, "in 3d 20h");

  const elapsed = formatResetInfo(now - 60_000, now);
  assert.equal(elapsed.known, true);
  assert.equal(elapsed.countdown, "Reset due");
});

test("computeElapsedWindowPct returns elapsed percent only when period start and end are determinable", () => {
  const now = 1_700_000_000_000;
  // 5h window (18,000s), 25% remaining -> 75% elapsed
  assert.equal(computeElapsedWindowPct(now + 4_500_000, 18_000, now), 75);
  // Near-endpoint clamping keeps marker strictly inside (0, 100)
  assert.equal(computeElapsedWindowPct(now + 17_999_999, 18_000, now), 0.5);
  assert.equal(computeElapsedWindowPct(now + 1, 18_000, now), 99.5);
  // Unknown reset or non-determinable period (BillingCycle / Balance -> null or 0)
  assert.equal(computeElapsedWindowPct(0, 18_000, now), null);
  assert.equal(computeElapsedWindowPct(now + 4_500_000, null, now), null);
  assert.equal(computeElapsedWindowPct(now + 4_500_000, 0, now), null);
  // Outside active period bounds
  assert.equal(computeElapsedWindowPct(now - 1000, 18_000, now), null);
  assert.equal(computeElapsedWindowPct(now + 20_000_000, 18_000, now), null);
});

test("mergeReadFailures updates targeted retry outcomes without losing other failure flags", () => {
  const initial = mergeReadFailures({}, { snapshot: false, budgets: true, config: true, profile: false });
  assert.deepEqual(initial, { snapshot: false, budgets: true, config: true, profile: false });

  const afterBudgetRetry = mergeReadFailures(initial, { budgets: false, config: false });
  assert.deepEqual(afterBudgetRetry, { snapshot: false, budgets: false, config: false, profile: false });

  const snapOnlyFail = mergeReadFailures(afterBudgetRetry, { snapshot: true });
  assert.deepEqual(snapOnlyFail, { snapshot: true, budgets: false, config: false, profile: false });
});

test("normalizeInferenceAddress normalizes root and /v1 URLs and flags cleartext remote addresses", () => {
  assert.deepEqual(normalizeInferenceAddress("http://127.0.0.1:8787/"), {
    ok: true,
    rootUrl: "http://127.0.0.1:8787",
    openaiUrl: "http://127.0.0.1:8787/v1",
    cleartextRemote: false,
  });
  assert.deepEqual(normalizeInferenceAddress("https://gateway.example:8787/v1/"), {
    ok: true,
    rootUrl: "https://gateway.example:8787",
    openaiUrl: "https://gateway.example:8787/v1",
    cleartextRemote: false,
  });
  const plainRemote = normalizeInferenceAddress("http://192.168.1.50:8787");
  assert.equal(plainRemote.ok, true);
  assert.equal(plainRemote.cleartextRemote, true);
  for (const bad of ["", "ftp://gw:8787", "https://user:pass@gw:8787", "https://gw:8787?x=1", "https://gw:8787#h", "https://exämple.com:8787", "not a url"]) {
    assert.equal(normalizeInferenceAddress(bad).ok, false, `expected invalid: ${bad}`);
  }
});

test("resolveAccessEndpoint treats remote Control Plane origins as unknown public address and supports manual override", () => {
  const localKnown = {
    endpoint_status: "known",
    inference_root_url: "http://127.0.0.1:8787",
    inference_openai_url: "http://127.0.0.1:8787/v1",
  };
  assert.deepEqual(resolveAccessEndpoint(localKnown, "http://127.0.0.1:41234", ""), {
    status: "known",
    baseStatus: "known",
    rootUrl: "http://127.0.0.1:8787",
    openaiUrl: "http://127.0.0.1:8787/v1",
    cleartextRemote: false,
    needsManual: false,
  });

  // Same-origin remote Control Plane must not pretend loopback bind is reachable remotely.
  const remoteSameOrigin = resolveAccessEndpoint(localKnown, "https://control.example:8443", "");
  assert.equal(remoteSameOrigin.status, "remote_unknown");
  assert.equal(remoteSameOrigin.needsManual, true);
  assert.equal(remoteSameOrigin.rootUrl, "");

  // Operator-entered address satisfies redacted/wildcard/remote states.
  const manual = resolveAccessEndpoint(
    { endpoint_status: "redacted", inference_root_url: "", inference_openai_url: "" },
    "http://127.0.0.1:41234",
    "https://infer.example/v1",
  );
  assert.equal(manual.status, "manual");
  assert.equal(manual.baseStatus, "redacted");
  assert.equal(manual.rootUrl, "https://infer.example");
  assert.equal(manual.openaiUrl, "https://infer.example/v1");
  assert.equal(manual.needsManual, false);
});

test("buildConnectCommands matches arahkan connect CLI flags for all 7 tools and quotes unsafe Route names", () => {
  assert.deepEqual(
    CONNECT_TOOLS.map((t) => t.slug),
    ["claude-code", "codex", "aider", "cursor", "cline", "opencode", "zed"],
  );
  const ready = buildConnectCommands({
    toolSlug: "claude-code",
    route: "workbench",
    baseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.tool.mode, "file");
  assert.equal(ready.list, "arahkan connect --list");
  assert.equal(ready.preview, "arahkan connect claude-code --route workbench --base-url http://127.0.0.1:8787 --print-only");
  assert.equal(ready.apply, "arahkan connect claude-code --route workbench --base-url http://127.0.0.1:8787");
  assert.equal(ready.restore, "arahkan connect claude-code --restore");
  assert.ok(!ready.restore.includes("--route"));
  assert.ok(!ready.restore.includes("--base-url"));
  assert.ok(!ready.restore.includes("--print-only"));

  const quoted = buildConnectCommands({
    toolSlug: "cursor",
    route: "team route's",
    baseUrl: "https://infer.example:8787",
  });
  assert.equal(quoted.tool.mode, "ui-only");
  assert.equal(quoted.preview, "arahkan connect cursor --route 'team route'\\''s' --base-url https://infer.example:8787 --print-only");

  const leadingDash = buildConnectCommands({
    toolSlug: "codex",
    route: "-fast",
    baseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(leadingDash.preview, "arahkan connect codex --route=-fast --base-url http://127.0.0.1:8787 --print-only");
  assert.equal(leadingDash.apply, "arahkan connect codex --route=-fast --base-url http://127.0.0.1:8787");

  const missingAddr = buildConnectCommands({ toolSlug: "codex", route: "workbench", baseUrl: "" });
  assert.equal(missingAddr.ready, false);
  assert.equal(missingAddr.missing, "address");
  assert.equal(missingAddr.restore, "arahkan connect codex --restore");

  const missingRoute = buildConnectCommands({ toolSlug: "codex", route: "", baseUrl: "http://127.0.0.1:8787" });
  assert.equal(missingRoute.ready, false);
  assert.equal(missingRoute.missing, "route");
});

test("A pairing link restores the Access destination", () => {
  const destinations = ["overview", "providers", "routes", "usage", "access", "settings"];
  assert.deepEqual(
    readPairingLink("#pair=one-time&section=access", destinations),
    { code: "one-time", destination: "#access" },
  );
});
