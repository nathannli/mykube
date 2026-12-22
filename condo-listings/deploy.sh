#! /bin/bash
# create namespace if not exist
kubectl get namespace condo-listings || kubectl create namespace condo-listings

# deploy
kubectl apply -f ./

# recreate the existing pod so config changes are picked up
kubectl rollout restart deployment/condo-listings -n condo-listings
kubectl rollout status deployment/condo-listings -n condo-listings
