#! /bin/bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

# create namespace if not exist
kubectl get namespace condo-listings >/dev/null 2>&1 || kubectl create namespace condo-listings

# deploy
kubectl apply -f ./

# remove the old nginx ConfigMap from the static site deployment
kubectl -n condo-listings delete configmap condo-listings-nginx --ignore-not-found >/dev/null

# recreate the existing pod so config changes are picked up
kubectl rollout restart deployment/condo-listings -n condo-listings
kubectl rollout status deployment/condo-listings -n condo-listings
