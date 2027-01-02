#! /bin/bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

# verify staged site directory before applying when on the host node or explicitly requested
site_path="$(awk '/hostPath:/{in_hp=1; next} in_hp && /path:/{print $2; exit}' deployment.yaml)"
site_path="${site_path%/}"
if [[ "${MYFINANCEWEB_CHECK_SITE:-}" == "1" || "$(hostname -s)" == "rpi5" ]]; then
  if [[ -z "$site_path" || ! -d "$site_path" || ! -f "$site_path/index.html" ]]; then
    echo "Site directory is missing or lacks index.html: ${site_path:-<unset>}" >&2
    exit 1
  fi
  if [[ "$site_path" != "/home/nathan/git/mykube/myfinanceweb/site" ]]; then
    ./stage-release.sh check "$site_path"
  fi
fi

# create namespace if not exist
kubectl get namespace myfinanceweb >/dev/null 2>&1 || kubectl create namespace myfinanceweb

# deploy
kubectl apply -f ./

# recreate the existing pod so config changes are picked up
kubectl rollout restart deployment/myfinanceweb -n myfinanceweb
kubectl rollout status deployment/myfinanceweb -n myfinanceweb
