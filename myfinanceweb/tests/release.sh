#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
app_dir="$(cd "$script_dir/.." && pwd)"
dist="${1:-$app_dir/frontend/dist}"
dist="$(cd "$dist" && pwd)"
tmp="$(mktemp -d)"
trap 'chmod -R u+w "$tmp"; rm -rf "$tmp"' EXIT
releases="$tmp/releases"
mkdir -p "$tmp/app" "$tmp/bin"
cp "$app_dir/stage-release.sh" "$app_dir/deploy.sh" "$tmp/app/"
cat > "$tmp/bin/kubectl" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$KUBECTL_LOG"
MOCK
chmod +x "$tmp/bin/kubectl"
export PATH="$tmp/bin:$PATH" KUBECTL_LOG="$tmp/kubectl.log" MYFINANCEWEB_CHECK_SITE=1
stage="$tmp/app/stage-release.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }
expect_failure() {
  local label="$1"
  shift
  if "$@" > "$tmp/output" 2>&1; then
    fail "$label unexpectedly succeeded"
  fi
}
set_site() {
  printf 'spec:\n  hostPath:\n    path: %s\n' "$1" > "$tmp/app/deployment.yaml"
}
assert_no_kubectl() {
  [[ ! -s "$KUBECTL_LOG" ]] || fail 'preflight invoked kubectl'
}

"$stage" verify "$dist"
"$stage" stage previous "$releases" "$dist"
"$stage" check "$releases/previous"
expect_failure 'duplicate release' "$stage" stage previous "$releases" "$dist"
"$stage" check "$releases/previous"

cp -R "$dist" "$tmp/missing"
rm "$tmp/missing/index.html"
expect_failure 'missing index' "$stage" stage missing "$releases" "$tmp/missing"
[[ ! -e "$releases/missing" ]] || fail 'invalid release was staged'
printf '<script src="/missing.js"></script>\n' > "$tmp/missing/index.html"
expect_failure 'missing referenced asset' "$stage" verify "$tmp/missing"

"$stage" stage checksum "$releases" "$dist"
printf 'invalid checksum\n' > "$releases/checksum.sha256"
expect_failure 'tampered checksum' "$stage" check "$releases/checksum"
set_site "$releases/checksum"
expect_failure 'tampered checksum preflight' "$tmp/app/deploy.sh"
assert_no_kubectl

"$stage" stage candidate "$releases" "$dist"
printf '\n<!-- tampered -->\n' >> "$releases/candidate/index.html"
expect_failure 'tampered release' "$stage" check "$releases/candidate"
set_site "$releases/candidate"
expect_failure 'tampered preflight' "$tmp/app/deploy.sh"
assert_no_kubectl
set_site "$releases/absent"
expect_failure 'missing release preflight' "$tmp/app/deploy.sh"
assert_no_kubectl

set_site "$releases/previous"
"$tmp/app/deploy.sh"
rg_pattern='^apply -f \./$'
if ! grep -q "$rg_pattern" "$KUBECTL_LOG"; then fail 'previous release was not applied'; fi
if ! grep -q '^rollout status deployment/myfinanceweb -n myfinanceweb$' "$KUBECTL_LOG"; then fail 'previous release rollout was not checked'; fi
"$stage" check "$releases/previous"
echo 'Release staging and recovery tests passed'
