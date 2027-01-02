# Arahkan design system

Arahkan uses a Blood-dark instrument-panel style for the Dashboard. Warm black, crisp type and a single crimson accent make routing choices and observed activity easy to find. Light mode uses archival paper tones with the same hierarchy. The design starts from the approved Blood-dark Dashboard prototype and the [Blood site](https://blood-lang.org/). The prototype's figures illustrate layout with demo data.

**Energy 2 / Rhythm 2 / Motion 2.** Each view has one focal point. A short status strip, a full-width working area and compact detail rows give the screens a consistent rhythm. Crimson selection rules and the solid-and-hatched quota meter carry the visual identity. Motion explains changes in Gateway data.

## Color and contrast

Support System, Light and Dark. Follow the platform preference in System and persist the selected theme independently of the session. Use these opaque colors for Dashboard surfaces. Verify contrast on the composited surface wherever a native treatment adds transparency.

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--canvas` | `#0B0909` | `#F4F3EE` | Page ground |
| `--sidebar` | `#100D0D` | `#EEECE5` | Navigation ground |
| `--surface` | `#131010` | `#FFFFFF` | Working panel |
| `--elevated` | `#1B1515` | `#FBFAF7` | Dialog, menu and header surface |
| `--selected` | `#29181A` | `#F5E5E4` | Selection tint with a visible rule, check or border |
| `--divider` | `#2B2424` | `#DDD5CB` | Decorative hairline |
| `--control` | `#776565` | `#8A796D` | Required control boundary and meter outline |
| `--text` | `#F3EFE6` | `#1A1313` | Primary ink |
| `--muted` | `#B3A89F` | `#5C5149` | Secondary copy, axes and metadata |
| `--crimson` | `#E01E32` | `#C8102E` | Primary fill, chart stroke, used quota and brand mark |
| `--on-crimson` | `#FFFFFF` | `#FFFFFF` | Text and icons on primary fill |
| `--accent` | `#FF5A6A` | `#B30D28` | Links, selection rules, focus and labeled errors |
| `--ready` | `#8FC97F` | `#2B752F` | Confirmed healthy state |
| `--warning` | `#E8B44A` | `#8A5A00` | Limits, cooldown and risk |
| `--info` | `#9DB8E8` | `#365890` | Informational state |
| `--logo-accent` | `#ED9B76` | `#A74627` | Active or selected Provider mark |
| `--quota-hatch` | `#342124` | `#DBBFC0` | Decorative remaining-quota pattern within an outlined track |

WCAG 2.x sRGB relative luminance was recalculated for the solid colors. Target at least **4.5:1** for ordinary text and **3:1** for large text, meaningful graphics, required control boundaries and focus. Each minimum below covers canvas, sidebar, surface, elevated and selected unless the pairing gives a specific background.

| Pairing | Dark | Light |
| --- | ---: | ---: |
| Primary ink, minimum | 14.76:1 | 15.01:1 |
| Secondary ink, minimum | 7.27:1 | 6.31:1 |
| Accent ink or focus, minimum | 5.58:1 | 5.73:1 |
| Ready / Warning / Info ink, respective minima | 8.73 / 8.92 / 8.43:1 | 4.67 / 4.86 / 5.82:1 |
| Selected Provider mark, minimum | 7.70:1 | 4.85:1 |
| Control outline, minimum | 3.09:1 | 3.42:1 |
| Crimson fill or chart stroke, minimum | 3.55:1 | 4.82:1 |
| White ink on crimson fill | 4.77:1 | 5.88:1 |
| Crimson used fill against remaining hatch | 3.17:1 | 3.43:1 |

Use `--accent` for small crimson text and `--on-crimson` on crimson fills. Place a 2 px focus ring in `--accent` with a 3 px offset against the surrounding neutral surface. Use a neutral separating gap or the platform focus color where an adjoining fill would weaken contrast. Reserve dividers, tint and hatching for secondary cues. Pair states with text and an icon, pattern or position as appropriate. In forced colors, preserve boundaries, arrows and focus using system colors and retain the labels.

## Type, spacing and icons

- Use `system-ui, -apple-system, "Segoe UI", sans-serif` for titles, explanatory copy and forms. Use `ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", monospace` for identifiers, commands, device codes and aligned figures. System fonts keep setup copy readable and the Dashboard usable offline. Apply tabular numerals to quantities and countdowns and right-align comparable figures.
- Use 20 px semibold page titles, 14 px body at 1.5 line height, 16 px minimum field text, 28 px KPI figures and 11–12 px uppercase monospace labels with 0.08 em tracking for short column labels. Use scalable text units and sentence case for actions and help.
- Use the 4, 8, 12, 16, 24 and 32 px spacing scale, with 2 px radius for meters and chips, 6 px for controls and 8 px for panels and dialogs. Use flat panels and 1 px rules to group instruments. Use a solid elevated surface for interruption or focus. Native Notch Bar glass is reserved for the floating surface anchored over other content.
- Use 16–18 px monochrome Provider logos in a fixed 24 px slot beside the name. Vendor inline `currentColor` paths from [Lobe Icons](https://github.com/lobehub/lobe-icons), `@lobehub/icons-static-svg` v1.107.0, and retain the MIT notice. The registry resolves local assets with zero network requests. Use a two-letter monogram for custom Providers and a neutral glyph for identities masked by Privacy Mode. The standard color is `--text` or `--muted`. `--logo-accent` marks selection or confirmed activity.
- Map Codex to `codex.svg`, ChatGPT and the OpenAI API to `openai.svg`, Claude Code to `claude.svg`, the Anthropic API to `anthropic.svg`, Gemini CLI to `geminicli.svg`, the Gemini API to `gemini.svg`, Antigravity to `antigravity.svg`, Grok Build to `grok.svg`, the xAI API to `xai.svg`, DeepSeek to `deepseek.svg`, and OpenCode Go and Zen to `opencode.svg`.
- Use 16 px line icons with a 1.75–2 px stroke for navigation, state and actions. Hide redundant marks from assistive technology. Give icon-only buttons an accessible name and a visible label where space permits. Use arrows to show routing direction or an action that opens another destination.

## Dashboard hierarchy and language

Use six destinations: Overview, Providers, Routes, Usage, Access and Settings. Use a 208 px reference sidebar and a 48 px reference top bar on desktop. The header owns Control Plane status, data freshness and session actions. Put the technical address and diagnostics in Settings and place `Retry connection` beside stale status where recovery is needed. Preserve direct links, the requested destination through pairing and a clear focus target after navigation. Keep `Remember session in this tab` unchecked by default and explain the reload behavior. Describe individual permissions of paired sessions, including existing account toggles and Route Profile switching where allowed.

Use [GLOSSARY.md](GLOSSARY.md) terms in code, contracts and documentation. UI labels may use `Account` for Upstream Account, `Account + model` for Target, `Model name for clients` for the Route name in Access, and `Rate limits & quota` for the Usage section. Introduce a term where someone makes a decision with it. Retention settings describe request metadata in the Usage Ledger. Privacy Mode confirmation describes its effect on other surfaces attached to that Gateway and identifies who can turn it off.

| Destination | Focal point and disclosure |
| --- | --- |
| Overview | Show the next actionable condition. An empty Gateway leads to its first account and Route setup, and a configured Gateway leads with a Route-blocking issue or prioritized budget warning when present. Show the Route Profile switch only when Routes exist and multiple profiles can be selected. Add traffic and recent activity only when the Control Plane supplies the data. Label demo data. |
| Providers | Show compact Provider rows with name, logo, supported auth method, account count and one action. Expand for Upstream Accounts and details. Differentiate identity, enabled state, credential state and quota observations. |
| Routes | Show what the client sends and which Account + model pairs the Route can select. Explain priority, weight or the relevant strategy in place. A static Route without a Tier Pool omits the spillover branch. Where spillover applies, show its policy and observed state with a labeled dashed branch. |
| Usage | Lead with one row per Upstream Account. Show the Gateway's reported bottleneck where available, including scope, unit, capacity, reset time and zone, source and freshness. Expand for every Quota Window. Present balances in currency and distinguish estimates, measured zero, unknown, stale and redacted data. Keep successful sections visible on partial failure and put retry beside the failed section. |
| Access | Start with client choice. Show one client-reachable inference URL, the Route name to paste into the model field and the credential requirement together. Use inference root for Claude Code and `arahkan connect --base-url`, and `/v1` for Codex CLI and OpenAI-compatible SDKs. Ask for the client-reachable address when the public address is unknown, including wildcard binds. Show `--print-only` before applying with `arahkan connect`, then show `--restore`. Label `arahkan pair` as a Gateway-host command and `arahkan connect` as a client-machine command. Explicit Client API Key issuance belongs to an authorized admin flow and explains the effect of issuing the first key. |
| Settings | Group Gateway diagnostics, session actions, theme and Privacy Mode. Keep `Lock` and `Sign out` directly reachable from the header. |

Each data view provides named loading, actionable empty and recoverable error states. If a Gateway has zero Routes, offer an explicit setup path that names the host, credential, configuration and restart or persistence step when required. With stale data, label the last observation and offer retry. At authorization failure, show the supported session or admin path. At a configuration conflict or uncertain write result, reload authoritative state before offering another attempt.

## Provider setup and recovery

Use the short catalog-to-sign-in path and in-place recovery patterns studied in [9router](https://github.com/decolua/9router), and the contextual next step and separated sign-in modes studied in [OmniRoute](https://github.com/cheaper-inference/OmniRoute/tree/release/v3.8.58). Keep the journey in the existing destinations: choose a Provider, connect an Upstream Account, select an explicit Route, set up the client in Access and verify a real response.

1. Offer `All`, `Connected`, `Subscription OAuth`, `API Key` and `Local` filters over grouped Provider rows. Use `Connect`, `Add API key` or `Add another account` where supported. DeepSeek uses its official API key and can link to OpenCode Go for eligible DeepSeek models. Capabilities and permissions determine the available action. Where browser admin OAuth is unavailable, show `Connect via CLI` with the relevant host instructions.
2. After `Connect`, show the Provider-specific risk notice in [ADR 0010](docs/adr/0010-opt-in-subscription-oauth-and-risk-gate.md) when acknowledgement is required. Start authorization only after explicit confirmation. Present an official API key alternative where available. Use one labeled dialog for risk, sign-in, progress and result. Only offer methods supported by the Provider and current setup.
3. For Device Code, show the code, `Copy code`, verification link and expiry, with explicit waiting, denied and expired states. For browser sign-in, use the Gateway's local callback only when the browser can reach it. For a documented manual flow, label the expected callback URL or code format and show where to paste it. Offer a manual route or CLI recovery when the browser is remote, a port is occupied or new tabs are blocked. Token import is an explicit CLI action for approved types.
4. Show `Connected` after the credential is stored. Show `Verifying quota` only during a real read, then show the result or `No quota data yet`. Offer an explicit account-and-model selection to create a first `chat` Route where authorized, or show the CLI/configuration path. Confirm a write before changing configuration. Continue to Access and ask the operator to send a request from the selected client. The client's response proves inference worked. A recent Route observation can corroborate it when correlation is available. `Live` describes the Dashboard session, `Connected` describes credentials, and quota readings describe capacity.
5. Put `Reconnect` beside `Reauth needed` on the affected Upstream Account and link to it from Overview. Recovery preserves Route and Tier Pool references. Keep healthy sibling accounts usable. Show only the account actions allowed by the session. Suppress identity-dependent mutations when redaction prevents the operator from confirming the right account.

## Components, motion and small screens

- Use native buttons, links, labeled inputs, tables and landmarks, with visible hover, active, pending and disabled states. Use a labeled native `<dialog>` with `showModal()` or its native platform equivalent. Put focus inside on open, contain Tab and Shift+Tab, close with Escape, and restore focus to the trigger or a logical successor. Keep the dialog title, field errors and one primary action visible. Announce meaningful state changes once and keep timer ticks out of live regions.
- Draw the quota meter about 8 px high, with a solid used segment and diagonal hatch for remaining capacity. Put remaining capacity and reset in text. Add an elapsed-time marker only when both ends of the Quota Window are known. Keep the meter static for missing or redacted data and use a text state where a balance or unknown limit prevents a meaningful ratio.
- Draw the Route chain in the direction Client → Gateway → Target. Send a short crimson dash along a branch only when the Gateway observes that Target serving traffic. Use configured thickness for weights with numeric labels, and a slower pulse on the dashed paid spillover branch only during confirmed use. Stop activity on stale, cooling, disabled or reauthentication-required paths and retain their labels and static arrows.
- Use one traffic chart with a crimson line and restrained area hatching, a metric selector and synchronized unit, range, legend and text summary. Draw the line on first real data and metric change. On a fresh sample, move the plot within fixed bounds and use a brief endpoint pulse while live. Preserve visible distinctions between zero, empty and stale; stale series stop moving. If continuous display updates are offered, provide `Pause` while Gateway synchronization continues.
- Animate disclosure and feedback in 120–180 ms ease-out and real quota changes in 300–400 ms. Use `transform`, `opacity` and `stroke-dashoffset` or native equivalents without shifting layout. Finish each transient effect within five seconds. Open search and destinations and reorder rows immediately. Under `prefers-reduced-motion` or the native setting, show static charts, meter values, directional arrows, focus and equivalent states.
- At 390 px, keep all six destinations directly accessible when their labels and targets fit. At narrower widths, keep Access direct and move Settings into an accessible `More` menu when needed. Use stacked account and quota rows, vertical Route chains and wrapping copyable values. Leave safe-area and keyboard clearance for the active field and primary action. Test at 390 and 320 CSS px, 200% text zoom and with an on-screen keyboard. Use at least 44 × 44 px touch targets and keep all controls operable with keyboard, touch and screen readers.

## UI review evidence

Each affected UI PR supplies evidence from the production surface served by a Gateway using synthetic or demo data. For Web, capture Light and Dark at 1440 px and mobile at 390 px, check both themes at 320 px and exercise a mobile browser. For native changes, capture Light and Dark from each affected target platform and surface and record build and OS versions. Check effective WCAG AA contrast, forced colors where supported, keyboard order and dialog focus, screen-reader status, 200% zoom, touch targets and reduced motion. Exercise empty, loading, partial/error, stale, permission-limited and populated states, and record every changed action through its outcome. Check the Antislop Delivery Gate against the changed UI. Run affected Blood and host tests, `blood check`, `blood lint`, `blood build`, and the applicable WASM or native CI checks. Record comparable raw WASM, served Web asset, Web archive and native package size deltas for affected surfaces. Keep credentials, codes and private account identifiers out of captures.
