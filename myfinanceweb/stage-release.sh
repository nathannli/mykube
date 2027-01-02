#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_DIST="$SCRIPT_DIR/frontend/dist"

usage() {
  cat >&2 <<'EOF'
Usage:
  stage-release.sh verify [dist-dir]
  stage-release.sh stage <release-id> <releases-dir> [dist-dir]
  stage-release.sh check <release-dir>

Commands:
  verify  Check index.html, local asset references, and absence of external URLs.
  stage   Verify dist-dir, copy it to a new immutable releases-dir/release-id,
          set read-only permissions for UID 10001, and write/verify a .sha256 file.
  check   Verify a staged release directory, readable permissions, and adjacent .sha256 file.
EOF
  exit 1
}

hash_cmd() {
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s\n' "sha256sum"
  elif command -v shasum >/dev/null 2>&1; then
    printf '%s\n' "shasum -a 256"
  else
    echo "Neither sha256sum nor shasum found" >&2
    exit 1
  fi
}

verify_dist_assets() {
  local dist_dir="$1"
  if [[ ! -d "$dist_dir" ]]; then
    echo "Directory not found: $dist_dir" >&2
    exit 1
  fi
  if [[ ! -s "$dist_dir/index.html" ]]; then
    echo "Missing or empty index.html in: $dist_dir" >&2
    exit 1
  fi

  python3 - "$dist_dir" <<'PY'
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

dist = Path(sys.argv[1]).resolve()
index_html = (dist / "index.html").read_text(encoding="utf-8")

refs = []

class AssetParser(HTMLParser):
    def handle_starttag(self, tag, attrs):
        attr_map = dict(attrs)
        if tag in ("script", "img") and attr_map.get("src"):
            refs.append((tag, "src", attr_map["src"]))
        if tag == "link" and attr_map.get("href"):
            rel = (attr_map.get("rel") or "").lower()
            if any(token in rel for token in ("stylesheet", "icon", "modulepreload", "preload")):
                refs.append((tag, "href", attr_map["href"]))

AssetParser().feed(index_html)

errors = []
for tag, attr, raw in refs:
    url = raw.strip()
    if url.startswith(("data:", "blob:", "#")):
        continue
    if url.startswith("//") or urlsplit(url).scheme in ("http", "https"):
        errors.append(f"External URL in <{tag} {attr}=\"{raw}\">")
        continue
    rel_path = urlsplit(url).path.lstrip("/")
    if not rel_path:
        errors.append(f"Empty asset path in <{tag} {attr}=\"{raw}\">")
        continue
    target = (dist / rel_path).resolve()
    try:
        target.relative_to(dist)
    except ValueError:
        errors.append(f"Asset escapes dist directory: {raw}")
        continue
    if not target.is_file():
        errors.append(f"Missing local asset referenced by <{tag} {attr}=\"{raw}\">: {target}")

if errors:
    for err in errors:
        print(err, file=sys.stderr)
    sys.exit(1)

print(f"Verified {len(refs)} asset reference(s) in {dist}/index.html")
PY
}

verify_permissions() {
  local dir="$1"
  local bad
  bad="$(find "$dir" \( -type d ! -perm -0555 -o -type f ! -perm -0444 \) -print | head -n 20)"
  if [[ -n "$bad" ]]; then
    echo "Files or directories not readable/traversable by UID 10001:" >&2
    echo "$bad" >&2
    exit 1
  fi
}

write_checksums() {
  local release_dir="$1"
  local checksum_file="$2"
  local hasher
  hasher="$(hash_cmd)"

  (
    cd "$release_dir"
    # shellcheck disable=SC2086
    find . -type f | LC_ALL=C sort | while IFS= read -r rel; do
      $hasher "$rel"
    done
  ) > "$checksum_file"
}

verify_checksums() {
  local release_dir="$1"
  local checksum_file="$2"
  local abs_checksum
  abs_checksum="$(cd "$(dirname "$checksum_file")" && pwd)/$(basename "$checksum_file")"
  local hasher
  hasher="$(hash_cmd)"

  (
    cd "$release_dir"
    # shellcheck disable=SC2086
    $hasher -c "$abs_checksum"
  )
}

cmd_verify() {
  local dist_dir="${1:-$DEFAULT_DIST}"
  verify_dist_assets "$dist_dir"
}

cmd_check() {
  [[ $# -eq 1 ]] || usage
  local release_dir="${1%/}"
  verify_dist_assets "$release_dir"
  verify_permissions "$release_dir"
  local checksum_file="${release_dir}.sha256"
  if [[ -f "$checksum_file" ]]; then
    verify_checksums "$release_dir" "$checksum_file"
  else
    echo "No checksum file found at $checksum_file" >&2
    exit 1
  fi
}

cmd_stage() {
  [[ $# -ge 2 && $# -le 3 ]] || usage
  local release_id="$1"
  local releases_dir="${2%/}"
  local dist_dir="${3:-$DEFAULT_DIST}"

  if [[ ! "$release_id" =~ ^[A-Za-z0-9._-]+$ || "$release_id" == "." || "$release_id" == ".." ]]; then
    echo "Invalid release ID: $release_id (allowed: A-Z a-z 0-9 . _ -)" >&2
    exit 1
  fi

  verify_dist_assets "$dist_dir"
  mkdir -p "$releases_dir"

  local target_dir="$releases_dir/$release_id"
  local checksum_file="$target_dir.sha256"
  if [[ -e "$target_dir" || -e "$checksum_file" ]]; then
    echo "Refusing to overwrite existing release: $target_dir" >&2
    exit 1
  fi

  local tmp_dir tmp_checksum
  tmp_dir="$(mktemp -d "$releases_dir/.staging-${release_id}.XXXXXX")"
  tmp_checksum="$(mktemp "$releases_dir/.staging-${release_id}.sha256.XXXXXX")"
  cleanup() {
    rm -rf "$tmp_dir" "$tmp_checksum"
  }
  trap cleanup EXIT

  cp -R "$dist_dir"/. "$tmp_dir/"
  chmod -R u+rwX,go+rX,go-w "$tmp_dir"
  verify_permissions "$tmp_dir"
  write_checksums "$tmp_dir" "$tmp_checksum"
  verify_checksums "$tmp_dir" "$tmp_checksum"

  mv "$tmp_dir" "$target_dir"
  mv "$tmp_checksum" "$checksum_file"
  trap - EXIT

  echo "Staged release: $target_dir"
  echo "Checksums:      $checksum_file"
  echo "Cutover: update hostPath.path in myfinanceweb/deployment.yaml to $target_dir, then run ./myfinanceweb/deploy.sh."
}

[[ $# -ge 1 ]] || usage
command_name="$1"
shift

case "$command_name" in
  verify) cmd_verify "$@" ;;
  stage) cmd_stage "$@" ;;
  check) cmd_check "$@" ;;
  *) usage ;;
esac
