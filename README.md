<p align="center">
  <img src="docs/assets/arahkan-mark.png" width="112" height="112" alt="Arahkan's crimson arrow with blood drops">
</p>

<h1 align="center">Arahkan</h1>

<p align="center">A local AI Gateway that routes requests across accounts and tracks their live quota.</p>

<p align="center">
  <a href="https://github.com/akrindev/arahkan/releases"><img alt="Latest Gateway preview" src="https://img.shields.io/github/v/release/akrindev/arahkan?include_prereleases&label=Gateway&color=dc2638"></a>
  <a href="https://github.com/akrindev/arahkan/actions/workflows/ci.yml"><img alt="CI on main" src="https://github.com/akrindev/arahkan/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/anomalyco/blood/releases/tag/v0.0.28"><img alt="Blood 0.0.28" src="https://img.shields.io/badge/Blood-0.0.28-dc2638"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-64748b"></a>
</p>

<p align="center">
  <a href="https://github.com/akrindev/arahkan/releases"><strong>Download Arahkan</strong></a> ·
  <a href="#install-the-gateway">Install the Gateway</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#connect-a-client">Connect a client</a>
</p>

## Install the Gateway

With Node.js and npm installed, run:

```sh
npm install -g arahkan
arahkan
```

In a second terminal, run `arahkan ui` and open the link it prints. To save Dashboard changes, run `arahkan --init` in a writable directory and start the Gateway there. This creates an OpenAI starter configuration that you can edit for your providers and routes.

`bun add -g arahkan` also installs the command when Node.js is available. With Bun alone, run `bunx --bun arahkan` and `bunx --bun arahkan ui`. Keep optional dependencies enabled so the package manager installs the native Gateway for your OS and CPU.

## Download a standalone executable

Open [GitHub Releases](https://github.com/akrindev/arahkan/releases) and choose the package for your platform.

| Platform | Desktop or Gateway download |
| --- | --- |
| Linux x64 (Ubuntu 26.04 LTS) | Extract the `linux-x64.tar.xz` Gateway archive |
| macOS 26 (Apple silicon) | Open the `macos-arm64.dmg` and drag Arahkan to Applications, or extract the `macos-arm64.tar.xz` CLI archive |
| Windows x64 | Run the `windows-x64.msi` and open Arahkan from Start, or extract the `windows-x64.zip` portable archive |

The CLI archives contain `arahkan-daemon` and `arahkan.toml.example`. The macOS desktop app starts its bundled Gateway from `Arahkan.app/Contents/MacOS`. On Windows, the Start shortcut launches Desktop. For a saved routing configuration, start the Gateway with your config file using the CLI steps below, then open Desktop to attach to it.

Release assets include `SHA256SUMS.txt` and GitHub build attestations. Merges to `main` publish numbered Gateway previews once the platform checks pass.

## Quick start

The starter configuration uses OpenAI and defines a Route called `chat` for `gpt-6-luna`. The default address is `127.0.0.1:8787`. If you downloaded a CLI archive, open a terminal in the extracted folder and run the commands below. For a package-manager install, run `arahkan --init`, set the API key in that terminal, then run `arahkan --config arahkan.toml` from the same directory.

**Linux or macOS**

```sh
cp arahkan.toml.example arahkan.toml
export OPENAI_API_KEY='your-openai-api-key'
./arahkan-daemon --version
./arahkan-daemon --config arahkan.toml
```

**Windows PowerShell**

```powershell
Copy-Item arahkan.toml.example arahkan.toml
$env:OPENAI_API_KEY = 'your-openai-api-key'
.\arahkan-daemon.exe --version
.\arahkan-daemon.exe --config arahkan.toml
```

## Connect a client

Use `arahkan connect` (or `arahkan-daemon connect`) to point supported coding tools (`claude-code`, `codex`, `aider`, `cursor`, `cline`, `opencode`, `zed`) at the local Gateway with automatic owner-only backups and rollback:

```sh
arahkan connect --list
arahkan connect claude-code --route chat --print-only
arahkan connect claude-code --route chat
arahkan connect claude-code --restore
```

Pass `--base-url <url>` to override the Gateway address from `arahkan.toml`, `--token-env <VAR>` or `--token <val>` for an optional local inference token, and `--print-only` / `--dry-run` to preview changes without modifying disk. `arahkan connect` only writes the local Gateway URL, Route, and optional local inference token reference; it never reads or modifies upstream provider credentials or tool subscription auth files.

In any other OpenAI-compatible client, set the **base URL** to `http://127.0.0.1:8787/v1` and the **model** to `chat`. Arahkan reads the upstream API key from the environment that started the Gateway.

In a second terminal, send a request to confirm your setup. On Linux or macOS:

```sh
curl -fsS http://127.0.0.1:8787/health
curl -fsS http://127.0.0.1:8787/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"chat","messages":[{"role":"user","content":"Say hello in one sentence."}]}'
```

In Windows PowerShell:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/health
$body = @{ model = 'chat'; messages = @(@{ role = 'user'; content = 'Say hello in one sentence.' }) } | ConvertTo-Json -Depth 4
Invoke-RestMethod http://127.0.0.1:8787/v1/chat/completions -Method Post -ContentType 'application/json' -Body $body
```

## Configure routing

Edit `arahkan.toml` to add Upstream Accounts, change the models behind a Route, or select a routing strategy. Use Tier Pools to select Targets by billing tier, account tags, and model capabilities. Free Tier Pools require explicit opt-in before falling through to a paid tier. [Built-in Providers](docs/providers.md) · [Tier Pool configuration](docs/tier-pools.md) · [API keys and OAuth](docs/oauth.md)

## Control Plane API

The Gateway serves inference on the configured `host:port` listener
and an authenticated Control Plane on a separate loopback listener
bound to `127.0.0.1` on an ephemeral port, published in the owner-only
`runtime.json` discovery file. The `/api/v1/*` routes exist only on
that Control Plane listener, not on the inference listener. The Web
Dashboard is served same-origin on `GET /` of that Control Plane
listener from the `web/` bundle shipped with every distribution and
resolved relative to the executable, not the working directory
(`--no-web-ui` disables it; `ARAHKAN_WEB_ROOT` overrides the bundle
directory). A pairing session reads every section and may switch the
Route Profile, toggle an Upstream Account, and enable Privacy Mode;
Provider, Route, budget, credential, and other settings editing
requires an admin bearer token and is shown read-only with that
explanation instead of a form the Gateway would reject. `arahkan ui`
prints a pairing URL with a one-time code in the fragment, and pairing
also works through the CLI (`arahkan pair [--ttl 5m]`) and the API
below. Append `&section=routes` to a pairing link to open Routes after
pairing. The Dashboard clears the pairing code from the address bar
and keeps the session in memory unless **Remember session in this tab**
is selected. Gateway Target selection is likewise not wired into
the daemon yet; the target store is a hardened persistence seam only,
so no endpoint switches the active Gateway Target.

Authentication uses `Authorization: Bearer <token>`; credentials in the
query string are rejected. Two principals exist:

- **Admin**: the token published in the owner-only `runtime.json`
  discovery file, or the legacy `gateway.control_secret_ref` secret
  when configured. Admin may perform every operation, including
  issuing pairing codes, OAuth login, secret writes, and destructive
  configuration changes. Rotating `control_secret_ref` replaces the
  accepted legacy secret immediately.
- **Session**: a one-hour token obtained by exchanging a one-time
  pairing code (default lifetime five minutes, at most one hour) at
  `POST /api/v1/auth/exchange`. Sessions may read state, switch the
  Route Profile, toggle an Upstream Account, and enable Privacy Mode.
  Everything else requires admin. `POST /api/v1/auth/logout` revokes
  the session and closes its event streams.

| Endpoint | Methods | Notes |
| --- | --- | --- |
| `/api/v1/health` | GET | Version, sequence, active profile |
| `/api/v1/snapshot` | GET | Quota and usage state |
| `/api/v1/events` | GET | Server-Sent Events stream |
| `/api/v1/auth/pair` | POST | Admin only; issues a one-time pairing code |
| `/api/v1/auth/exchange` | POST | Exchanges a pairing code for a session |
| `/api/v1/auth/logout` | POST | Revokes the caller's session |
| `/api/v1/oauth` | POST | Admin only; OAuth login management |
| `/api/v1/profile` | GET, PUT, POST | Route Profile; switches are runtime-only |
| `/api/v1/providers` | GET, PUT, POST | Provider configuration |
| `/api/v1/providers/{id}` | DELETE | Refused while accounts reference it |
| `/api/v1/accounts` | GET, PUT, POST | Upstream Accounts; secrets are write-only |
| `/api/v1/accounts/{id}` | PATCH, DELETE | PATCH toggles `enabled` |
| `/api/v1/routes` | GET, PUT, POST | Route configuration |
| `/api/v1/routes/{name}` | DELETE | |
| `/api/v1/budgets` | GET, PUT | Budget configuration |
| `/api/v1/config` | GET, PUT | Gateway settings, CORS, Privacy Mode |

Configuration writes accept an optional `expected_seq`; a stale value
fails with `409` and the latest sequence. Request bodies are capped at
256 KiB, and malformed bodies fail with `400` without disturbing the
Gateway. Configuration edits persist to the `--config` file; a Gateway
started without one refuses edits with `503 config_not_persistent`
instead of applying them only in memory. Secret values submitted
through the API are stored in the credential store and never returned
by any view, snapshot, event, or persisted config file; submission
requires a loopback or HTTPS origin.

Cross-origin browser access is opt-in through
`control_plane.cors_allow_origins` (HTTPS or loopback origins only) in
`arahkan.toml`. Private Network Access preflight is answered only when
`control_plane.allow_private_network = true`.

## Headless deployment

`arahkan-daemon --headless --no-web-ui --config arahkan.toml` runs the
Gateway as a server with fail-closed startup: distinct admin and
inference tokens, an explicit env/file/vault secret backend, and inbound
TLS (`gateway.tls_cert_path` / `gateway.tls_key_path`) for any
non-loopback bind. Plain HTTP on a non-loopback address is always
refused. See [Headless deployment](docs/headless.md) and
`docs/examples/arahkan-headless.toml`.
