# condo-listings

Static website that shows the 488 University Avenue condo listings and their price trend from `myhousescraper`. `nginx:1.30.9-alpine` serves the page, and a host folder holds the data.

## layout

- `site/`: page files (`index.html`, `style.css`, `app.js`), served at `/`.
- `data/`: data files from the scraper, served at `/data/` (for example `data/488-university-both.json` and `data/price-trend.json`).
- `config-map.yaml`: nginx config. `/data/` has caching turned off so a new scrape shows at once.
- `deployment.yaml`, `service.yaml`, `ingress.yaml`: Kubernetes objects. The pod runs on `rpi5` and mounts two host folders read-only:
  - `/home/nathan/git/mykube/condo-listings/site` -> `/srv/site`
  - `/home/nathan/git/mykube/condo-listings/data` -> `/srv/data`
- `deploy.sh`: creates the namespace, applies the YAML files in this folder, and restarts the pod. It works from any folder.

## data

The site fetches `data/488-university-both.json` and `data/price-trend.json`. It shows one card per MLS number and merges rows from HouseSigma and condos.ca. If the JSON is a snapshot object, it reads its `listings` field.

HouseSigma rows include `price_history`. Listings with price changes hold the initial `Listed` price and each later `Price change` row. Listings without changes hold one `Listed` entry from the listing history table. The page uses this for the Price trend panel at the top and the line under each price. Entries run oldest first and hold `date`, `price`, `change`, and `event`.

`price-trend.json` holds one point per UTC day with the sale and rent count and median asking price (or monthly rent) from saved scrapes. The scraper writes it next to its `--output` file on each saved snapshot.

The pod reads the data folder on `rpi5` (`/home/nathan/git/mykube/condo-listings/data`), not the checkout on the Mac. Point the scraper at the Mac checkout, for example:

    uv run condo-scraper --source both \
      --output ../mykube/condo-listings/data/488-university-both.json

This also updates `../mykube/condo-listings/data/price-trend.json`. Then get the files to the Pi: copy them with `scp` or `rsync` into `/home/nathan/git/mykube/condo-listings/data/`, or commit and push `mykube`, then pull on the Pi. The host folder must exist on `rpi5` before the pod starts. No image rebuild or pod restart is needed to update the data or the page files.

`data/488-university-both.json` and `data/price-trend.json` are tracked in git and hold seed copies of the 2026-12-22 scrape. If the scraper overwrites them, commit the new files or expect them in `git status`.

## deploy

Run on rpi5 from the repo checkout:

    ./condo-listings/deploy.sh

Or use the root `./deploy-all.sh`. The module is also in the `homepage` bookmarks as `https://myhousescraper.internal/`.

## dns and tls

- DNS: `myhousescraper.internal` is in `unbound/pi.conf` (A `10.20.0.167`, AAAA `fd10:20::167`). Unbound runs on rpi4 (`10.20.0.203`), not on the site host rpi5. Copy the file to rpi4, check it, and restart unbound:

      scp unbound/pi.conf rpi4:/tmp/pi.conf
      ssh rpi4 'cp /etc/unbound/unbound.conf.d/pi.conf ~/pi.conf.bak'
      ssh rpi4 'sudo install -m 644 /tmp/pi.conf /etc/unbound/unbound.conf.d/pi.conf && \
        unbound-checkconf && sudo systemctl restart unbound'

- TLS: the certificate lives on rpi5 and is made with the rpi5 `mkcert` root CA. The client Mac or browser must trust that CA (on rpi5 it is `~/.local/share/mkcert/rootCA.pem`). Create a cert and secret on rpi5 before or after the first deploy:

      cd condo-listings
      mkcert myhousescraper.internal
      kubectl get namespace condo-listings || kubectl create namespace condo-listings
      kubectl -n condo-listings create secret tls condo-listings-tls \
        --cert=myhousescraper.internal.pem --key=myhousescraper.internal-key.pem \
        --dry-run=client -o yaml > tls-secret.yaml
      ./deploy.sh

`tls-secret.yaml` and `*.pem` are gitignored and exist only on rpi5. A rebuilt Pi needs a new cert. Without the secret, Traefik uses its default self-signed certificate.
