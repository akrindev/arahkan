# Zero-import Web WASM Dashboard and unified HTTP/SSE Control Plane

The Web **Dashboard** (`apps/web`) compiles the shared `pkg/ui-shared` views through `pkg/ui/web` (`ui.web.Surface<Msg>`) into a strictly zero-import `wasm32-unknown-unknown` `cdylib` (`surface.wasm`) driven by a thin zero-dependency ESM JavaScript host (`apps/web/js/arahkan-host.js`), while all v0.1 surfaces synchronize with the **Gateway** over one unified bearer-authenticated HTTP/1.1 JSON and Server-Sent Events **Control Plane** bound to `127.0.0.1:<port>` (or exposed behind a production TLS proxy / optional `rustls-ffi` inbound TLS in headless mode). By default, `apps/daemon` serves the prebuilt static Web **Dashboard** bundle on the same origin (`GET /`), authenticates browser sessions through one-time pairing codes exchanged into memory-held bearer tokens streamed over `fetch()` `ReadableStream` SSE, enforces server-authoritative monotonic `seq` reconciliation, and recovers automatically from disconnects or WASM runtime traps.

## Considered Options

- **`extern service` WASM host imports linked with `--allow-undefined`**: Allows Blood WASM code to invoke browser network functions directly, but forces a custom WASM import loader incompatible with `pkg/ui/web/js/window.js`, cannot suspend synchronously across asynchronous browser Promises in Blood `v0.0.23` (no JSPI/Asyncify), risks re-entrant `try_box_take` traps, and weakens pure-Blood unit testability.
- **`HttpOnly; SameSite=Strict` session cookies with native browser `EventSource`**: Simplifies browser SSE setup because `EventSource` carries cookies automatically, but introduces CSRF validation overhead on mutating endpoints and breaks cleanly across standalone cross-origin Web hosting or multi-gateway switching.
- **Dual-bind POSIX `AF_UNIX` alongside Windows loopback IPC in v0.1**: Adds kernel `uid` verification on macOS and Linux, but Blood `v0.0.23` returns `ENOSYS` for `std.sys.Unix` on Windows/Wasm, lacks Windows Named Pipes in `std`, lacks native `AF_UNIX` dialing in `pkg/http` clients, and pins each `SseHub.Memory` to a single `Reactor`, forcing a custom multi-hub broadcast broker and custom `AF_UNIX` HTTP client connector before any v0.1 user benefit.
- **Standalone-only Web hosting**: Decouples static asset delivery from `apps/daemon`, but forces every local and self-hosted user through cross-origin `CorsConfig` and Chromium Private Network Access (PNA) preflight friction on first run.
- **Offline write queues and permanent optimistic client mutations**: Permits editing while disconnected, but introduces split-brain merges across concurrent Desktop, multi-tab Web, and **OS Widget** clients on **Route** and **Quota Window** budgets.

## Consequences

- **Zero-import WASM bridge seam (`apps/web`)**: `surface.wasm` exports two narrow bridge functions (`drain_gateway_commands` and `push_gateway_event`) alongside `pkg/ui/web`'s surface exports, preserving `WebAssembly.Module.imports(module).length == 0` so reducers, layout trees, and command generation remain deterministically testable under `blood test`. The thin ESM host (`apps/web/js/arahkan-host.js`) reuses `pkg/ui/web/js/{abi,render,editor,trap}.js`, negotiates WebGPU with automatic Canvas 2D fallback, executes `fetch()` and streaming SSE off the WASM call stack, and validates `pkg/ui/web` ABI compatibility (`ABI_VERSION`) via a CI drift check.
- **Same-origin delivery with fail-closed standalone opt-in**: `apps/daemon` serves the prebuilt static `web/` bundle on `GET /` via `pkg/http/server/static.blood` (`serve_file` over a trusted static root, with explicit `Content-Type: text/plain` for `ui.wgsl` since `.wgsl` is absent from `std.mime`), with `--no-web-ui` available for minimal headless deployments. Standalone static hosting uses the identical bundle against an explicit, fail-closed `CorsConfig` allowlist (`control_plane.cors_allow_origins = []` by default, emitting `Access-Control-Allow-Private-Network` only when explicitly enabled).
- **Unified loopback IPC and bearer pairing flow**: v0.1 runs one `BoundServer` reactor and one `SseHub.Memory` on `127.0.0.1:<port>` across macOS, Linux, Windows, Desktop, CLI, **OS Widgets**, and Web, publishing bound port and user-scoped admin bearer token in a `0o600` (POSIX) or user-ACL (Windows) `runtime.json` file (deferring optional POSIX `0o600` `AF_UNIX` dual-bind to future hardening). Local launch (`arahkan ui` or Desktop "Open in Browser") navigates to `http://127.0.0.1:<port>/#pair=<one-time-code>` so the fragment never reaches HTTP requests or logs, exchanges it once via `POST /api/v1/auth/exchange` for a short-lived session token, and strips the fragment via `history.replaceState`. Remote headless sessions accept either the headless admin token or a CLI pairing code (`arahkan pair --ttl 5m`), retain the session token in memory by default (optional opt-in `sessionStorage` to survive page refresh, never `localStorage` by default, with explicit Lock/Sign Out), and stream `GET /api/v1/events` via `fetch()` + `ReadableStream` carrying `Authorization: Bearer` and `Last-Event-ID`.
- **Server-authoritative sync and trap safety**: Versioned **Control Plane** routes (`/api/v1/snapshot`, `/api/v1/events`, `/api/v1/auth/exchange`, `/api/v1/profile`, `/api/v1/providers`, `/api/v1/accounts`, `/api/v1/routes`, `/api/v1/budgets`, `/api/v1/config`, `/api/v1/health`) enforce monotonically increasing `seq` ordering. Structural configuration updates pass optional `expected_seq` and fail with HTTP `409 Conflict` plus the latest `seq` on stale writes; idempotent actions (switching **Route Profile**, toggling an **Upstream Account**) apply last-write-wins and broadcast immediately via `SseHub`. Clients display pending feedback rather than permanent optimistic state and discard out-of-order events (`seq <= local_seq`). Every handler strictly uses non-trapping parsing (`@derive(std.Json)`, `get_view`, `checked_add`, UTF-8 validation) to prevent untrusted inputs from triggering a process-wide Blood runtime trap (`exit 101`).
- **Configuration parity and credential guardrails**: The Web **Dashboard** renders the shared `pkg/ui-shared` views with responsive breakpoints and `OutlineText`-tolerant horizontal padding, providing full parity for Gateway-scoped sections (Overview, Providers & Accounts, Routes & Profiles, Usage & Budgets, and Gateway Settings). Secrets remain write-only over `/api/v1/*` (returning only masked metadata), and credential submission from browsers is enforced fail-closed to loopback (`127.0.0.1` / `localhost`) or HTTPS origins. Host-local Desktop controls (**Notch Bar**, tray icon, OS autostart, and `desktop.toml` preferences) are hidden in browser mode and replaced by a **Gateway & Connection** panel for target switching and session locking.
- **Offline read-only mode and WASM trap recovery**: The JS host reconnects SSE with exponential backoff and jitter (`1 s` to `30 s`), triggers immediate reconnect attempts on `online` / `visibilitychange` events and manual retry, transitions to `Reconnecting` after `> 35 s` without frames (two missed `15 s` heartbeats), and resyncs via `Last-Event-ID` or automatic `event: snapshot` hydration. While disconnected, the **Dashboard** displays the last-known snapshot read-only with a **Disconnected / Stale** banner and last-sync timestamp, disabling all mutating controls. If `surface.wasm` traps (`dead` state), `arahkan-host.js` decodes diagnostics via `trap.js`, surfaces a lightweight DOM recovery banner, and automatically re-instantiates `surface.wasm` (bounded to `3` retries per `60 s`) from the cached JS snapshot without dropping the active SSE stream.

## Deviation note (2026-12-28)

This note records an explicit deviation from the decision above; it does not replace that decision. As shipped in the Control Plane security slice, the implementation departs from the single-`BoundServer`, same-origin `GET /` shape in two ways:

- **Two listeners instead of one**: inference binds the configured `host:port`, while the **Control Plane** binds a separate fail-closed loopback listener on `127.0.0.1` with an ephemeral port, published together with the admin token in the owner-only `runtime.json` discovery file. The `/api/v1/*` routes exist only on the Control Plane listener, never on the inference listener, and non-loopback Control Plane binds are refused until headless TLS support lands (issue #36).
- **Dashboard deferred**: the same-origin **Dashboard** bundle on `GET /` is not served yet. It arrives with issue #32, served same-origin on the Control Plane port; until then `arahkan ui` refuses explicitly and pairing works through the CLI and the API.

## Implementation note (2026-12-28, issue #32)

The Dashboard bundle is now served same-origin on `GET /` from the Control
Plane port (allowlisted static files, `--no-web-ui` opt-out), and
`arahkan ui` prints the pairing URL. One deviation from the decision text
remains: `apps/web` does not compile through `pkg/ui/web`
(`ui.web.Surface<Msg>`). Instead `pkg/ui-shared` is a zero-capability
reducer plus view tree, `surface.wasm` exposes
`drain_gateway_commands` / `push_gateway_event` / `abi_version` with zero
host imports, and the ESM host renders the view tree to accessible DOM,
including native password fields and `meter` elements. This retains
same-origin delivery, browser focus, and the host-owned network boundary.
Credential submission returns its command directly from the bridge, outside
the state and view.

Blood 0.0.25 includes a [zero-import web adapter][blood-web] in its source
tree. Its runtime projects a retained `ui.App` scene into frame planes and
uses its own canvas and editor host. Neither `ui.web` nor `ui.tokens` was
available in the pinned Arahkan package cache or its installed standard
store. A `.Blood` package resolution probe required fetching the release
repository, which was unavailable in the build environment. The Dashboard
applies the same grouped view tree, light and dark role tokens, and finite
state transitions through DOM and CSS. Stable row keys preserve native form
focus during an SSE refresh. Browser quota meters use the same tested color
roles as the rest of the Dashboard.

[blood-web]: https://github.com/anomalyco/blood/blob/v0.0.25/pkg/ui/web/README.md
