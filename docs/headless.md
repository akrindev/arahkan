# Headless deployment

`arahkan-daemon --headless` runs the Gateway as a server deployment with
fail-closed startup. Startup refuses to serve unless every requirement
below holds; there is no degraded mode.

## Requirements

- `gateway.control_secret_ref` names the admin token reference.
- `gateway.inference_secret_ref` names a different inference token
  reference. The resolved values must also differ.
- Every enabled Upstream Account secret (and OAuth client secret, when
  configured) resolves to a non-empty value at startup.
- Secret references use an explicit headless backend:
  - `env:NAME` reads an environment variable (a companion `NAME_FILE`
    variable may point at a secret file instead),
  - `file:/path` reads a secret file,
  - credential-store references require the AEAD vault
    (`ARAHKAN_VAULT_PATH` plus `ARAHKAN_VAULT_KEY` or
    `ARAHKAN_VAULT_KEY_FILE`) on Linux. A desktop keyring session does
    not count as a headless backend. macOS Keychain and Windows DPAPI
    remain valid native backends on those platforms.
- A non-loopback `gateway.host` or `control_plane.host` requires inbound
  TLS through `gateway.tls_cert_path` and `gateway.tls_key_path`. Plain
  HTTP on a non-loopback bind is always refused.
- A non-loopback `control_plane.host` also requires an explicit
  `control_plane.port` different from `gateway.port`.

`--no-web-ui` selects API-only deployment. Without it, the Dashboard
bundle shipped beside the binary is served same-origin on `GET /` of
the Control Plane listener, including behind inbound TLS.

## Inbound TLS

When `tls_cert_path` and `tls_key_path` are set, the public sockets
terminate TLS with the audited `rustls-ffi` stack and splice decrypted
bytes to internal listeners that stay bound to `127.0.0.1`. The internal
Control Plane listener never binds a non-loopback address; remote
Control Plane access exists only through the TLS-terminating socket.
The certificate and key are validated as a matching pair before any
listener binds, and a failed handshake never falls back to plaintext.

Inference requests (except `GET /health`) require the inference token
as `Authorization: Bearer <token>` or `x-api-key: <token>` whenever
`inference_secret_ref` is configured, in headless and local mode alike.
Control Plane requests require the admin token (or a session token) as
before.

## Example

See `docs/examples/arahkan-headless.toml`. With secrets in the
environment:

```sh
export ARAHKAN_ADMIN_TOKEN=...
export ARAHKAN_INFERENCE_TOKEN=...
export OPENAI_API_KEY=...
./arahkan-daemon --headless --no-web-ui --config arahkan.toml
curl -k https://127.0.0.1:8787/health
curl -k https://127.0.0.1:8787/v1/models \
  -H "Authorization: Bearer $ARAHKAN_INFERENCE_TOKEN"
```

## Behind a reverse proxy

Loopback binds without TLS stay valid in headless mode, so a reverse
proxy on the same host may terminate TLS and forward to
`127.0.0.1:8787`. Inference and admin authentication still apply.
Binding a non-loopback address without `tls_cert_path` and
`tls_key_path` is refused even behind a proxy; keep the Gateway on
loopback in that topology.

## Container image

Stage 0 releases publish a multi-arch image with the static musl binary
on `scratch`:

```sh
docker run --rm \
  -v "$PWD/arahkan.toml:/etc/arahkan/arahkan.toml:ro" \
  -v "$PWD/tls:/etc/arahkan/tls:ro" \
  -e ARAHKAN_ADMIN_TOKEN -e ARAHKAN_INFERENCE_TOKEN -e OPENAI_API_KEY \
  -p 8787:8787 \
  ghcr.io/akrindev/arahkan:<version>
```

The image entrypoint is `--headless --no-web-ui --config
/etc/arahkan/arahkan.toml` and runs as uid/gid 65532. Mounted config and
TLS files must be readable by that user. Outbound provider TLS verifies
against the bundled CA store (`SSL_CERT_FILE`), or
`gateway.custom_ca_bundle` when configured.
