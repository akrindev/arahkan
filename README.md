<p align="center">
  <img src="docs/assets/arahkan-mark.png" width="112" height="112" alt="Arahkan's crimson arrow with blood drops">
</p>

<h1 align="center">Arahkan</h1>

<p align="center">A local AI Gateway that routes requests across accounts and tracks their live quota.</p>

<p align="center">
  <a href="https://github.com/akrindev/arahkan/releases"><img alt="Latest Gateway preview" src="https://img.shields.io/github/v/release/akrindev/arahkan?include_prereleases&label=Gateway&color=dc2638"></a>
  <a href="https://github.com/akrindev/arahkan/actions/workflows/ci.yml"><img alt="CI on main" src="https://github.com/akrindev/arahkan/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/anomalyco/blood/releases/tag/v0.0.25"><img alt="Blood 0.0.25" src="https://img.shields.io/badge/Blood-0.0.25-dc2638"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-64748b"></a>
</p>

<p align="center">
  <a href="https://github.com/akrindev/arahkan/releases"><strong>Download Arahkan</strong></a> ·
  <a href="#install-with-bun">Install with Bun</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#connect-a-client">Connect a client</a>
</p>

## Install with Bun

Install the Gateway CLI from npm using [Bun](https://bun.sh/). The package supports the same platforms listed below.

```sh
bun add -g arahkan
arahkan --version
arahkan --init
```

`arahkan --init` creates `arahkan.toml` in the current directory. Set `OPENAI_API_KEY` in your terminal as shown in the quick start, then run `arahkan --config arahkan.toml`.

## Download a standalone executable

Open [GitHub Releases](https://github.com/akrindev/arahkan/releases), select the newest Gateway preview, and extract the archive for your platform.

| Platform | Download |
| --- | --- |
| Linux x64 (Ubuntu 26.04 LTS) | `arahkan-linux-x64.tar.gz` |
| macOS 26 (Apple silicon) | `arahkan-macos-arm64.tar.gz` |
| Windows x64 | `arahkan-windows-x64.zip` |

Each archive contains the executable and an `arahkan.toml.example` starter configuration. Release assets include `SHA256SUMS.txt` and GitHub build attestations. Merges to `main` publish numbered Gateway previews once the platform checks pass.

## Quick start

The starter configuration uses OpenAI and defines a Route called `chat` for `gpt-4.1-mini`. The default address is `127.0.0.1:8787`. For a standalone download, open a terminal in the extracted folder and run the commands below. For a Bun install, use the API key assignment and invoke `arahkan --config arahkan.toml` in the directory where you ran `arahkan --init`.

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

In an OpenAI-compatible client, set the **base URL** to `http://127.0.0.1:8787/v1` and the **model** to `chat`. Arahkan reads the upstream API key from the environment that started the Gateway.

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

Edit `arahkan.toml` to add Upstream Accounts, change the models behind a Route, or select a routing strategy. Use Tier Pools to select Targets by billing tier, account tags, and model capabilities. Free Tier Pools require explicit opt-in before falling through to a paid tier. [Tier Pool configuration](docs/tier-pools.md) · [API keys and OAuth](docs/oauth.md)
