# Canonical IR translation with same-dialect fast pass-through

The **Gateway** normalizes cross-dialect inference traffic (OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and Gemini) through a single pure Canonical Request/Response Intermediate Representation (`pkg/protocol`), while executing a zero-re-serialization fast pass-through whenever the client dialect matches the selected **Target** dialect. Failover and retries occur exclusively before the first response byte or SSE event reaches the client; once streaming begins, an upstream failure terminates the stream with an explicit error event rather than replaying or splicing responses silently.

## Considered Options

- **Direct pairwise N×N translators**: Avoids an intermediate model for two dialects, but scales quadratically as additional client and **Provider** dialects are added and scatters tool-call, reasoning-block, and usage extraction logic.
- **Always normalize through Canonical IR (no pass-through)**: Simplifies the dispatch path, but adds unnecessary JSON parse/re-encode latency and risks dropping vendor-specific extension fields even when client and **Target** share the same dialect.

## Consequences

- Same-dialect traffic preserves vendor extension fields losslessly while still tapping response headers and streaming usage frames for quota accounting.
- Cross-dialect requests map core capabilities explicitly (messages, system prompts, tool calls/results, multimodal images, structured JSON schemas, reasoning/thinking effort, stop sequences, usage and cached token metrics), emit structured diagnostic warnings when dropping unsupported vendor fields by default, and support `strict_capabilities = true` per **Route** to skip incompatible **Targets**.
- Pre-first-byte failover combined with per-**Route** connect/TTFB timeouts (`15s` default) and idle chunk timeouts (`60s` default) prevents duplicate partial generations from corrupting client IDE streams.
