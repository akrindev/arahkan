<p align="center">
  <img src="docs/assets/arahkan-mark.svg" width="112" height="112" alt="Arahkan logo">
</p>

<h1 align="center">Arahkan</h1>

<p align="center">A native AI inference gateway with configurable routing and live quota visibility.</p>

<p align="center">
  <a href="https://github.com/akrindev/arahkan/actions/workflows/ci.yml"><img alt="CI on main" src="https://github.com/akrindev/arahkan/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/anomalyco/blood/releases/tag/v0.0.24"><img alt="Blood 0.0.24" src="https://img.shields.io/badge/Blood-0.0.24-0d9488"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-64748b"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-routing-works">Routing</a> ·
  <a href="#project-status">Roadmap</a>
</p>

Point an inference client at Arahkan and give it a Route name as the model. The Gateway chooses an Upstream Account and model, forwards the request, and tracks usage and quota. Tier Pools can prioritize free or subscription capacity. Free Tier Pools require an explicit opt-in before sending traffic to a paid tier.

## Quick start

The example below builds and runs the Gateway on Linux or macOS. Install [Blood 0.0.24](https://github.com/anomalyco/blood/releases/tag/v0.0.24), a C toolchain with Clang, and Rust with Cargo.

```sh
git clone https://github.com/akrindev/arahkan.git
cd arahkan
blood pkg fetch
bash scripts/build-tls-ffi.sh
mkdir -p target
blood build arahkan.daemon.main -o target/arahkan-daemon
```

Save this as `arahkan.toml` in the project directory. The config uses the built-in OpenAI Provider and reads its key from the environment.

```toml
[[accounts]]
id = "openai-main"
provider = "openai"
secret_ref = "env:OPENAI_API_KEY"

[[routes]]
name = "chat"

[[routes.targets]]
account = "openai-main"
model = "gpt-4.1-mini"
```

Set `OPENAI_API_KEY` in the shell that starts the Gateway.

```sh
./target/arahkan-daemon --config arahkan.toml
```

From another terminal, check the Gateway and send a request through the `chat` Route.

```sh
curl -fsS http://127.0.0.1:8787/health

curl -fsS http://127.0.0.1:8787/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"chat","messages":[{"role":"user","content":"Say hello in one sentence."}]}'
```

For an OpenAI-compatible client, set its base URL to `http://127.0.0.1:8787/v1` and its model to `chat`.

## How routing works

| Concept | What it controls |
| --- | --- |
| **Route** | The virtual model name the client sends and the strategy used to choose a Target. |
| **Target** | One Upstream Account paired with a model on its Provider. |
| **Tier Pool** | A set of eligible Targets selected by billing tier, account tags, and model capabilities. |
| **Quota Window** | Remaining capacity and reset time for a usage limit on an account or Target. |

The Gateway streams requests on the matching dialect without reserializing the payload when it can. It translates across supported dialects and can fail over before the first response byte. [Tier Pool configuration](docs/tier-pools.md) · [Provider credentials and OAuth](docs/oauth.md)

## Project status

Arahkan is in early v0.1 development. The Gateway supports inference routing, live quota tracking, and a SQLite Usage Ledger. The roadmap covers the unified Control Plane, Web Dashboard, native Notch Bar, and release packaging. [v0.1 specification](https://github.com/akrindev/arahkan/issues/23)

Development uses `blood test` for the inner loop and `blood check`, `blood lint`, and a daemon build before merge. GitHub Actions checks the Gateway on Linux, macOS, and Windows. [CI workflow](.github/workflows/ci.yml) · [Open issues](https://github.com/akrindev/arahkan/issues)
