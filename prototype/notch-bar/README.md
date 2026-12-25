# Notch Bar Throwaway UI Prototype

Throwaway interactive UI prototype for `akrindev/arahkan#13` evaluating three structurally distinct **Notch Bar** layouts (`A: Dynamic Island Dock`, `B: Telemetry Split Wing`, `C: Radial Ring Pod`), closed-form `pkg/motion` spring physics, non-activating click-through behavior, glass legibility across light and dark wallpapers, and candidate visual design tokens.

## Running

Open `prototype/notch-bar/index.html` directly in any browser (zero external dependencies), or serve locally:

```bash
python3 -m http.server 8130 --directory prototype/notch-bar
```

Switch variants via the floating bottom bar, keyboard arrows (`←` / `→`), or URL query parameter (`?variant=A`, `?variant=B`, `?variant=C`).

> This branch is a throwaway primary-source prototype and is not intended to be merged into `main`.
