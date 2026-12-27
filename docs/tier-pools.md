# Configure Tier Pools

A Tier Pool selects enabled Upstream Accounts by billing tier and tags, then matches Models from each account's Provider catalog. A Route can name Tier Pools in dispatch order.

```toml
[[accounts]]
id = "personal-free"
provider = "gemini"
secret_ref = "env:ARAHKAN_GEMINI_FREE_KEY"
tier = "free"
tags = ["personal"]

[[accounts]]
id = "personal-paid"
provider = "openai"
secret_ref = "env:ARAHKAN_OPENAI_KEY"
tier = "pay-as-you-go"
tags = ["personal"]

[[tier_pools]]
name = "free-tools"
tier = "free"
tags = ["personal"]
tools = true
max_context_tokens = 65536

[[tier_pools]]
name = "paid-tools"
tier = "pay-as-you-go"
tags = ["personal"]
tools = true

[[routes]]
name = "smart"
tier_pools = ["free-tools", "paid-tools"]
```

This Route uses the Free Tier Pool. Cross-tier fallback requires `allow_paid_spillover = true` on the Route. Before sending a response, the Gateway can fall through when the prior tier has zero eligible healthy Targets. When the free pool is exhausted, the Gateway returns HTTP 429 with `x-arahkan-limit-reason: free_pool_exhausted` and includes `Retry-After` when a reset or cooldown deadline is known.

Valid tiers are `free`, `subscription`, `pay-as-you-go`, and `local`. Unknown billing arrangements default to PayAsYouGo. A local Provider can set `default_tier` for its accounts, and an account can override that value with `tier`. Set `tier = "free"` only when that credential is actually confined to free usage.

Pool tags must all match the account. The optional model filters are `tools`, `vision`, `structured_output`, `reasoning`, and `max_context_tokens`. The context filter sets a minimum catalog capacity. The Gateway also checks the request's capabilities and treats its requested output token limit as a lower bound on context capacity. The default `quota-aware` strategy orders Targets by headroom on their tightest Quota Window and breaks ties by lower EWMA latency. Set `strategy` on the Route to use a different ordering within each pool.

A Route Profile can set its own ordered `tier_pools` for the active profile:

```toml
[[route_profiles]]
name = "free-first"
tier_pools = ["free-tools", "paid-tools"]
allow_paid_spillover = true
```

The profile overrides the pool order while respecting the Route's paid-spillover boundary and free primary tier. The example Route remains free-only while its own `allow_paid_spillover` is false. A Route declares either `tier_pools` or static `[[routes.targets]]`.

A custom Provider can add catalog capabilities with `[[providers.model_metadata]]`. Use the model's `id` and the same capability keys as a Tier Pool. If the Provider also declares a `models` list, include the model ID in that list.
