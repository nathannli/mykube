# myhousescraperweb

Website that shows the 488 University Avenue condo listings and their price trend from `myhousescraper`. A small Flask app (`nathannnli/condolistings`) serves the page and reads listings and trends from the `housescraper` Postgres database on `rpi5`.

The folder is named `myhousescraperweb`, but the Kubernetes namespace and object names (`condo-listings`), the secrets, and the Docker image keep their `condo-listings` names so the live site and its secrets keep working. Do not rename them without moving the secrets and TLS cert to new names.

## layout

- `site/`: page files (`index.html`, `style.css`, `app.js`). The pod mounts this folder at `/srv/site` from `/home/nathan/git/mykube/myhousescraperweb/site`.
- `app/`: Flask server (`server.py`), `requirements.txt`, `Dockerfile`, and `dockerbuild.sh`.
- `deployment.yaml`, `service.yaml`, `ingress.yaml`: Kubernetes objects. The pod runs on `rpi5`.
- `deploy.sh`: creates the namespace, applies the YAML files in this folder, removes the old nginx ConfigMap, and restarts the pod. It works from any folder.

## data

The page fetches two JSON endpoints from the Flask app:

- `GET /api/listings`: returns `{captured_at, source, building, listing_type, listings}` for the latest snapshot of building `488 University Avenue` with listing type `both`. The server prefers the latest snapshot with source `both`; if none exists, it uses the latest snapshot for the building. Each listing has the same fields the scraper writes, including `price_history`.
- `GET /api/price-trend`: returns `{source, building, listing_type, points}` from `condo_price_trends` for the same source, building, and listing type. Each point is the stored `payload` with `date`, `captured_at`, `listings`, `sale`, and `rent`.
- `GET /healthz`: checks the database connection.

The scraper writes to Postgres by default, so a new scrape appears on the site without copying files. The site shows one card per MLS number and merges rows from HouseSigma and condos.ca. HouseSigma rows include `price_history`. Listings with price changes hold the initial `Listed` price and each later `Price change` row. Listings without changes hold one `Listed` entry from the listing history table. The page uses this for the Price trend panel at the top and the line under each price. Entries run oldest first and hold `date`, `price`, `change`, and `event`.

### filters and removals

The filter bar at the top of the page applies to both the Price trend panel and the listing cards below. Search and Sort affect only the listing cards.

- **Bedrooms**, **Parking spots**, and **Total sqft** filter which listings count in the trend and which listing cards are shown. Bedrooms default to `2+1` and `3` (or all if neither exists); parking defaults to all and sqft starts blank. Bedroom and parking chips can each be turned on or off. The sqft fields take a minimum and a maximum; a range like `600-699 ft²` counts if it overlaps the selected range.
- **Properties in trend** lists the listings in the active type tab in two groups: **For sale** first, then **For rent**. Listings excluded by the top filters are hidden from this list, and a group with no rows is hidden. Each row shows bedrooms, parking, sqft, price, and MLS#. Use **Remove** to drop that property from the trend, or **Add back** to include it again.
- Removed properties are saved in the browser (`localStorage`) so they stay removed after a reload. **Restore removed** adds all of them back. **Reset filters** clears the bedroom, parking, and sqft filters.
- Filters and removals affect all trend results: median asking price, price cut/raise counts, latest change, event list, and the Tracked scrapes line. The Tracked scrapes line reads the per-listing rows in `condo_price_trends.payload`; an older point without `listings` still shows unfiltered medians until a new scrape replaces it.

## database secret

The pod reads `CONDO_DATABASE_URL` from the secret `condo-listings-secrets` in namespace `condo-listings`. The secret is not in git. Create or update it on `rpi5` from the value in Bao. Run these commands on the Mac, which has the `bao-get` helper:

    export CONDO_DATABASE_URL="$(bao-get housescraper/CONDO_DATABASE_URL)"
    printf '%s' "$CONDO_DATABASE_URL" | ssh rpi5 'export KUBECONFIG=$HOME/.kube/config; kubectl -n condo-listings create secret generic condo-listings-secrets --from-file=CONDO_DATABASE_URL=/dev/stdin --dry-run=client -o yaml | kubectl apply -f -'

## build and deploy

Build and push the Flask image when `app/` changes:

    cd app
    ./dockerbuild.sh v1

The tag must match `image` in `deployment.yaml`. Get the updated files to `rpi5` (commit and pull, or copy them), then run on `rpi5` from the repo checkout:

    ./myhousescraperweb/deploy.sh

Or use the root `./deploy-all.sh`. The module is also in the `homepage` bookmarks as `https://myhousescraper.internal/`. Changes to `site/` show up without a restart because the folder is mounted from `rpi5`.

## dns and tls

- DNS: `myhousescraper.internal` is in `unbound/pi.conf` (A `10.20.0.167`, AAAA `fd10:20::167`). Unbound runs on rpi4 (`10.20.0.203`), not on the site host rpi5. Copy the file to rpi4, check it, and restart unbound:

      scp unbound/pi.conf rpi4:/tmp/pi.conf
      ssh rpi4 'cp /etc/unbound/unbound.conf.d/pi.conf ~/pi.conf.bak'
      ssh rpi4 'sudo install -m 644 /tmp/pi.conf /etc/unbound/unbound.conf.d/pi.conf && \
        unbound-checkconf && sudo systemctl restart unbound'

- TLS: the certificate lives on rpi5 and is made with the rpi5 `mkcert` root CA. The client Mac or browser must trust that CA (on rpi5 it is `~/.local/share/mkcert/rootCA.pem`). Create a cert and secret on rpi5 before or after the first deploy:

      cd myhousescraperweb
      mkcert myhousescraper.internal
      kubectl get namespace condo-listings || kubectl create namespace condo-listings
      kubectl -n condo-listings create secret tls condo-listings-tls \
        --cert=myhousescraper.internal.pem --key=myhousescraper.internal-key.pem \
        --dry-run=client -o yaml > tls-secret.yaml
      ./deploy.sh

`tls-secret.yaml` and `*.pem` are gitignored and exist only on rpi5. A rebuilt Pi needs a new cert. Without the secret, Traefik uses its default self-signed certificate.
