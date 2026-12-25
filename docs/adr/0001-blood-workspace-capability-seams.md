# Blood workspace capability seams for the Core Gateway

The Arahkan Core Gateway splits into three pure, zero-capability (`caps: []`) Blood workspace packages (`pkg/domain`, `pkg/protocol`, `pkg/router`), one effectful orchestration package (`pkg/gateway`) sitting behind three explicit adapter seams (`UpstreamTransport`, `SecretStore`, `QuotaStore`), and a thin binary entry point (`apps/daemon`) that wires production layers at the root `provide` block. Enforcing `caps: []` at the compiler manifest level prevents network, filesystem, or clock calls from leaking into routing, protocol translation, or circuit-breaker state machines, keeping all core invariants verifiable with deterministic unit tests, property tests, and `pkg/verify` model checking across every target platform.

## Considered Options

- **Single monolithic gateway package with ambient host capabilities**: Simpler manifest setup initially, but allows I/O dependencies to creep into routing and translation logic and blocks reuse inside single-threaded WebAssembly or constrained Android `cdylib` targets.
- **Per-strategy and per-dialect micro-packages**: Introduces shallow pass-through interfaces across many manifests without creating real variation seams, increasing boilerplate and reducing locality.

## Consequences

- Every platform target (desktop daemon, headless server, Web WASM, Android `cdylib`) can depend on `pkg/domain`, `pkg/protocol`, and `pkg/router` with zero FFI or OS-capability grants.
- Production TLS/Keychain FFI adapters and platform UI hosts live in isolated sibling workspace packages (`pkg/platform-*`, `apps/*`), preventing Blood `v0.0.23` FFI link constraints (such as Android sharing the `.Linux` link section) from contaminating the core build.
