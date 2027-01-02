# myfinanceweb

Website that replaces the two Metabase finance dashboards. A small Flask app (`nathannnli/myfinanceweb`) serves the page, and reads and edits the `finance` and `parents_finance` Postgres databases on `rpi5`. The page calls each database a book.

## tech stack

- **Backend:** Python 3.13 with Flask, served by Werkzeug's built-in server in the container; psycopg 3 (`psycopg[binary]`) talks to PostgreSQL.
- **Database:** PostgreSQL 19 on `rpi5`, databases `finance` and `parents_finance`, role `finance_web` with column-level update grants.
- **Frontend:** vanilla JavaScript ES modules, HTML and CSS, with ECharts vendored under `site/vendor/`; no framework or build step.
- **Packaging:** Docker image `nathannnli/myfinanceweb` built from `app/Dockerfile` (multi-platform via `app/dockerbuild.sh`) and pushed to Docker Hub.
- **Deployment:** Kubernetes on `rpi5` via `deployment.yaml`, `service.yaml` and `ingress.yaml`; the site directory is mounted from the host and served at `myfinance.internal`.
- **Tests:** Python `unittest` for the Flask API against a disposable PostgreSQL on `127.0.0.1:5434`, and Node's built-in test runner (`node:test`) for the frontend logic in `site/logic.js` and the Excel file in `site/xlsx.js`.

**There is no login.** Everyone on the home network or VPN can read and change both books. The network is the only protection, so never publish this app to the internet: no public DNS name, port forward, or tunnel.

## layout

- `site/`: legacy page files served by default until cutover. `logic.js` holds all calculations, `charts.js` the charts, `contributions.js` the registered contributions tab, `transactions.js` the table, `xlsx.js` the Excel download, `app.js` loading and controls. ECharts is stored in `vendor/`. The pod mounts this folder at `/srv/site` from `/home/nathan/git/mykube/myfinanceweb/site`.
- `frontend/`: React + strict TypeScript + Vite + HeroUI replacement frontend built alongside `site/`. Includes `playwright.config.ts` and `e2e/` (synthetic fixtures, Flask fixture runner, XLSX verifier, and parity browser tests). Generated `dist/`, `node_modules/`, and Playwright reports are gitignored.
- `app/`: Flask server (`server.py`), its tests, `requirements.txt`, `Dockerfile`, and `dockerbuild.sh`. The image holds only the server and its requirements.
- `db/grants.sql`: grants for the database role `finance_web`, used by the tests and on the live server.
- `tests/`: tests for `logic.js` and `xlsx.js`.
- `stage-release.sh`: verifies a built `dist/` tree (checks `index.html`, local asset references, no external URLs, readable permissions for UID 10001) and stages it into a new immutable versioned directory with an adjacent `.sha256` checksum file.
- `deployment.yaml`, `service.yaml`, `ingress.yaml`: Kubernetes objects. The pod runs on `rpi5` with rollout strategy `Recreate`. The service is `ClusterIP`, so the ingress host `myfinance.internal` is the only way in from outside the cluster.
- `deploy.sh`: checks the `hostPath.path` directory (including mandatory checksums for staged releases) when running on `rpi5` or with `MYFINANCEWEB_CHECK_SITE=1`, creates the namespace, applies the YAML files in this folder, and restarts the pod. It works from any folder.

## data

- `GET /api/books/finance` and `GET /api/books/parents_finance`: return `{expense_types, categories, subcategories, transactions, contributions}`. `finance` returns only dates from 2024-01-01 onward, because earlier rows are incomplete and unrecoverable; `parents_finance` returns every row. Amounts are whole cents: `cost_cents`, and `adjusted_cents` or null. `splits` is null, or the ordered parts of a split transaction as `{subcategory_id, cents}`. `is_capital` is a boolean (default `false`). `source_account` is the stored account code, or null when the account is unknown (see [source accounts](#source-accounts)). `contributions` is `{rooms, entries}` when `contribution_room` and `registered_contributions` exist in that database (`finance`), or `null` otherwise (`parents_finance`). Amounts in `contributions` are whole cents (`room_cents`, `amount_cents`).
- `POST /api/books/<book>/edit`, where `<book>` is `finance` or `parents_finance`: body `{changes: [{id, from, to}]}`, with 1 to 500 changes and no repeated ID. `from` and `to` are each `{subcategory_id, adjusted_cents, comments, splits, is_capital}`, where `comments` is null or at most 1000 characters, `splits` is null or 2 to 20 parts in the shape above, and `is_capital` is a boolean. Null in `to` removes the split. An `adjusted_cents` equal to the original amount is stored as null. All changes apply in one transaction, or none do. Returns `{updated}`, the number of changed rows. To undo, send the same request with `from` and `to` swapped.
- `GET /healthz`: checks that both databases answer. It does not read the tables, so it does not notice a missing table or grant.

### contributions

The Contributions tab reads `registered_contributions` and `contribution_room`. Deposits are grouped by `tax_year`, not calendar year, so RRSP deposits made in the first 60 days of a year count for the previous tax year. The newest tax year is selected by default, so room and remaining are visible immediately. Choosing **All years** totals each plan across all loaded tax years and breaks that total down by tax year. Contribution room and remaining room are annual, so those figures and the monthly chart appear only when a single tax year is selected; in All years the chart shows contributions by tax year instead. Deposits show `account_name` when it is set, otherwise the `account` ID.

Errors of the edit request:

| status | meaning |
|---|---|
| 400 | malformed body, repeated ID, unknown subcategory, an amount that is not whole cents or does not fit the column, a comment that is not text or is too long, non-boolean `is_capital`, or parts that are malformed, 0, or do not add up to the amount |
| 403 | the request did not come from the app's own page |
| 404 | unknown book |
| 409 | a row is missing, or it or its parts no longer match `from`; nothing was changed |
| 503 | database unavailable |

The Kubernetes probes use `/`, never `/healthz`. `/healthz` can take 10 seconds when the databases do not answer, and a database outage must not restart the app.

### edit rules

The transactions table edits the category, amount, comment and capital flag of one transaction, or the category or capital flag of several ticked rows. **Split** and **Mark capital** / **Mark non-capital** live in the category menu; each split part is its own row, while `is_capital` applies to the whole transaction (including all parts of a split). Refunds are separate transactions, so mark a refund of a capital purchase as capital too. Undo reverses the last save, until the page is reloaded or the book is switched. These rules hold for every change to an amount:

- An edited amount goes to `expenses.adjusted_cost`.
- `cost` is never overwritten. The statement loader uses it to recognize transactions that are already loaded.
- Reports use `COALESCE(adjusted_cost, cost)`.

These rules hold for a split:

- The parts are rows in `expense_splits` and always add up to `COALESCE(adjusted_cost, cost)`. The server checks this, the database does not.
- Reports by category use the parts instead of the transaction's own category, which stays stored for when the split is removed.
- The amount of a split transaction cannot be edited on the page. Remove the split first.
- If the parts do not add up, for example after a change by hand in SQL, the page counts the transaction as not split and shows "split does not add up".

`db/grants.sql` enforces this: `finance_web` can read, and can update only the category, subcategory, `adjusted_cost`, `comments` and `is_capital` of a transaction. In `expense_splits` it can also insert and delete. When `contribution_room` and `registered_contributions` exist in a database, `grants.sql` grants read-only `SELECT` on both.

### source accounts

Each transaction has `source_account`: the stable code of the account that paid it, or null when the account is unknown. The importers store a code only for new imports; rows that existed before source accounts were added keep NULL permanently and are not backfilled. The API returns the field on every transaction row of both books. `POST /api/books/<book>/edit` never reads or writes it.

The page shows a label instead of the code:

| `source_account` | shown as |
|---|---|
| null | Unknown |
| `amex` | Amex |
| `ws_debit` | Wealthsimple Debit |
| `ws_credit` | Wealthsimple Credit |
| `simplii_debit` | Simplii Debit |
| `rogers` | Rogers Mastercard |
| `simplii_visa` | Simplii Visa |
| `bmo` | BMO |
| `canadian_tire` | Canadian Tire |
| `cibc_mc` | CIBC Mastercard |
| `rbc_cc` | RBC Credit Card |
| `td_debit` | TD Debit |
| `td_visa` | TD Visa |
| any other code | the code as stored |

`amex_annual` is an import type, not a stored value: the importers store `amex` for both regular and annual Amex statements. If a row already holds `amex_annual`, it shows as Amex and is grouped with `amex`. The other labels are the registry descriptions in `mypersonalfinance/sources/registry.py`; a code with no entry is shown as stored.

The label is the **Source Account** column of the transactions table. The **Source Account** filter in the transactions card lists one entry per label present in the loaded book, including **Unknown** when some rows have null, plus **All sources**. It combines with the search, category, period and type filters. **Clear filters** resets it with the others and shows every row again.

The **Source Accounts** card groups the same rows as the spending total above it: the dashboard Period selector, the expense class (All, Non-capital or Capital) and `COALESCE(adjusted_cost, cost)` in cents. It ignores the transactions filters. Its amounts add up to the total above: a split transaction contributes one row per part, and the parts add up to the transaction amount, so a split is not counted twice. The Share column is the group's percentage of that total, shown as `—` when the total is not positive (for example, a period whose refunds exceed its purchases).

Source accounts are read-only in the app. Category, amount, comment, capital and split edits never change `source_account`, and `db/grants.sql` is unchanged: `finance_web` can still update only `category_id`, `subcategory_id`, `adjusted_cost`, `comments` and `is_capital`, so Postgres refuses an update of `source_account` (like `cost`, `date` or `merchant`).

### excel download

The transactions card has two buttons. Both files are newest first and include edits saved since the page loaded.

- **Download filtered** saves `<book>-transactions-filtered.xlsx` with every row that matches the filters and the All, Non-capital and Capital choice, on all pages of the table. The count and total above the table describe the same rows. A category or type filter can match only some parts of a split, and then the file holds only those parts. With no filter set it holds the same rows as **Download all**.
- **Download all** saves `<book>-transactions.xlsx` with every transaction that the page loaded for the book, ignoring the filters and that choice. For `finance` that means dates from 2024-01-01 onward, because the API returns no earlier rows (see [data](#data)).

In both files:

- The sheet has one row per table row: a split transaction has one row per part, marked `1 of 3` in **Split part** and sharing one **ID**. **Amount** is the amount of the part, so the column adds up without counting a split twice. A split whose parts do not add up is one row with the whole amount, as on the page.
- **Original amount** is `cost`, before any edit. For a split only the first part holds it, so that column adds up too.
- Dates are Excel dates and amounts are numbers. Merchants, comments and names are stored as text, never as formulas.

The browser builds the file in `site/xlsx.js` from the rows it already has, so there is no extra API request, server code or library.

## tests

The API tests need a disposable Postgres and connect only to `127.0.0.1:5434`. From the repo root:

    node --test myfinanceweb/tests/*.test.mjs

    docker run --rm -d --name myfinanceweb-test -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:5434:5432 postgres:19
    until docker exec myfinanceweb-test pg_isready -q -h 127.0.0.1; do sleep 1; done
    (cd myfinanceweb/app && uv run --no-project --python 3.13 --with-requirements requirements.txt python -m unittest -v)
    docker stop myfinanceweb-test

### frontend verification and browser parity tests

The frontend project in `myfinanceweb/frontend/` uses Node 24 and a locked npm install. Install dependencies and Playwright Chromium once:

    cd myfinanceweb/frontend
    npm ci --strict-peer-deps
    npx playwright install chromium

Run type checks, unit tests, production build, and browser tests:

    cd myfinanceweb/frontend
    npm run verify

`npm run test:e2e` runs the Playwright suite in `e2e/` against the real Flask server (`app/server.py`) backed by in-memory synthetic fixtures (`e2e/fixtures.json` via `e2e/fixture_server.py`). It never reads real financial records or connects to PostgreSQL. Target either frontend with the same suite:

    MYFINANCEWEB_TARGET=legacy npm run test:e2e -- --update-snapshots=all
    MYFINANCEWEB_TARGET=react npm run test:e2e -- --update-snapshots=none

Optional overrides: `MYFINANCEWEB_SITE_DIR` (explicit absolute static root), `MYFINANCEWEB_E2E_PORT` (default `18000`), and `MYFINANCEWEB_PYTHON` (override Python interpreter; by default auto-selects `python3` if `flask` and `psycopg` are installed, otherwise falls back to `uv run --no-project --python 3.13 --with-requirements ../app/requirements.txt python`).

Run the legacy suite first. It generates temporary screenshot references for desktop and mobile in light and dark modes. React compares against those images using the same Chromium build. This detects differences between the two frontends. Changes shared by both can pass. Before retiring the legacy site, replace it with reviewed Linux baselines.

The myfinanceweb workflow cancels superseded runs on the same ref and limits each job to 5–20 minutes. It checks types and lint in application code, Playwright tests and configuration. Failed browser runs retain reports, screenshots and traces for seven days. The dependency job fails for high or critical npm advisories and any known vulnerability in the resolved Python application dependencies.

From `frontend/`, run `../tests/release.sh dist` after building to exercise staging, corruption checks and recovery with a stubbed kubectl. CI uses independent disposable PostgreSQL 19 services for API tests and browser persistence tests.

For browser persistence tests, build the frontend and run `npm run test:postgres` from `frontend/` against a fresh disposable PostgreSQL instance on `127.0.0.1:5434`. Use the Docker command above with an empty data directory. The suite recreates both books and the test role. Destroy the test instance after each run. Never point it at a live database.

## first deploy

The Mac commands run in bash from the repo root. In this order:

1. Database role and database secret, from the Mac. These work before the branch is merged.
2. Merge, push the image from the Mac (see build and deploy), and run `git pull` in `/home/nathan/git/mykube` on `rpi5`.
3. DNS and TLS. The certificate step needs the pulled `myfinanceweb/` folder on `rpi5`.
4. `deploy.sh`, then the check after deploy.

Without the secret or the image the pod cannot start, `deploy.sh` fails after waiting for it, and `deploy-all.sh` stops there.

## database role

Both databases need the columns `expenses.adjusted_cost` and `expenses.is_capital` and the table `expense_splits` first; they come from the `mypersonalfinance` repo. Then create the role and store both connection URLs in Bao, on the Mac. The password goes only through stdin, so it stays off the screen and out of process arguments and the shell and `psql` history:

    db_password="$(openssl rand -hex 24)" &&
    printf "CREATE ROLE finance_web LOGIN PASSWORD '%s';\n" "$db_password" |
      ssh rpi5 'sudo -u postgres psql -v ON_ERROR_STOP=1' &&
      printf 'postgresql://finance_web:%s@10.20.0.167:5432/finance' "$db_password" |
      bao-create myfinanceweb/FINANCE_DATABASE_URL &&
      printf 'postgresql://finance_web:%s@10.20.0.167:5432/parents_finance' "$db_password" |
      bao-create myfinanceweb/PARENTS_FINANCE_DATABASE_URL

A failed step stops the rest. If `CREATE ROLE` fails, start over with a new password, because Postgres writes the failed statement to its log. If a `bao-create` fails, repeat only from there, while the variable is still set. When all three have worked:

    unset db_password

Apply the grants in both databases, from the Mac:

    ssh rpi5 'sudo -u postgres psql -v ON_ERROR_STOP=1 -d finance' < myfinanceweb/db/grants.sql
    ssh rpi5 'sudo -u postgres psql -v ON_ERROR_STOP=1 -d parents_finance' < myfinanceweb/db/grants.sql

Allow the pod network in `/etc/postgresql/19/main/pg_hba.conf` on `rpi5`:

    host finance,parents_finance finance_web 10.42.0.0/16 scram-sha-256

Check the file in `psql` as a superuser, and reload only if the first query returns no rows:

    SELECT line_number, error FROM pg_hba_file_rules WHERE error IS NOT NULL;
    SELECT pg_reload_conf();

The dumps from `cron-scripts/pg-backup.sh` hold the grants but not the role or its password. On a new server, create the role before restoring a dump, or the grants in it fail. Use the password from the URLs in Bao, not a new one.

## database secret

The pod reads `FINANCE_DATABASE_URL` and `PARENTS_FINANCE_DATABASE_URL` from the secret `myfinanceweb-secrets` in namespace `myfinanceweb`. The secret is not in git. The values are the two URLs stored in Bao above. Their host is the address of `rpi5`, because `localhost` would be the pod itself.

Create or update the secret from the Mac, which has the `bao-get` helper. Send both values in one command, because applying a secret with one key removes the other:

    ssh rpi5 'export KUBECONFIG=$HOME/.kube/config; kubectl get namespace myfinanceweb || kubectl create namespace myfinanceweb'
    finance_url="$(bao-get myfinanceweb/FINANCE_DATABASE_URL)" &&
      parents_url="$(bao-get myfinanceweb/PARENTS_FINANCE_DATABASE_URL)" &&
      printf 'FINANCE_DATABASE_URL=%s\nPARENTS_FINANCE_DATABASE_URL=%s\n' "$finance_url" "$parents_url" |
      ssh rpi5 'export KUBECONFIG=$HOME/.kube/config; kubectl -n myfinanceweb create secret generic myfinanceweb-secrets --from-env-file=/dev/stdin --dry-run=client -o yaml | kubectl apply -f -'
    unset finance_url parents_url

A running pod keeps the old values until `deploy.sh` restarts it.

## dns and tls

- DNS: `myfinance.internal` is in `unbound/pi.conf` (A `10.20.0.167`, AAAA `fd10:20::167`). Unbound runs on rpi4 (`10.20.0.203`), not on the site host rpi5. Copy the file to rpi4, check it, and restart unbound:

      scp unbound/pi.conf rpi4:/tmp/pi.conf
      ssh rpi4 'cp /etc/unbound/unbound.conf.d/pi.conf ~/pi.conf.bak'
      ssh rpi4 'sudo install -m 644 /tmp/pi.conf /etc/unbound/unbound.conf.d/pi.conf && \
        unbound-checkconf && sudo systemctl restart unbound'

- TLS: the certificate lives on rpi5 and is made with the rpi5 `mkcert` root CA. The client Mac or browser must trust that CA (on rpi5 it is `~/.local/share/mkcert/rootCA.pem`). Create the certificate and secret on rpi5; `deploy.sh` applies `tls-secret.yaml` with the other files:

      cd myfinanceweb
      mkcert myfinance.internal
      kubectl get namespace myfinanceweb || kubectl create namespace myfinanceweb
      kubectl -n myfinanceweb create secret tls myfinanceweb-tls \
        --cert=myfinance.internal.pem --key=myfinance.internal-key.pem \
        --dry-run=client -o yaml > tls-secret.yaml

`tls-secret.yaml` and `*.pem` are gitignored and exist only on rpi5. A rebuilt Pi needs a new cert. Without the secret, Traefik uses its default self-signed certificate.

## build and deploy

Build and push the Flask image when `app/server.py` or `app/requirements.txt` changes:

    cd myfinanceweb/app
    ./dockerbuild.sh v7

The tag must match `image` in `deployment.yaml`. The image must be pushed, and `rpi5` must have the updated files (commit and pull, or copy them), before you run on `rpi5` from the repo checkout:

    ./myfinanceweb/deploy.sh

Or use the root `./deploy-all.sh`. The module is also in the `homepage` bookmarks as `https://myfinance.internal/`. Changes to `site/` show up without a restart because the folder is mounted from `rpi5`.

### check after deploy

A finished rollout does not prove that data loads, because the probes never touch the databases. Request both books on `rpi5`; this prints only the status codes:

    for book in finance parents_finance; do
      curl -s -o /dev/null -w "$book %{http_code}\n" --cacert ~/.local/share/mkcert/rootCA.pem \
        --resolve myfinance.internal:443:10.20.0.167 "https://myfinance.internal/api/books/$book"
    done

Both must be `200`. `503` means the database part failed: check the role, grants, tables, `pg_hba.conf`, and secret. `000` means no connection or a certificate problem.

## react frontend release and rollback (opt-in)

By default, `deployment.yaml` still mounts `/home/nathan/git/mykube/myfinanceweb/site`, so existing `./myfinanceweb/deploy.sh` and `./deploy-all.sh` runs keep working with no release staged. Cutover to the built React frontend is opt-in and builds off `rpi5` so Node stays off the Pi.

1. Build and verify locally from a clean locked install:

       cd myfinanceweb/frontend
       npm ci --strict-peer-deps
       npm run typecheck && npm run build
       ../stage-release.sh verify dist

2. Stage the built `dist/` tree into a new immutable release directory outside the Git checkout (never overwrite a live release). For example, stage locally and copy to `rpi5` under `/srv/myfinanceweb/releases/<release-id>`:

       release_id="$(date -u +%Y%m%dT%H%M%SZ)-$(git rev-parse --short HEAD)"
       ./myfinanceweb/stage-release.sh stage "$release_id" /tmp/myfinanceweb-releases myfinanceweb/frontend/dist
       scp -rp "/tmp/myfinanceweb-releases/${release_id}" "/tmp/myfinanceweb-releases/${release_id}.sha256" rpi5:/srv/myfinanceweb/releases/
       ssh rpi5 "/home/nathan/git/mykube/myfinanceweb/stage-release.sh check /srv/myfinanceweb/releases/${release_id}"

   `stage-release.sh` validates `index.html`, rejects external asset URLs, confirms every referenced local asset exists inside `dist/`, sets readable permissions for UID 10001 (`u+rwX,go+rX,go-w`), and writes and verifies `<release-id>.sha256`.

3. Opt in to cutover by updating only `spec.template.spec.volumes[0].hostPath.path` in `myfinanceweb/deployment.yaml` to `/srv/myfinanceweb/releases/<release-id>`. Keep `mountPath: /srv/site`, `SITE_DIR: /srv/site`, `type: Directory`, and `strategy.type: Recreate` unchanged.

4. Deploy on `rpi5` with `./myfinanceweb/deploy.sh` (or `./deploy-all.sh` after staging). On `rpi5` (or when `MYFINANCEWEB_CHECK_SITE=1`), `deploy.sh` checks that `hostPath.path` exists, contains `index.html`, and passes the mandatory asset, permission and checksum checks for staged releases.

5. Verify after cutover (read-only): check the HTTPS page, referenced JS and CSS assets return `200`, both book API endpoints return `200` (see [check after deploy](#check-after-deploy)), and confirm rendered totals, charts, and Excel download match expectations. Refresh an already-open tab after the `Recreate` rollout completes.

6. Roll back for any wrong amount, broken edit workflow, or missing asset: restore the previous `hostPath.path` (for the first switch, `/home/nathan/git/mykube/myfinanceweb/site`) in `myfinanceweb/deployment.yaml`, redeploy with `./myfinanceweb/deploy.sh`, and repeat the smoke checks. Keep the previous release directory intact until rollback is proven.
