#! /bin/bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

# create namespace if not exist
kubectl get namespace homeassistant >/dev/null 2>&1 || kubectl create namespace homeassistant

# deploy ingress, service and endpoint slice
kubectl apply -f service.yaml -f endpointslice.yaml -f ingress.yaml

# tls secret lives on rpi5 only and is not in git
if [[ -f tls-secret.yaml ]]; then
  kubectl apply -f tls-secret.yaml
fi
