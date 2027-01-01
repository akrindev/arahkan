# Arahkan

Arahkan is a native multiplatform AI router and inference gateway that routes model requests across providers, tracks live usage budgets, and surfaces controls through desktop, web, and mobile interfaces.

## Language

### Routing Core

**Gateway**:
The local daemon or headless server instance of Arahkan that receives client inference requests, executes a **Route**, tracks quota consumption, and serves the **Control Plane** to every user surface.
_Avoid_: Proxy, router daemon, server

**Provider**:
An upstream AI inference vendor defined by its wire protocol dialect and base endpoint.
_Avoid_: Vendor, backend, service

**Upstream Account**:
A single authentication identity registered under one **Provider**, carrying its own usage quota and health state.
_Avoid_: Key, connection, token

**Target**:
A specific pairing of one **Upstream Account** and one model identifier on its **Provider** capable of serving an inference request.
_Avoid_: Endpoint, candidate, node

**Route**:
A virtual model name accepted by the **Gateway** that maps to an ordered or weighted set of **Targets** governed by one selection strategy and failover policy.
_Avoid_: Combo, alias, group, pipeline

**Route Profile**:
An active routing preset switchable from the **Notch Bar**, **Dashboard**, or **OS Widget** that overrides default **Route** strategies globally.
_Avoid_: Mode, preset, workspace

**Tier Pool**:
A named, tier-scoped collection of **Targets** dynamically matched by billing tier and model capabilities that a **Route** evaluates behind an explicit paid-spillover boundary.
_Avoid_: Free bucket, fallback group, account pool

### Quota & Observability

**Quota Window**:
A single tracked usage limit scoped to an **Upstream Account** or **Target** over a fixed, rolling, billing, or balance period, carrying remaining capacity, reset time, and observation confidence.
_Avoid_: Rate limit, bucket, quota bar

**Usage Ledger**:
The persistent metadata record of completed inference requests, token counts, latencies, and estimated costs maintained by the **Gateway** without storing prompt or completion bodies.
_Avoid_: Request log, billing log, history table

**Limit Feed**:
A portable, versioned dataset supplying baseline **Provider** catalog metadata, model capabilities, reference token pricing, and **Quota Window** definitions beneath local user overrides.
_Avoid_: Pricing table, quota config, catalog JSON

### Control & Sync

**Client API Key**:
An inference credential issued by the **Gateway** to a client, scoped to specific **Routes** and **Tier Pools**.

**Control Plane**:
The authenticated management and live-state interface exposed by the **Gateway** for observing **Quota Windows**, inspecting the **Usage Ledger**, switching **Route Profiles**, and managing configuration across every user surface, kept separate from the inference request path.
_Avoid_: Admin API, management server, IPC daemon

**Gateway Target**:
A configured connection endpoint representing one local or remote **Gateway** instance with isolated credentials, **Quota Windows**, **Usage Ledger**, and routing configuration.
_Avoid_: Workspace, cluster, server profile

### User Surfaces

**Dashboard**:
The full-window management surface on desktop and web for configuring **Providers**, **Upstream Accounts**, **Routes**, **Quota Window** budgets, and **Notch Bar** preferences.
_Avoid_: Main window, web UI, admin panel, settings window

**Notch Bar**:
An always-available floating glass surface anchored to a customizable desktop screen edge or hardware notch that expands on interaction to display remaining **Upstream Account** quota, switch **Route Profiles**, and expose quick controls.
_Avoid_: Desktop widget, taskbar, overlay

**OS Widget**:
A passive, platform-native surface integrated into the host operating system's widget system that displays remaining **Upstream Account** quota and triggers quick actions without opening the main window.
_Avoid_: Notch, floating bar, dashboard
