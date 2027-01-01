# Connect an Upstream Account with OAuth

Configure a Provider with documented OAuth endpoints and a registered OAuth client. Arahkan uses HTTPS for the Provider API and OAuth endpoints. The examples below use placeholder URLs and a placeholder client ID.

```toml
[gateway]
control_secret_ref = "env:ARAHKAN_CONTROL_TOKEN"
privacy_mode = true

[[providers]]
id = "example"
dialect = "openai_chat"
base_url = "https://api.example.com"
auth_kind = "bearer"

[providers.oauth]
authorize_url = "https://login.example.com/oauth/authorize"
device_url = "https://login.example.com/oauth/device/code"
token_url = "https://login.example.com/oauth/token"
client_id = "registered-client-id"
scopes = ["inference"]

[[accounts]]
id = "example-work"
provider = "example"
secret_ref = "example:work-oauth"
label = "Work account"

[accounts.oauth]
# Optional overrides for this Upstream Account.
# client_id = "another-registered-client-id"
# client_secret_ref = "env:EXAMPLE_OAUTH_CLIENT_SECRET"
# client_secret_auth = "client_secret_post"
# scopes = ["inference"]
```

Keep `[accounts.oauth]` to opt this account into OAuth. Repeat `[[accounts]]` with a distinct `id` and writable `secret_ref` for each sign-in. The Gateway stores and rotates a single token bundle at that reference. The `env:` and `file:` backends are read-only and can supply the Control Plane bearer or a client secret. Use a separate reference for each OAuth token bundle.

Client secrets use HTTP Basic by default. Set `client_secret_auth = "client_secret_post"` when the Provider registers the client for form-body authentication.

On Linux without a writable desktop keyring, set `ARAHKAN_VAULT_PATH` and supply the vault key through `ARAHKAN_VAULT_KEY_FILE` or `ARAHKAN_VAULT_KEY`. The account label in login responses becomes `Upstream Account` when Privacy Mode is enabled.

## Start and track authorization

Send a JSON object with `action` and `account_id` to `POST /api/v1/oauth`. Include the configured Control Plane bearer in the `Authorization` header. For example, the following body starts Device Authorization.

```json
{"action":"start_device","account_id":"example-work"}
```

| Action | Behavior |
| --- | --- |
| `start_code` | Returns `authorize_url` for an Authorization Code + PKCE login. Open it in a browser on the Gateway host. The Provider must allow a variable-port IPv4 loopback redirect at `http://127.0.0.1:<port>/oauth/callback`. |
| `start_device` | Returns the verification URI and user code. Open `verification_uri_complete` when supplied, or open `verification_uri` and enter the returned `user_code`. The Gateway polls the Provider while the login is pending. This flow works when the browser runs on a different host. |
| `status` | Checks progress and reports `authenticated`, `expired`, `failed`, or `needs_reauth` when applicable. A client can check status while the Gateway polls independently. |
| `submit_code` | Completes a pending `start_code` flow manually. Include the `code` and `state` from the same callback URL as top-level JSON fields. This applies when the browser can show the callback URL but cannot reach the loopback listener. |

The callback listener binds to `127.0.0.1` on a temporary port. OAuth login responses carry only verification details and account status. The Gateway exchanges and refreshes tokens over HTTPS and saves them in SecretStore.

Account status changes appear on the Control Plane event stream. The snapshot's `needs_reauth` list preserves the state for clients that reconnect after a grant was revoked.

## Use a Provider with an API key

An account can reference any built-in Provider (`openai`, `anthropic`, `gemini`, `openrouter`, `groq`, `deepseek`, `mistral`, `xai`, `together`, `fireworks`, `ollama`, or `lmstudio`) without a local Provider entry. For cloud Providers, set the account's `secret_ref` to its API key reference and omit `[accounts.oauth]`; the Gateway supplies the official HTTPS endpoint and API key header. Loopback Providers (`ollama`, `lmstudio`) default to `http://127.0.0.1`, `auth_kind = "none"`, and `tier = "local"`. See [Built-in Providers](providers.md) for the full catalog.

Declare a custom endpoint under `[[providers]]` with an ID, dialect, `base_url`, and optional `auth_kind`. Local `models` and `quota_headers` override the Limit Feed metadata for that Provider. The supported quota-header settings are `openai`, `anthropic`, and `none`.
