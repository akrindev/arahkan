# Arahkan

Arahkan is a native multiplatform AI router and inference gateway written in Blood, targeting Windows, macOS, Web, and Android, with a customizable glass Notch Bar and native OS usage-monitoring widgets.

## Git, Commits & Pull Requests

- Track planning, decisions, specs, and implementation work through GitHub Issues and Pull Requests on `akrindev/arahkan`.
- Write commit messages, PR titles, and PR descriptions in a professional third-person voice (e.g., "Adds rate-limiter configuration schema", "The gateway falls back to the next healthy upstream on HTTP 429"), without first-person pronouns.
- Maintain GitHub Actions CI/CD workflows covering checks, tests, cross-platform builds, and automated releases.

## Toolchain

- Primary language: **Blood**. Use the version pinned in `workspace.blood` and consult the matching Blood release's `blood` skill (`~/.agents/skills/blood/SKILL.md`) before writing or reviewing `.blood` files.
- Inner loop: `blood test`; finish gate: `blood check` + `blood lint` + `blood build`.

## Agent skills

### Issue tracker

GitHub Issues on `akrindev/arahkan` via `gh` CLI (PRs as a request surface: off). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at repo root). See `docs/agents/domain.md`.
