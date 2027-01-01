# Built-in Providers

Arahkan ships compiled-in defaults for 12 official Providers so `[[accounts]]` entries can reference them without declaring an explicit `[[providers]]` block in `arahkan.toml`.

## Compiled-in catalog

| Provider ID | Dialect | Compiled-in `base_url` | Auth kind | Default tier | Quota headers |
| --- | --- | --- | --- | --- | --- |
| `openai` | `openai_chat` | `https://api.openai.com` | `bearer` | `pay-as-you-go` | `openai` |
| `anthropic` | `anthropic_messages` | `https://api.anthropic.com` | `x_api_key` | `pay-as-you-go` | `anthropic` |
| `gemini` | `gemini` | `https://generativelanguage.googleapis.com` | `x_goog_api_key` | `pay-as-you-go` | auto |
| `openrouter` | `openai_chat` | `https://openrouter.ai/api/v1` | `bearer` | `pay-as-you-go` | `openai` |
| `groq` | `openai_chat` | `https://api.groq.com/openai/v1` | `bearer` | `pay-as-you-go` | `openai` |
| `deepseek` | `openai_chat` | `https://api.deepseek.com/v1` | `bearer` | `pay-as-you-go` | `openai` |
| `mistral` | `openai_chat` | `https://api.mistral.ai/v1` | `bearer` | `pay-as-you-go` | `openai` |
| `xai` | `openai_chat` | `https://api.x.ai/v1` | `bearer` | `pay-as-you-go` | `openai` |
| `together` | `openai_chat` | `https://api.together.xyz/v1` | `bearer` | `pay-as-you-go` | `openai` |
| `fireworks` | `openai_chat` | `https://api.fireworks.ai/inference/v1` | `bearer` | `pay-as-you-go` | `openai` |
| `ollama` | `openai_chat` | `http://127.0.0.1:11434/v1` | `none` | `local` | `none` |
| `lmstudio` | `openai_chat` | `http://127.0.0.1:1234/v1` | `none` | `local` | `none` |

All cloud presets use official HTTPS endpoints and default to `pay-as-you-go` so Tier Pools fail closed unless an account is explicitly tagged `tier = "free"`. Loopback presets (`ollama`, `lmstudio`) target `127.0.0.1`, require no `secret_ref` (`auth_kind = "none"`), and default to `local`.

## Quick examples

Reference any cloud or local built-in Provider directly from `[[accounts]]`:

```toml
[[accounts]]
id = "groq-free"
provider = "groq"
secret_ref = "env:GROQ_API_KEY"
tier = "free"

[[accounts]]
id = "openrouter-main"
provider = "openrouter"
secret_ref = "env:OPENROUTER_API_KEY"

[[accounts]]
id = "ollama-local"
provider = "ollama"
```

## Baseline Limit Feed and security boundary

Each built-in Provider includes curated baseline model entries (capabilities, `max_context_tokens`, reference USD token pricing, and cloud baseline Quota Windows) inside the compiled-in `limit_feed_v1` dataset. Reference pricing is intended as a baseline and can be refined by a cached HTTPS Limit Feed (`gateway.limit_feed_url`) or local `[[limit_overrides]]` entries.

Per ADR 0009, remote `limit_feed_v1` JSON supplies non-sensitive metadata only and is rejected if it attempts to set or override `base_url`, OAuth URLs, or authentication fields. To customize a built-in Provider endpoint, headers, or model list locally, declare a matching `[[providers]]` entry in `arahkan.toml`; non-loopback `http://` endpoints with credentials remain refused.
