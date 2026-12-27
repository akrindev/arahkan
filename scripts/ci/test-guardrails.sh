#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
TMP=$(mktemp -d "${TMPDIR:-/tmp}/arahkan-guardrail-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# 1. Production repo passes ADR guardrails cleanly.
"$ROOT/scripts/ci/check-adr-guardrails.sh" --root "$ROOT" >/dev/null

setup_clean_fixture() {
  local dir="$1"
  rm -rf "$dir"
  mkdir -p "$dir/pkg/domain" "$dir/pkg/protocol" "$dir/pkg/router" "$dir/pkg/quota" "$dir/pkg/gateway" "$dir/apps/daemon"
  printf 'Package {\n    name: "arahkan.domain"\n    caps: []\n}\n' > "$dir/pkg/domain/package.blood"
  printf 'Package {\n    name: "arahkan.protocol"\n    caps: []\n    deps: [Dep { name: "arahkan.domain", caps: [] }]\n}\n' > "$dir/pkg/protocol/package.blood"
  printf 'Package {\n    name: "arahkan.router"\n    caps: []\n    deps: [Dep { name: "arahkan.domain", caps: [] }]\n}\n' > "$dir/pkg/router/package.blood"
  printf 'Package {\n    name: "arahkan.quota"\n    caps: []\n    deps: [Dep { name: "arahkan.domain", caps: [] }]\n}\n' > "$dir/pkg/quota/package.blood"
  printf 'Package {\n    name: "arahkan.gateway"\n}\n' > "$dir/pkg/gateway/package.blood"
  printf 'namespace arahkan.gateway\n' > "$dir/pkg/gateway/lib.blood"
}

FIX="$TMP/fixture"
setup_clean_fixture "$FIX"
"$ROOT/scripts/ci/check-adr-guardrails.sh" --root "$FIX" >/dev/null

# 2. ADR 0003 rejects each forbidden unaudited Blood TLS/crypto API.
for snippet in \
  'provide { http.Client.Host } {}' \
  'provide { http.Client.Live } {}' \
  'provide { http.Client.Reactor } {}' \
  'provide { http.ClientFetch } {}' \
  'let _ = http.H2Socket.accept' \
  'provide { http.tls.Live } {}' \
  'let _ = http.ws_client.connect' \
  'let _ = tls.io.connect' \
  'let _ = std.crypto.sha256' \
  'let _ = "https://example.com"; let _ = std.crypto.sha256' \
  'let _ = "${std.crypto.sha256(x)}"'
do
  setup_clean_fixture "$FIX"
  printf 'namespace arahkan.gateway\npub fn bad() { %s }\n' "$snippet" > "$FIX/pkg/gateway/lib.blood"
  if "$ROOT/scripts/ci/check-adr-guardrails.sh" --root "$FIX" >/dev/null 2>&1; then
    fail "ADR 0003 guardrail failed to reject snippet: $snippet"
  fi
done

# Comments referencing banned APIs must not trigger false positives.
setup_clean_fixture "$FIX"
printf 'namespace arahkan.gateway\n// std.crypto and http.Client.Host are banned by ADR 0003.\n' > "$FIX/pkg/gateway/lib.blood"
"$ROOT/scripts/ci/check-adr-guardrails.sh" --root "$FIX" >/dev/null

# ADR 0003 rejects direct tls/tls.io/crypto manifest dependencies even with nested .Git source braces.
for dep_line in \
  'Dep { name: "tls.io", source: .Blood }' \
  'Dep { source: .Git { url: "https://example.com/repo.git", tag: "v1" }, name: "tls" }' \
  'Dep { name: "secp256k1", source: .Blood }'
do
  setup_clean_fixture "$FIX"
  printf 'Package {\n    name: "arahkan.gateway"\n    deps: [%s]\n}\n' "$dep_line" > "$FIX/pkg/gateway/package.blood"
  if "$ROOT/scripts/ci/check-adr-guardrails.sh" --root "$FIX" >/dev/null 2>&1; then
    fail "ADR 0003 guardrail failed to reject manifest dep: $dep_line"
  fi
done

# ADR 0001 rejects missing top-level caps: [] even when Dep { caps: [] } is present.
setup_clean_fixture "$FIX"
printf 'Package {\n    name: "arahkan.protocol"\n    deps: [Dep { name: "arahkan.domain", caps: [] }]\n}\n' > "$FIX/pkg/protocol/package.blood"
if "$ROOT/scripts/ci/check-adr-guardrails.sh" --root "$FIX" >/dev/null 2>&1; then
  fail "ADR 0001 guardrail failed to reject missing top-level caps: [] in pkg/protocol"
fi

# ADR 0001 rejects non-empty caps and test_caps in pure core packages.
setup_clean_fixture "$FIX"
printf 'Package {\n    name: "arahkan.router"\n    caps: [.Net]\n}\n' > "$FIX/pkg/router/package.blood"
if "$ROOT/scripts/ci/check-adr-guardrails.sh" --root "$FIX" >/dev/null 2>&1; then
  fail "ADR 0001 guardrail failed to reject .Net capability in pkg/router"
fi

setup_clean_fixture "$FIX"
printf 'Package {\n    name: "arahkan.router"\n    caps: []\n    test_caps: []\n    grants: []\n}\n' > "$FIX/pkg/router/package.blood"
"$ROOT/scripts/ci/check-adr-guardrails.sh" --root "$FIX" >/dev/null

setup_clean_fixture "$FIX"
printf 'Package {\n    name: "arahkan.router"\n    caps: []\n    test_caps: [.Net]\n}\n' > "$FIX/pkg/router/package.blood"
if "$ROOT/scripts/ci/check-adr-guardrails.sh" --root "$FIX" >/dev/null 2>&1; then
  fail "ADR 0001 guardrail failed to reject non-empty test_caps in pkg/router"
fi

# 3. Voice check positive cases (PR title, body with noise stripped, technical tokens, verbose commit).
cat > "$TMP/body-ok.md" <<'EOF'
## Summary

Adds sans-I/O framing and isolates I/O boundaries across en-US and us-east-1 fixtures.

- Links like https://example.com/en-us/my-guide do not trigger false positives.
- Inline code such as `we` and `I` stays ignored.
- Read-me notes stay neutral.

> We can quote upstream feedback in blockquotes safely.

<!-- our internal comment -->

```text
I am inside a fenced code block and we stay ignored.
```

````markdown
```text
I and our inside a 4-backtick fence stay ignored too.
```
````

```text
We inside a 3-backtick block closed with 4 backticks stays ignored.
````
EOF

python3 "$ROOT/scripts/ci/check-voice.py" \
  --pr-title="feat(gateway): adds sans-I/O loopback health endpoint" \
  --pr-body-file "$TMP/body-ok.md" >/dev/null

python3 "$ROOT/scripts/ci/check-voice.py" \
  --pr-title="fix(router): The gateway falls back to the next healthy upstream on HTTP 429" >/dev/null

python3 "$ROOT/scripts/ci/check-voice.py" \
  --pr-title="feat(gateway): Gateway serves /health on loopback" >/dev/null

python3 "$ROOT/scripts/ci/check-voice.py" \
  --pr-title='feat(gateway): `serve_listener` binds loopback port 8787' >/dev/null

python3 "$ROOT/scripts/ci/check-voice.py" \
  --pr-title="chore(main): releases 0.1.0" >/dev/null

python3 "$ROOT/scripts/ci/check-voice.py" \
  --pr-title='Revert "feat(gateway): adds health endpoint"' >/dev/null

cat > "$TMP/commit-verbose-ok.txt" <<'EOF'
feat(ci): enforces ADR guardrails and voice checks

Isolates I/O capabilities in core packages.
# Please enter the commit message for your changes.
# ------------------------ >8 ------------------------
# Do not modify or remove the line above.
diff --git a/README.md b/README.md
+I and we inside verbose diff output must be ignored after scissors.
EOF
python3 "$ROOT/scripts/ci/check-voice.py" --commit-msg-file "$TMP/commit-verbose-ok.txt" >/dev/null

# 4. Voice check negative cases.
for bad_title in \
  "feat(gateway): add loopback health endpoint" \
  "fix(router): bypass TLS check" \
  "fix(tls): tls handshake error" \
  "docs: docs update" \
  "feat(router): alias model names" \
  "feat(gateway): The broken noun phrase" \
  "feat: updates our gateway config" \
  "fix: I fixed the parser" \
  "-leading-dash-invalid-title" \
  "Adds health endpoint without conventional prefix"
do
  if python3 "$ROOT/scripts/ci/check-voice.py" --pr-title="$bad_title" >/dev/null 2>&1; then
    fail "voice check failed to reject PR title: $bad_title"
  fi
done

printf 'We updated the gateway.\n' > "$TMP/body-bad.md"
if python3 "$ROOT/scripts/ci/check-voice.py" --pr-body-file "$TMP/body-bad.md" >/dev/null 2>&1; then
  fail "voice check failed to reject first-person pronoun in PR body"
fi

printf 'feat: adds health check\n\nMy local test passed.\n' > "$TMP/commit-bad.txt"
if python3 "$ROOT/scripts/ci/check-voice.py" --commit-msg-file "$TMP/commit-bad.txt" >/dev/null 2>&1; then
  fail "voice check failed to reject first-person pronoun in commit body"
fi

if python3 "$ROOT/scripts/ci/check-voice.py" --base-sha main >/dev/null 2>&1; then
  fail "voice check failed to reject unpaired --base-sha"
fi

echo "ok: all ADR guardrail and voice self-tests passed"
