# Headless deployment

`arahkan-daemon --headless` runs the Gateway as a server deployment with
fail-closed startup. Startup refuses to serve unless every requirement
below holds; there is no degraded mode.

## Requirements

- `gateway.control_secret_ref` names the admin token reference.
- Configure `gateway.inference_secret_ref` or at least one enabled,
  unexpired Client API Key. The admin token must differ from all
  inference credentials.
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

Inference requests other than `GET /health` accept the configured
inference token or a Client API Key through `Authorization: Bearer`
or `x-api-key`. The Control Plane uses its own admin and session tokens.

## Client API Keys

Start the Gateway with a writable configuration file. For a new headless
instance, bootstrap it with `gateway.inference_secret_ref` and create a
Client API Key before removing the legacy inference token from the
configuration.

Send the admin token to `GET /api/v1/keys` to obtain the current `seq`
and masked key metadata. Create a key with `POST /api/v1/keys` over
loopback or HTTPS. Use the current sequence as `expected_seq` and set
the allowed Route names and Tier Pool names in the request body.

```json
{
  "expected_seq": 0,
  "label": "IDE",
  "allowed_routes": ["chat"],
  "allowed_tier_pools": []
}
```

Use the `key` from the creation response as the client's credential.
This is the only response containing the full `ark_…` value. The
configuration stores its salted digest. A key can use a listed Route
only when its scope covers the eligible Tier Pools, including those
selected by the active Route Profile. The example grants a Route with
static Targets.

Use `PATCH /api/v1/keys/{id}` to edit the label, scopes, `enabled`,
or `expires_at_ms` (Unix epoch milliseconds). Use `clear_expiry: true`
to remove an expiry. `DELETE /api/v1/keys/{id}` permanently revokes a
key. A revoked identifier remains in the configuration to keep the
listener protected after the last key is revoked.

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
