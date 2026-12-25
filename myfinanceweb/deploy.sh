#! /bin/bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

# create namespace if not exist
kubectl get namespace myfinanceweb >/dev/null 2>&1 || kubectl create namespace myfinanceweb

# deploy
kubectl apply -f ./

# recreate the existing pod so config changes are picked up
kubectl rollout restart deployment/myfinanceweb -n myfinanceweb
kubectl rollout status deployment/myfinanceweb -n myfinanceweb
