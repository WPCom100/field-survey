# Operations — Field Survey server

Production (D67 option A): one DigitalOcean Basic Droplet, 2 vCPU / 4 GB (resized from 2 GB on 2026-10-10, §3.6), Ubuntu 24.04, running the Compose stack in `server/` (Caddy → api, worker, Postgres 16 in the named volume `pgdata`). Objects live in Cloudflare R2. Public name: `https://survey.wpcom.cloud`.

| Thing | Where |
|---|---|
| Droplet | DigitalOcean, `142.93.54.143`, Ubuntu 24.04, SSH as `root` with `~/.ssh/field_survey_droplet` on Landry's PC (no passphrase; added to `/root/.ssh/authorized_keys`; re-made 2026-11-08 when the old key was gone, pasted in through the DigitalOcean Droplet Console). `~/.ssh/config` has `Host droplet` with that key and `UserKnownHostsFile` = the repo's `server/deploy/known_hosts`, so `ssh droplet` works |
| Checkout | `/opt/field-survey` (git clone over a read-only GitHub deploy key) |
| Config | `/opt/field-survey/server/.env` (master copy: `server/.env.production` on Landry's PC, never committed) |
| DNS | Cloudflare zone `wpcom.cloud`: `A survey → 142.93.54.143`, **DNS only** (grey cloud), so Caddy can get and renew its Let's Encrypt certificate itself |
| Objects | R2 bucket from `S3_BUCKET`, endpoint `https://<account-id>.r2.cloudflarestorage.com` |
| TLS | Caddy, automatic; certificates in the `caddy_data` volume |

`.env` sets `COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml`, so on the Droplet a plain `docker compose …` already uses the production override: no local S3 service, Postgres not published to the host, `restart: unless-stopped`, logs capped at 5 × 10 MB per container.

Every command below runs on the Droplet in `/opt/field-survey/server` unless it says "on the PC".

## 1. Provision (once)

1. **Droplet.** Basic, Regular, 2 vCPU / 4 GB, Ubuntu 24.04 LTS, the team SSH key added. Paid Droplet backups off (D67: backups go to R2, §3.1).
2. **DNS.** In Cloudflare, add `A survey 142.93.54.143` with the proxy **off** (grey cloud). Check from the PC: `nslookup survey.wpcom.cloud 1.1.1.1`.
3. **R2.** In Cloudflare → R2, create an API token with *Object Read & Write* scoped to the bucket. Put the account id, bucket, access key id and secret into `server/.env.production` on the PC.
4. **Base setup** (swap, Docker, firewall, unattended upgrades). On the PC:
   ```
   scp -i ~/.ssh/field_survey_droplet server/deploy/provision.sh root@142.93.54.143:/root/
   ssh -i ~/.ssh/field_survey_droplet root@142.93.54.143 bash /root/provision.sh
   ```
   The script is idempotent. It adds a 2 GB `/swapfile` (swappiness 10), installs Docker Engine and the compose plugin, and opens only 22/80/443 in `ufw`.
5. **Checkout.** *(Done 2026-10-10 in T06: deploy key titled `droplet survey.wpcom.cloud`; the earlier tar copy sits in `/opt/field-survey.pre-git`. The Compose project name stays `server`, so the `server_pgdata` volume carried over.)* On the Droplet: `ssh-keygen -t ed25519 -N "" -f ~/.ssh/github_deploy`. Add the public key as a read-only deploy key (on the PC: `gh repo deploy-key add <pubkey-file> --title droplet`). Then add `Host github.com` / `IdentityFile ~/.ssh/github_deploy` to `~/.ssh/config` and run `git clone git@github.com:WPCom100/field-survey.git /opt/field-survey`.
6. **Config.** On the PC: `scp -i ~/.ssh/field_survey_droplet server/.env.production root@142.93.54.143:/opt/field-survey/server/.env`. On the Droplet: `chmod 600 .env`.
7. **Start.**
   ```
   docker compose build
   docker compose up -d postgres
   docker compose run --rm api alembic upgrade head
   docker compose run --rm api python -m app.storage check     # writes/reads/deletes one R2 object
   docker compose up -d
   ```
8. **Check** from anywhere (PC or iPad Safari for the first line):
   ```
   curl https://survey.wpcom.cloud/health                       # {"status":"ok","commit":…,"migration":…}
   curl https://survey.wpcom.cloud/auth/config                  # {"mode":"entra",…} since 2026-11-09 (D270)
   ```
   In the app: first launch shows Connect to server with `https://survey.wpcom.cloud` filled in (D269); **Sign in with Microsoft** with an ilxlighting.com account. Since 2026-11-09 the server is `AUTH_MODE=entra` (D270): the shared token and the team picker open nothing (`/team` with the token is 401); `AUTH_MODE=both` brings them back (§4.3).

## 2. Update (D154, T85)

### 2.1 Automatic: push to `main`

Every push to `main` runs `.github/workflows/ci.yml`. When the `server`, `client` and `e2e` jobs pass:

1. **`deploy`** SSHes to the Droplet with the deploy-only key and sends the commit sha. The key is a forced command (§2.3), so the Droplet runs `server/deploy/deploy.sh <sha>`:
   `git fetch` + `git checkout --detach <sha>` → `docker compose build` (the old containers keep serving) → `pg_dump -Fc` to `/root/deploys/<sha>.dump` (the newest 10 are kept) → `alembic upgrade head` → `docker compose up -d` → waits up to 2 min for the api's `/health` to report the sha. A failing step exits non-zero, so a failed build, dump or migration stops before `up -d` and the old stack is still serving. The job then checks the public `https://survey.wpcom.cloud/health` too.
2. **`update`** (only after `deploy` passed, only on a push) publishes the JS to the `production` channel from Linux, with the commit subject as the message (§5.5, D157). TestFlight iPads take it on their next two launches.

`concurrency` groups `deploy` and `update` keep two pushes from overlapping; a newer push waiting in line replaces an older one that has not started. A red job emails the repo owner. **Accepted consequence (D154 (5)):** every push to `main`, a mid-task commit included, reaches the field iPads.

Check a deploy: `curl -s https://survey.wpcom.cloud/health` → `{"status":"ok","commit":"<sha>","migration":"<alembic revision>"}`; the iPad's Sync screen shows the same short commit beside the server URL. `eas update:list --branch production --non-interactive` shows the new update row.

**Migrations run automatically**, behind the dump (D154 (3)). They are forward-only in `packages/core`; on the server a bad one is recovered from the dump (§2.4).

### 2.2 Manual fallback

The same script, by hand on the Droplet (when GitHub Actions is down, or to watch every step):

```
bash /opt/field-survey/server/deploy/deploy.sh <full 40-character sha>
```

Then publish the JS from the PC (§5.5, *Publish*), unless the deploy was a rollback. The commit `/health` reports is whatever `GIT_SHA` the image was built with: a plain `docker compose up -d --build` without the script reports `dev`.

Changing `.env`: edit the master copy on the PC, `scp` it as in §1.6, then `docker compose up -d` (containers whose env changed are recreated). No deploy needed.

### 2.3 Secrets and the deploy key (once)

| GitHub secret (repo → Settings → Secrets and variables → Actions) | What | Made by |
|---|---|---|
| `DROPLET_SSH_KEY` | private half of a **deploy-only** ed25519 key, no passphrase | Claude in T85 (2026-10-13) |
| `DROPLET_HOST` | `142.93.54.143` — the IP, because the pinned `server/deploy/known_hosts` names the IP | Claude in T85 |
| `EXPO_TOKEN` | an Expo **robot** token (expo.dev → account → Access tokens → Robot users), role Developer | Landry (2026-10-13) |

Make a new deploy key (rotation, or a new Droplet). On the PC, in Git Bash, outside the repo:

```
ssh-keygen -t ed25519 -N "" -C "github-actions deploy" -f ~/field_survey_ci
gh secret set DROPLET_SSH_KEY < ~/field_survey_ci
gh secret set DROPLET_HOST --body 142.93.54.143
```

Then put the public half on the Droplet as a forced command, so the key can run nothing but the deploy script (the sha arrives as `$SSH_ORIGINAL_COMMAND`):

```
echo "restrict,command=\"bash /opt/field-survey/server/deploy/deploy.sh\" $(cat ~/field_survey_ci.pub)"   | ssh -i ~/.ssh/field_survey_droplet root@142.93.54.143 'cat >> /root/.ssh/authorized_keys'
rm ~/field_survey_ci ~/field_survey_ci.pub
```

Remove the old line from `/root/.ssh/authorized_keys` when rotating. A new Droplet also needs a new `server/deploy/known_hosts` (`ssh-keyscan -t ed25519 <ip>`, checked against the DigitalOcean console) and a new `DROPLET_HOST`. The Droplet's own read-only GitHub deploy key (§1.5) is separate and unchanged.

### 2.4 Roll back

1. **Server:** GitHub → Actions → *ci* → **Run workflow** with the previous good sha (or `gh workflow run ci.yml -f sha=<sha>`). It tests that commit and deploys it; it never publishes an update. If the bad deploy ran a migration, the old code does not downgrade it: restore `/root/deploys/<bad sha>.dump` (taken just before that migration) with §3.3 after the rollback deploy, or fix forward.
2. **JS:** `eas update:republish` of the previous update group (§5.5, *Roll back*), never past a `packages/core` migration.

## 3. Backup and restore

### 3.1 Automated backups (T06, D79)

The `worker` runs `app/backup.py` once a minute (`backup.tick()`). With `BACKUP_ENABLED=true`:

| Job | When | What |
|---|---|---|
| Dump | daily, first tick at or after `BACKUP_HOUR_UTC` (08 = 03:00 Houston CDT / 02:00 CST) | `pg_dump -Fc` → `S3_BUCKET/backups/pg/survey-<UTC stamp>.dump` |
| Prune | right after each dump | deletes dumps older than `BACKUP_RETENTION_DAYS` (90), always keeping the newest. Done in code because the R2 token is Object Read & Write only and gets AccessDenied on bucket lifecycle rules |
| Master export | daily, first tick at or after `BACKUP_HOUR_UTC` (D149, D152, T82) | one xlsx export per project by the `export` user into the bucket (`blobs/<sha256>`, in the export history), **skipped when the project has no edit since its last one**; files older than `EXPORT_BACKUP_RETENTION_DAYS` (183 ≈ 6 months) are deleted, each project's newest always kept. See `server/docs/exports.md` |
| Copy | once per ISO week, on or after `BACKUP_COPY_WEEKDAY` (7 = Sunday), after that day's dump | `rclone copy --checksum --no-update-modtime` (never `sync`) of the **whole** main bucket (photos, sheets, dumps) to `BACKUP_COPY_BUCKET`; writes `backups/copy-markers/<year>-W<nn>` when done. Skipped (log `backup_copy_skipped`) while `BACKUP_COPY_BUCKET` is empty. Killed after `BACKUP_COPY_TIMEOUT_MINUTES` (60); a failed copy logs `backup_copy_backoff` and is not tried again until the next day (T123, D225) |

"Already done" is read from R2 (today's dump key, this week's marker), so a restart or a missed night simply runs on the next tick. A failure logs `backup_failed` and retries a minute later. A failed **copy** waits for the next day instead, because the worker is serial and a copy retried every minute starved the job queue (2026-10-18, T123). With the copy on Sunday, a failed copy is not retried until the next week unless it is run by hand. Nothing stops the worker. The copy bucket keeps everything it has ever received, because dumps pruned in the main bucket are not deleted there.

By hand (in `/opt/field-survey/server`):

```
docker compose exec worker python -m app.backup list            # dumps in R2
docker compose exec worker python -m app.backup dump            # dump now
docker compose exec worker python -m app.backup copy            # copy now
docker compose exec worker python -m app.backup copy -vv --dump headers   # copy now, every request and response logged (T123)
docker compose exec worker python -m app.backup prune
docker compose logs worker | grep backup_                        # backup_dump / backup_prune / backup_copy / backup_failed
docker compose logs worker | grep export_                        # export_daily_unchanged / export_backup_pruned / export_daily_failed
```

**Copy bucket:** `field-survey-backup`, same account and same token as the main bucket (set up 2026-10-10; first copy 06:01:35Z, `rclone check` 0 differences). To set one up again: In Cloudflare → R2, create the bucket (suggested `<S3_BUCKET>-copy`). Then create an API token with *Object Read & Write* on **both** buckets, or a separate token for the copy bucket. In `server/.env.production` set `BACKUP_COPY_BUCKET`, and `BACKUP_COPY_ACCESS_KEY`/`BACKUP_COPY_SECRET_KEY` (+ `BACKUP_COPY_ENDPOINT` if it is in another account) when the token differs from `S3_*`. Then `scp` it as in §1.6, run `docker compose up -d worker`, run the copy by hand once and check the bucket in the dashboard.

**rclone and R2 (T123, D225).** The image installs rclone from its own release (`RCLONE_RELEASE` + `RCLONE_ZIP_SHA256` in `server/Dockerfile`), not Debian's 1.60. The weekly copy failed on 2026-10-18 with `NotImplemented` (501) on every object, the first copy onto a non-empty copy bucket. The likely cause is the self-copy rclone sends to fix a destination object's modtime, which R2 refuses, so the copy compares by size + MD5 (`--checksum`) and never rewrites what is already there (`--no-update-modtime`). That is safe because objects are never overwritten (A14). The fix was checked on the Droplet on 2026-10-30: a copy with no 501, then a second one with nothing to transfer. If a copy fails again, run it by hand with `-vv --dump headers` and look for the request just before the 501.

### 3.2 Manual dump

The deploy script takes one before every migration (§2.1, `/root/deploys/<sha>.dump`). By hand:

```
docker compose exec -T postgres pg_dump -U survey -Fc survey > /root/survey-$(date +%F-%H%M).dump
```

### 3.3 Restore

1. Get a dump: a manual one from `/root`, or the latest from R2:
   ```
   KEY=$(docker compose exec -T worker python -m app.backup list | tail -1)
   docker compose exec -T worker python -m app.backup fetch "$KEY" > /root/restore.dump
   ```
   On a new Droplet with no stack yet, use the Cloudflare dashboard (R2 → bucket → `backups/pg/` → Download) and `scp` the file up.
2. Stop writers: `docker compose stop api worker` (skip for a drill).
3. Restore into a scratch database first and look at it:
   ```
   docker compose exec -T postgres createdb -U survey survey_restore
   docker compose exec -T postgres pg_restore -U survey -d survey_restore --no-owner --exit-on-error < /root/restore.dump
   docker compose exec postgres psql -U survey -d survey_restore -c "select count(*) from op"
   ```
4. Swap it in:
   ```
   docker compose exec postgres psql -U survey -d postgres -c "alter database survey rename to survey_old"
   docker compose exec postgres psql -U survey -d postgres -c "alter database survey_restore rename to survey"
   docker compose start api worker
   ```
5. Once the app checks out, `drop database survey_old`.

R2 objects are content-addressed and never overwritten (A14), so restoring the database never needs a matching object restore. Rows may point at blobs that were uploaded after the dump. The iPads still hold those and re-sync them. If the main bucket itself is lost, point `S3_BUCKET` at the copy bucket (§3.1) until a new main bucket is filled with `rclone copy` the other way.

### 3.4 Lost Droplet

Create a new Droplet, follow §1, restore the latest dump from R2 (§3.3, step 3 straight into `survey`), then point DNS at the new IP. The iPads keep their outboxes and push again once the server answers.

### 3.5 Restore drill log

| Date (UTC) | Dump | Steps (§3.3, into `survey_restore`, writers left running) | Result |
|---|---|---|---|
| 2026-10-10 (T06) | `backups/pg/survey-2026-10-10T054850Z.dump`, 97,397 bytes, taken 05:48:50Z | start 05:50:46Z → fetched from R2 05:50:49Z → `pg_restore --exit-on-error` done 05:50:51Z → scratch dropped 05:50:52Z | Row counts identical to live on all 30 tables (incl. `app_user` = 3), `alembic_version` = `0001`. 6 s end to end at this size |

Repeat the drill after T27 (first real data) and then once per milestone; add a row each time.

### 3.6 Resize the Droplet

DigitalOcean → Droplet → Power off → Resize → **CPU and RAM only** (keeps the disk, so it can be resized back) → Power on. Compose restarts on boot (`restart: unless-stopped`); check with `docker compose ps` and `/health`.

## 4. Day to day

| Task | Command |
|---|---|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f --tail=200 api` (or `worker`, `caddy`) |
| Memory / swap | `free -h`; per container `docker stats --no-stream`. The worker is capped at 2 GB (`docker-compose.prod.yml`, T124): a job past it kills the worker alone, the API keeps answering, and `docker compose logs worker \| grep import_recovered` shows the batch re-queued (first time) or failed (second). A plan sheet reads in child processes of the worker (T230): `docker top server-worker-1` shows the child, `grep plans_stage_died` a sheet that ran one out of memory (its batch failed with a reason, the worker went on) |
| Crops / riser blank on the iPads | Since T129 the iPad says why (timeout, not reachable, 404, 5xx). On the server: `curl -s https://survey.wpcom.cloud/health`; `docker compose logs --timestamps api \| grep -E '/crop\|/blobs/.*/content\|GET /imports' \| tail -50` (status and time of each crop and download); `docker compose logs --timestamps caddy \| grep -E '50[234]' \| tail` (the API not answering behind Caddy); then the Memory row above. Logs are capped at 5 × 10 MB per container, so an old window may be gone |
| Disk | `df -h /` and `docker system df` |
| Prune old images | `docker image prune -f` after an update |
| Rotate the shared token | new `SURVEY_SHARED_TOKEN` in `.env`, `docker compose up -d api`, then re-enter it on each iPad |
| Add a team name | `TEAM_NAMES_CSV` in `.env` or `POST /team` — token mode only. The Droplet is Microsoft-only (`AUTH_MODE=entra`) and has no `TEAM_NAMES_CSV` since 2026-11-18: there a name would make an interim user that holds that person's first sign-in at `merge_pending` (T214) |
| Retire someone (D269) | `docker compose exec api python -m app.users retire <name> …`: off the team picker and Setup → Assignments, still named on History (nothing is deleted). `list` shows everyone (active / retired, signed in / team picker); `restore <name>` undoes it, as does adding the name in the picker or the person adopting the row at a Microsoft sign-in |
| Rotate the Claude API key (D189) | new key in the Anthropic Console → `ANTHROPIC_API_KEY` in `server/.env.production` on the PC (and `server/.env` for local runs) → `scp` as in §1.6 → `docker compose up -d worker`; revoke the old key last. `CLAUDE_MODEL` sits beside it (`claude-opus-5-5`; `claude-fable-5-1` to step up) |
| OCR (tesseract) | in the image via `apt-get install tesseract-ocr` (Dockerfile) and in CI; `docker compose exec worker tesseract --version` to check. On the PC: the UB-Mannheim build at `C:\Program Files\Tesseract-OCR` (or `TESSERACT_CMD`), see §4.1 |

Monitoring: an external uptime monitor pings `https://survey.wpcom.cloud/health` (PLAN §8). The worker heartbeat row arrives with the job runner.

### 4.1 Pending actions (2026-10-15)

- **Replace the temporary Claude API key.** The key now in `server/.env` and `server/.env.production` was pasted into a Claude Code chat on 2026-10-15 (so it has been through a transcript) and is marked `TEMPORARY` in both files. Rotate it per the runbook row above once T43 is deployed and working; it has not been copied to the Droplet yet — T43 has shipped, so do that now with the §1.6 `scp` + `docker compose up -d worker` (until then a riser upload on the Droplet lands its drafts without endpoints, `stats.claude = unavailable`). The T43 recording run on the PC spent about $2 of this key (26 band calls at effort high).
- ~~**Install Tesseract on the PC.**~~ *(Done 2026-10-15 by Landry: `winget install UB-Mannheim.TesseractOCR` → `tesseract v5.4.0.20240606` at `C:\Program Files\Tesseract-OCR`. The OCR tests now run on the PC: 9 pass, 3 fail by one row — this build drops BOM p.3 line 630 (`P-DOC-C-SR-4`, qty 1, FLOOR 20) that the Linux `tesseract-ocr` of the image and CI reads → **T109**. The Droplet uses the image, so production is unaffected.)* `server/app/ocr.py` looks for `C:\Program Files\Tesseract-OCR\tesseract.exe` (or `TESSERACT_CMD`). The installer is already downloaded — `winget install UB-Mannheim.TesseractOCR` or https://github.com/UB-Mannheim/tesseract/wiki — but it needs a UAC prompt the Claude Code shell cannot show, so run it by hand. Until then the 4 OCR tests in `server/tests/test_bom.py` skip with that reason on the PC; they pass in the api container (`docker compose build api`, then run pytest inside it with `fixtures/`, `app/` and `tests/` mounted) and in CI.

### 4.2 Moving a project to the D196 categories (T112, D201)

The eleven categories replace the master's eight through a rename ruling applied **on the iPad**,
not by the server. Per project, in this order: (1) run the DaVinci library import (T111) so the
catalogue types with their roles exist; (2) Setup → Vocabulary → **Load standard values** — adds
the eleven and marks `Relay panel`, `Foundry panel`, `EBDK`, `NSPS`, `Equipment rack` as old
spellings; (3) Lint → Value outside vocabulary → **Fix all via ruling**, one rename per old
spelling (standing, with who / when / reason). A device whose new category names no role
(`Power Distribution`, `Equipment`) is read by its library type: on Centennial the 11 relay
panels (`CTxxLCPA/B`, whose Device text is the panel tag) need their type picked on the card
afterwards; the NSPS, EBDKs, rack and Foundry panels match by Device text or category.

### 4.3 Switching to Entra sign-in (T03, T04, D264)

The server side is in since T03 (`server/docs/auth.md`); the iPad side since T04 (D265). The
Droplet stays on `AUTH_MODE=token` until T04's build is on every iPad.

**0. The registration (once, Entra admin centre → App registrations → New registration).** One
registration "Field Survey", single tenant (**ilxlighting.com**: everyone signs in with their
`@ilxlighting.com` work account), serves as both the API and the iPad's public client. Making it
needs the right to create app registrations (on by default for users, else *Application
Developer*); **Grant admin consent** needs *Global*, *Cloud Application* or *Application
Administrator* — without it each person may get "Need admin approval" at first sign-in, so ask
the ilxlighting.com Microsoft 365 admin if you are not one:

- *Authentication* → Add a platform → **Mobile and desktop applications** → custom redirect URI
  `fieldsurvey://auth`. (No secret: the iPad uses authorization code + PKCE.)
- *Expose an API* → Application ID URI: keep the offered default `api://<application id>`
  (ilxlighting.com's tenant policy refuses `api://field-survey`: new URIs must contain a verified
  domain, the tenant ID or the app ID) → Add a scope `access` (admins and
  users, "Use Field Survey"). Then *API permissions* → Add → My APIs → Field Survey → `access`, and
  **Grant admin consent** for ilxlighting.com (plus Microsoft Graph `openid`, `profile`, `email`,
  `offline_access`, which are there by default or added the same way).
- *Manifest* → `"accessTokenAcceptedVersion": 2` (the server checks the v2.0 issuer).
- Note the **Directory (tenant) ID** and the **Application (client) ID**.

Then, in `server/.env.production` (and `scp` as in §1.6):

1. `ENTRA_TENANT_ID=<tenant id>`, `ENTRA_CLIENT_ID=<application id>`,
   `ENTRA_AUDIENCE=<application id>,api://<application id>`,
   `ENTRA_SCOPES=api://<application id>/access` (not the default `api://field-survey/access`; the
   iPad reads the scope from `/auth/config`, so no build changes), `AUTH_MODE=both`; `docker compose up -d api`. Check:
   `curl -s https://survey.wpcom.cloud/auth/config` shows `"mode":"both"` and the `entra` block.
   iPads on the old build keep working with the shared token; on T04's build Sync → Install
   offers **Sign in with Microsoft**.
2. Each person signs in on the T04 build; the first sign-in offers to merge their picker name
   (same user id, history kept). Check: `docker compose exec postgres psql -U survey -c
   "select name, email, entra_oid is not null as signed_in, retired_at from app_user order by name"`
   (or `docker compose exec api python -m app.users list`).
3. When every active (not retired, D269) person shows `signed_in`, `AUTH_MODE=entra` and `docker compose up -d api`; the
   shared token then opens nothing. The Mac rig stays on `token` (`rig.sh signin` steps its local
   server through `both` and `entra` with a fake registration and back). An iPad still on the
   team picker then reads "Sign-in needed to sync" and offers **Sign in with Microsoft**; its edits
   wait and sync after the sign-in. The tests a person runs on the iPad are `docs/test/tp12.md`.

A 503 "Sign-in keys unavailable" means the server cannot reach
`login.microsoftonline.com` and has no cached keys: `docker compose logs api | grep jwks`.

### 4.4 The one-library wipe (T198, D287 (7), D292 (5)): once

D287 gave the app one device library and stopped copying it into projects. The projects made before
it, and the library itself (D292 (5): every type and chip, to be imported again with the first-use
answers of T200), go in one run of `server/deploy/wipe-projects.sh` (`server/app/wipe.py`). It
deletes every project and everything under it (levels, sheets, devices, cables, punch, parts,
photos, ink, rulings, proposals, findings, imports, drafts, exports, the project vocabulary and rule
parameters, project ops and review items), every `library_type` and `suggestion` row with the
library log's ops and review items about them, and every blob no kept op names (rows and R2 objects).
It keeps users, installs, the app-level vocabulary (categories, cable codes, pin shapes, …), the
rule defaults and their ops. It is the one hard delete in the system; the backups are the undo.

**Before** (all of it, then Landry's go):

1. Every iPad runs the T198 update: Sync → Install shows the update "T198: …" (launch twice, §5.5).
2. Every iPad's Sync screen reads **Synced** with nothing waiting. An edit still queued on an iPad
   is lost: its project is gone.
3. Anything wanted from the old projects is exported (workbook, floor PDF) and kept off the server.

**On the Droplet** (as root):

```
bash /opt/field-survey/server/deploy/wipe-projects.sh        # dry run: per table, gone / kept
bash /opt/field-survey/server/deploy/wipe-projects.sh --run  # R2 dump + /root/pre-wipe-<time>.dump,
                                                             # the counts again, type WIPE, delete
docker compose exec -T api python -m app.wipe                # after: every "gone" reads 0
```

Add `--all` to both commands (`wipe-projects.sh --run --all`) to empty every table instead,
users, installs, the app vocabulary and rule defaults too, and delete every blob object (backups stay).
That is what ran on 2026-11-18 (Landry: "all users, projects, libraries"): afterwards people come back
at their Microsoft sign-in, and Vocabulary → **App library** → **Load standard lists** brings back the
categories and cable codes as drafts to accept (a category's old spellings follow it, D308); each project's
own lists and placeholders come from Vocabulary → **This project** → **Load standard lists**.

Add `--project <id>` instead (T222, D324) to remove **one** project and everything under it — its
levels, level aliases and other vocabulary, rule parameters, imports, drafts, devices, cables, punch
items, photos, ops, field heads and review items, and the blobs only its ops or imports name — while
every other project, the device-type library and its chips, users, installs and the app vocabulary
stay. The dry run prints the project's name and what the library keeps (types, draft types, chips)
above the table. The id: `docker compose exec -T postgres psql -U survey -c "select id, name from
project"`. **Every iPad that has listed Projects since the project was made knows it** and keeps
pulling it. **Since T226 (D330) the app forgets it by itself**: the pull's `404 unknown project`
drops the project from that iPad's lists, parks any edit it still held for it (Sync screen, with
"The server no longer has this project") and the cycle reads Synced — no reinstall, once the
iPad runs the T226 update (launch it twice; updates do not depend on sync). An iPad still on an
older JS fails every cycle on the 404 until it has the update, or is reset as below. Check before
the clear that each iPad reads **Synced** with nothing waiting: an edit still queued for the
project is never sent.

To take back **one import** and keep the project (T227, D326: "clear the bom … so i can just
reupload"), use `app.jobs.clear` instead — no backup step needed, nothing is hard-deleted:

```
docker compose exec -T postgres psql -U survey -c "select id, kind, job_state, files->0->>'name' from import_batch order by created_at"
docker compose exec -T api python -m app.jobs.clear <batch_id>         # dry run: its drafts
docker compose exec -T api python -m app.jobs.clear <batch_id> --yes   # delete ops, batch failed
```

Each device and cable draft of the batch gets a `delete` op (every iPad drops it on its next sync);
the batch stays as `failed` with "Cleared for re-import", so the same file can be uploaded again.
It refuses a batch with an accepted draft, or one whose lines a riser has already drawn down.

`--run` stops the API and the worker for the delete and starts them again even if it fails. The delete
is one transaction (the foreign keys are deferred, so a row left pointing at a gone one fails the
commit and nothing changes). To undo: restore `/root/pre-wipe-<time>.dump` (§3.3). Blob objects
deleted from R2 are not in the dump: a restored photo or sheet then has no bytes until an iPad that
still holds them uploads them again, so treat the wipe as final.

**Each iPad afterwards** (all of them, after a wipe of every project or with `--all`: the library
and the users went too, and a clean store is the simple way back; after a one-project clear the
app forgets the project by itself, T226 above):

1. Long-press Field Survey → **Remove App** → **Delete App** (the local database and photos go).
2. Install it again: TestFlight → Field Survey → **Install** (a development iPad: the dev build's
   install link from EAS, §5.2).
3. Open it, connect (server, token or Microsoft sign-in, name), swipe it away and open it again so
   the update applies; Sync → Install shows "T198: …" again. Projects is empty, the Library is
   empty.

**Then the library again** (one iPad): New project → Setup → Sources → **DaVinci**
(`library.json` with `DaVinci_categories.xlsx`, `server/docs/library.md`). Every imported type
is a draft with its cable rows undecided; the first device of each asks Required / Optional (T200,
D298). Rule defaults, the app vocabulary and pin shapes are as they were.

## 5. iOS builds and TestFlight (T06b, D59, D70)

All on the PC in `app/`, in **your own terminal** (EAS asks for the Apple ID password and 2FA code interactively). Needs the Apple Developer Program membership **active** (developer.apple.com → Account → Membership shows a Team ID). Nothing here needs a Mac. **Always run `eas` from `app/`**: from the repo root it writes a stray `eas.json`/`app.json` there and fails with "The `expo` package was not found". Apple team `H2CLZXHCH8`; commands that need it non-interactively take `--apple-team-id H2CLZXHCH8` (e.g. `eas device:list`).

### 5.1 Once per project

1. `eas login` (the Expo account), then `eas init` → writes `extra.eas.projectId` and `owner` into `app.json`; commit that.
2. **App Store Connect API key.** (Done in T06b the easy way: the first `eas submit` offered to generate the key and stored it in EAS.) Manual route: appstoreconnect.apple.com → Users and Access → Integrations → App Store Connect API → Team Keys → **+**, name `EAS`, access **Admin** → download the `.p8` (once only; keep it in the password manager, never in the repo) and note the Key ID and Issuer ID. Then `eas credentials` → iOS → production → App Store Connect: Manage your API Key → set up a new key with those three values.
3. **Devices.** `eas device:create` → "Website" → open the link/QR on each team iPad in Safari → install the profile (Settings → General → VPN & Device Management). Every new iPad needs this **and** a new development build (the build's profile lists the devices).
4. **App record.** App Store Connect → Apps → **+** New App: iOS, name `Field Survey`, language English (U.S.), bundle ID `productions.luminarytechnology.fieldsurvey` (EAS registers the bundle ID on the first build; if it is not in the list yet, do 5.2 first), SKU `field-survey`, Full Access. Copy the Apple ID (numeric) of the app into `eas.json` → `submit.production.ios.ascAppId`.
5. **Team.** Users and Access → **+** for each team member (role Developer is enough), then TestFlight → Internal Testing → **+** group `LTP team` → add them; "Automatically distribute" on.

### 5.2 Development build (whenever a native module changes)

```
eas build --profile development --platform ios
```

Install from the QR/link on the build page in Safari. The **Developer Mode** toggle only appears after a development-signed app is installed *and launched once* (iPadOS blocks it): then Settings → Privacy & Security → bottom of the list → **Developer Mode** on → restart → Turn On. Daily work: `npx expo start --dev-client` on the PC, iPad on the same Wi-Fi, open the project from the dev client (allow Node.js through Windows Firewall on private networks if the iPad cannot connect).

### 5.3 TestFlight build (at least every 60 days, D59)

```
eas build --profile production --platform ios
eas submit --platform ios --latest
```

The build number auto-increments in EAS (`appVersionSource: remote`). Export compliance is pre-answered (`ITSAppUsesNonExemptEncryption: false`, HTTPS only). Processing in App Store Connect takes 5–30 min; the `LTP team` group gets it automatically. TestFlight builds expire after 90 days. `.github/workflows/build-expiry.yml` runs every Monday and fails (GitHub emails the owner) once the newest finished production build is older than 50 days; that email is the reminder (D154 (6)). Run it any time from Actions → *build-expiry* → Run workflow.

### 5.4 Build log

Two row types. A **build** row has the profile, the EAS build id and the build number. An **update** row (T84, §5.5) has `update` in the Profile column, the update group id in the id column and the runtime version (first 8 characters) in the Build no. column; its Notes say which commit and message it carries. Since T85 a **deploy** row (CI run id, migration) is added for deploys worth noting; routine CI deploys and updates are in GitHub Actions and `eas update:list`. Builds and updates after 2026-10-10 that are not listed here are noted in `TASKS.md` under their task.

| Date | Profile | EAS build / update group id | Build no. / runtime | Notes |
|---|---|---|---|---|
| 2026-10-10 | development | `19e26a75-0635-4624-acbe-f062b37e5291` | 1 | internal (ad hoc), SDK 57, commit `0e188fc`; installed on Landry's iPad (UDID `00008122-001070500251801C`), Developer Mode on; `npx expo start --dev-client --lan` bundled 1268 modules, IdentityGate shown |
| 2026-10-10 | production | `833be746-0079-4511-a0d6-ca0281475c0a` | 2 | store; `eas submit --latest` uploaded to ASC app `6821263690`; TestFlight internal group `LTP team` (auto-distribute), Zach invited |
| 2026-10-10 | development | `b146b497-c5c0-493c-9618-d69fc3797b48` | 2 | internal (ad hoc); EAS shows commit `d8c30e9` because the T07 tree was uploaded before it was committed (content = `cb23a55`); development and production profiles keep separate build counters; adds `expo-sqlite` + `expo-crypto` (T07); installed on Landry's iPad over build 1; first launch logged `[store] open: search=fts5 install=01a124c1-95f1-70d4-bf84-e9568f1399b9` (A21 confirmed on device). Note: since RN 0.77 app logs show in React Native DevTools (press `j` in Metro, Console tab, then `r`), not in the terminal |
| 2026-10-13 | development | `eb79ee85-4646-42e1-8d65-e039521624cf` | 10 | T84, commit `0bf4507`: **errored** in *Configure expo-updates*, runtime version mismatch (PC `9099e69e`, EAS `78875d8a`); fixed in `bb75d8f` (§5.5 "Keep the fingerprint the same everywhere") |
| 2026-10-13 | production | `64602bf5-2fc4-4e41-9acf-8e8cd834c308` | 11 | T84, commit `0bf4507`: errored the same way, never submitted |
| 2026-10-13 | development | `eb4162d7-1894-4cd2-8345-b28c2371d505` | 12 | T84, commit `bb75d8f`: first dev build with `expo-updates`, channel `development`, runtime `d28d6fee` = PC fingerprint (`eas fingerprint:compare` ✅) |
| 2026-10-13 | production | `0d2a6ba6-052b-45b7-a7c9-595ccd11d88d` | 13 | T84, commit `bb75d8f`: first TestFlight build with `expo-updates`, channel `production`, runtime `d28d6fee73a968bab537ea58be2093f7b41861bc` = PC fingerprint; `eas submit` (submission `59658f1e`) uploaded to ASC app `6821263690`. No update published yet; the first one is part of the T84 on-device checks |
| 2026-10-13 | deploy | CI run `38339817304` | migration 0005 | T85, first automatic deploy: Droplet `2444a69` → `15f7656` (brings the T81/T82 server code); `deploy.sh` fetch 03:05:21Z → dump `/root/deploys/15f7656….dump` → migrate → up 03:05:34Z → `/health` reported the sha 03:05:59Z; job 44 s |
| 2026-10-13 | update | `2231ecb1-8b41-4e23-bf85-0bbb366e5ead` | `d28d6fee` | T85, the first update ever and the first from CI (robot `Field Survey`): commit `15f7656` "T85: Fix the ci.yml escapes (YAML did not parse)", carries the JS of T81–T85 to TestFlight build 13 |
| 2026-10-14 | data | project `01a13851-9b1d-71d9-8444-45acae2867f2` | server `d145902` | TP-3 synthetic project (T32, D142, D161): composite `scp`'d to `/root/06M.pdf`, `docker compose cp` into the worker, `docker compose exec -T worker python -m app.jobs.synthetic --name "TP-3 synthetic" --sheet /tmp/06M.pdf`; 02:50–03:49Z (thumbnails 55 min, ops 4 min); 31,089 ops, 2,000 devices, 10,000 photos, ≈ 110 MB in R2; both PDF copies deleted. Soft-deleted 2026-10-18 (row below) |
| 2026-10-15 | development | `a5cbf96f-edc8-4902-8c42-4338c76368ef` | 14 | T92 native patch, commit `14a2309` (logged 2026-10-18 from `eas build:list`) |
| 2026-10-15 | production | `feb9b8d0-4dd8-4b96-a857-0a43ea737712` | 15 | commit `422a649`, runtime `24fe50c2`; submitted (`dd1f4ac0`) to TestFlight (logged 2026-10-18 from `eas submit:list`) |
| 2026-10-18 | deploy | CI run `39098414955` | migration 0017 | Droplet `b23bf52` → `234fa4a`: every push since 2026-10-15 had failed CI on `test_riser_job_with_claude_endpoints` (the recording's byte keys never matched Linux's PNG bytes), so deploy and update were skipped; fixed by keying the replay on image size (`234fa4a`) |
| 2026-10-18 | update | `89a75db0-7dca-454d-8c43-e6ed4959c51f` | `24fe50c2` | from CI, commit `234fa4a`; carries T95–T122 to TestFlight build 15 |
| 2026-10-18 | data | all six projects | server `234fa4a` | Cleared for the full-pipeline iPad round (Landry): Scratch, meth cooking lab, Houston Methodist Hospital, Tower M3 Round Testing, cuck chair, TP-3 synthetic soft-deleted by one `delete` op each through the push loop (`Correction`, user Landry), so iPads hide them at their next pull; restore = a `restore` op. Dump first: `/root/survey-before-clear-2026-10-18-0459.dump` |
| 2026-11-01 | data | both live projects | server `f6c6aa0` | Cleared again for a fresh iPad round (Landry): Pipeline Test (`01a15283-40ce-7cd1-96b0-2ed5c2e0a311`) and Scratch (`01a14e08-3673-7821-b08e-c50df471ee28`) soft-deleted by one `delete` op each through `apply_push` (`Correction`, user Landry, reason "Cleared for a fresh iPad round"), run in the api container with `PYTHONPATH=/srv`; the app library is untouched; restore = a `restore` op. Dump first: `/root/survey-before-clear-2026-11-02-0124.dump` |
| 2026-11-08 | development | `ba8bce9c-588b-45d7-9094-1569049ebced` | 16 | T173: T04's native modules (`expo-auth-session`, `expo-web-browser`), commit `9f07f46`, channel `development`, runtime `aa772f1e890787bac312121b8477fe2525f7b745`; run by Claude from the PC (`--non-interactive`, `EXPO_TOKEN` = the wpcom robot "Field Survey", Developer role, remote credentials); ad hoc profile `ZNVHP8RKP8` lists Landry's iPad only |
| 2026-11-08 | production | `0a35d0b6-dd2d-481a-9a6a-9a8a4cc681bf` | 17 | **errored** in *Bundle JavaScript*: EAS drops gitignored files from its archive even when tracked, so `demo-plan.tsx`'s `require()` of the 06M composite failed (`fixtures/*.pdf` ignored since `380c3d5`); fixed in `0168c6d` (a `.gitignore` negation for that file; fingerprint unchanged) |
| 2026-11-08 | production | `24aa77f6-1a2f-4aed-adc2-ff8734bd0d82` | 18 | T173, commit `0168c6d`, channel `production`, runtime `aa772f1e` (= CI's update from `182cf41`); `eas submit --id … --non-interactive` (submission `1b203631`) uploaded to ASC app `6821263690` |
| 2026-12-01 | data | every table | server `5c3d868` | T212 (D315, D316): `wipe-projects.sh --run --all` on Landry's go, before the M6e push: R2 dump and `/root/pre-wipe-2026-12-01T141848Z.dump` first; 51,949 rows (1 project, 216 devices, 97 cables, 261 punch items, 91 photos, 1,134 library types, 4 users, 6,785 ops, 41,667 field heads) and 104 blob objects removed; API and worker stopped 14:18:51Z, back 14:19:11Z; the check after it all zero but one `app_user` (an iPad on the old JS signed in again) |
| 2026-12-01 | data | one project | server `a344af0` | T222 (D324, D325): `wipe-projects.sh --run --project 01a23207-…` on Landry's go, after M6f's deploy: R2 dump `backups/pg/survey-2026-12-01T233427Z.dump` and `/root/pre-wipe-2026-12-01T233429Z.dump` first; the IAH project removed whole — 1,943 rows (7 levels, 50 device and 48 cable drafts, 5 import batches, 123 ops, 1,693 field heads) and 1 blob object; the library (1,132 types) and the 2 users kept; API and worker stopped 23:34:34Z, back 23:34:56Z; after it 0 projects, `/health` ok |
| 2026-12-01 | data | one import | server `f02ad65` | T227 (D326): `app.jobs.clear` on the IAH BOM batch `01a23402-…` (`15090576-MATERIALS.pdf`) at Landry's ask; the first try on `69a001d` refused 2 of 22 delete ops (his own Accept-and-undo on two SR drafts vs the import user) and changed nothing; on `f02ad65` (the clear acts as the uploader) 22 device drafts deleted by op, the batch `failed` "Cleared for re-import"; the project, its 5 levels and 5 level aliases kept |
| 2026-12-02 | data | one project | server `eed9b48` | T228 / T229 (D327, D328): `wipe-projects.sh --run --project 01a233fb-…` (IAH Airport - Terminal B) on Landry's "yes, clear the project once deployed", so both files are read again by the new rules: R2 dump and `/root/pre-wipe-2026-12-02T035028Z.dump` first; 10,883 rows (1 project, 5 levels, 252 device drafts, 296 cable drafts, 3 import batches, 20 placeholders, 66 vocab rows, 749 ops, 9,480 field heads) and 1 blob object removed; the library's 1,132 types kept; API and worker stopped 03:50:42Z, back 03:50:53Z; the check after it: 0 projects, 0 drafts, 0 batches |
| 2026-12-02 | deploy | CI, push `eed9b48..c7fe715` | migration 0024 | T223 (D329): Alembic 0024 `device.unison_host_id`; `/health` reported `c7fe715`; the JS update is group `cd500b4e-66c5-4d52-8985-059c54c8eb9d` on runtime `aa772f1e` (the installed builds': no new build) |
| 2026-12-03 | data | IAH Level 03: eight rooms set from the plan | server `07bb69b` | On Landry's word ("check the room names and make your best guess"), read by eye on three crops of the Level 03 plan with the pins drawn, a dry run first, 8 ordinary ops in his name from the server's install (`Correction`, reason "Floor review: the room the device stands in on the plan"), temp scripts and crops removed: `03-D52`, `03-D53` (were `Elec RM B.P300.17`) and `03-S6` (was a run of plan notes ending `B.P300.18`) → `KCM Lane B.P300.16` — the lane and the corridor beside IDF-B22, whose fixtures share the lane's zone; the plan prints no room tag in that corridor, so `03-S6` is the least sure; `03-D55` → `Stair 8 B.P300.ST8`; `03-D56` (was `B.P300.22`) → `Stair 7 B.P300.ST7`; `03-D58` → `Remote Screening Room B.P300.25`; `03-D75` → `Conf. Room B.P300.41`, and `03-D40`, already in that room with its name read short (`Room B.P300.41`), the same. The room rule itself is T240's. |
| 2026-12-03 | data | IAH Level 03 after placement | server `07bb69b` | On Landry's word ("apply", "Go ahead and do those now"), each a dry run first, ordinary ops in his name from the server's install, temp scripts removed: (1) the 33 open Claude floor-review findings of Level 03 dismissed as the panel's Dismiss writes them, after they were gone through with him (132 ops); (2) the 107 open Unison drafts accepted — 101 Level 03 stations and sensors to `03-02`, `03-08` and `03-23`, the three host rows, and Level 01 Area 53's three sensors that land on `03-02` (642 ops); (3) 48 runs that agree with the riser confirmed (`Riser cross-check`), the Level 02 / 03 network runs among them; 20 DMX chain runs ordered by position stay unconfirmed; (4) the Level 03 display sheet's tags re-read with the project's unit names (130 → 166, additions only: `C1`–`C11` and two-character bubble labels), the seven unnamed UFMP8 named `C3`–`C9` from the name printed 6–9 pt from each pin (no re-tie), the last unit of Area 45's P-DOC-C-SR draft placed at the plan's P-DOC-C-LR tag in Stair 3 as an LR (`03-D82`, room typed from the review's reading) and the draft's not-on-sheet flag cleared (10 ops; the text pass of the 21 MB composite took about 35 minutes in the api container, twice); (5) the riser's DMX run from C2 (`03-06`) moved from C4 (`03-10`) to C3 (`03-09`), as the plan draws it (1 op). Left on his word: the relay panels `03-19` / `03-22` and the EBDK panic runs of Areas 43 and 63 |
| 2026-12-03 | deploy | CI, push `d8c0ebb..07bb69b` | migration 0025 | T236 fix (D339), JS only, on Landry's "Do it and then ship it": the floor check no longer offers to move a several-unit symbol's runs between units that each hold their own (Level 02's "Fix 5"). `/health` reported `07bb69b` at 05:43 UTC; the JS update is group `ce5fb55d-2027-451b-959e-96a71c9e7005` on runtime `aa772f1e` (no new build). No data was changed |
| 2026-12-02 | data | IAH's Foundry panels named; Level 02 Area 55 re-chained | server `f2206b2` | T239 (D338), on Landry's "do your recommendations and push", each a dry run first, ordinary ops in his name (`Correction`): (1) the 42 placed Foundry panels given their panel tag from the riser's tag and the name the Level 01 / 02 plans print 6–15 pt from each pin, and four tied to another symbol than their name's re-tied — `02-22` ↔ `02-32` (B4 / B3), `02-28` to the B9-B13 symbol, `02-34` to B5-B6,B8 (46 ops); (2) the eight ends of the B3 and B4 panels' own runs moved with them (8 ops); (3) Area 55's DMX, chained by position before the units had names, deleted (six runs) and made again in the order of the names — B3 → B5 → B6 → B8 → B7 and B4 → B9 → B10 → B11 → B12 → B13 — the riser's runs in landed on the first name, the new runs unconfirmed (27 ops). Afterwards every Level 02 Foundry panel holds its feed, its load and one or two DMX ends |
| 2026-12-02 | data | The survey of Levels 04 and 05 undone | server `f2206b2` | Landry surveyed the two levels by mistake (21:08–21:44 UTC) and asked: "undo it all, do not keep photos". 226 ordinary ops in his name (`Correction`, reason "Undo survey of 2026-12-02 (surveyed by mistake): back to unsurveyed", one group): Level 05's 18 device statuses, 46 cable-end statuses with their surveyed stamps and 7 notes, Level 04's one cable-end status, each set back to empty with its value kept as `was`; the 13 photos of Level 05 soft-deleted. Three more ops flagged Level 04's three drafts with units the plan does not print as not on this sheet. Both levels stay locked (20:46, 21:02). Dry run first; afterwards no device or end of either level has a status, a note or a stamp. Then, at his "did you move the level 5 pins back into place?": the eight Level 05 pins moved that evening (1,200–1,400 pt, two EBDKs swapped) set back, with their Drawing Position, to where they were placed (16 ops, same reason); and, on his "lets do it all", the two EBDKs of Area 56 — each standing beside the relay panel the other ran its panic to — tied to the riser symbol drawn at their own panel, panic run and feed with them (6 ops; D335) |
| 2026-12-02 | data | Levels 04 and 05 checked; their Unison drafts and riser runs | server `f2206b2` | Placed with T235 on the iPad: the position check found nothing to change on either (Level 04: 39 of 43 units placed — 2 `PI1002` and 2 `P-DOC-C-SR` the riser counts and the plan does not print; Level 05: all 18). On Landry's "apply them", as on the floors before: 39 open R2e proposals accepted (Level 04: 25 runs and four host rows; Level 05: 10 runs to Level 04's hosts; 234 ops) and 44 cables that agree with the riser confirmed (14 for Level 05, 30 for Level 04). Dry runs first; second runs found nothing left |
| 2026-12-02 | data | Cables of Levels 01 and 02 confirmed against the riser | server `4aef1d3` | At Landry's ask: each of the 215 unconfirmed cables checked against its riser cable draft (the draft's code, and each end on the device placed from the draft device it names, or its placeholder); the 122 that agree and the two DEBC-6 runs Landry described confirmed with the cable view's own op (`Riser cross-check`, "Endpoint confirmed against the riser", his user, the server's install). None differed. Left unconfirmed: 75 with an end on Levels 03–05 (not placed yet) and the 16 DMX chain runs made by position |
| 2026-12-02 | data | Unison drafts of Levels 01 and 02 accepted | server `4aef1d3` | At Landry's ask ("mark all of the unison drafts that are on lvls one and two"): the 231 open R2e proposals of the two levels accepted as the app's Accept writes them (`acceptPlan`: the cable and its ends from the payload, the proposal `accepted`; one group per proposal, `Field survey`, reason `Accept R2e: cable`, his user, the server's install; 1,386 ops) — 223 station and sensor runs to their own area's host and the eight hosts' `Stations & Sensors` rows. Dry run first; a second run found none left |
| 2026-12-02 | data | Level 02's EBDKs and DEBC-6 feeds | server `4aef1d3` | Landry: "H2NA-RP2 panic comes from where it says on the riser" and "add 277v feeds to all DEBC". The riser draws Area 44's third EBDK at `H2NA-RP2` with the panic run to it; the EBDK standing beside that panel is `02-16`, so the run stays there and the three EBDKs were tied to their riser symbols by where they stand (`02-16` and `02-11` exchanged drafts and feeds); the DEBC-6 tied to theirs (six on top, five below); a `277V` feed for the nine DEBC-6 without one. 39 ordinary ops in his name, dry run first, nothing left on a second run |
| 2026-12-02 | data | Level 02's DEBC-6 | server `4aef1d3` | As Landry described them (the riser draws the eleven as two symbols with no cell): each `DEBC-6` one DMX run in from the equipment rack (its Response gateways) and one out to `F59 Fixtures` (20 new `X` cables, confirmed, 60 ops), and a panic run from the EBDK beside it — the top six from `02-12`, the bottom five from `02-11` (9 new `P` cables; the one on `02-01` moved from EBDK `02-16` to `02-12`, and the panic run to `H2NA-RP2` from `02-11` to the third EBDK `02-16`, Claude's reading of what is left; 29 ops). Ordinary ops in his name, dry run first, nothing left on a second run |
| 2026-12-02 | data | Level 02 put right by position | server `4aef1d3` | At Landry's "level 2 devices placed. Some are not. Can you check on those and work on fixing all those connections": Level 02 was placed before T235 reached the iPad, so the three Level 01 repairs ran as one script for a level (dry run, then `--apply`; 224 ordinary ops in his name from the server's install, group `01a23825-26e2-…`; a second dry run changed nothing). (0) Ten `PI1002` the app showed no dashed pin for (printed within 24 pt of another) placed at the plan's ten tags with no device. (A) 52 units took the draft of their area by the sheet's labels and the riser's counts (`PI1002` 13, `P-DOC-C-SR` 12, `P-DOC-C-LR` 8, `UFMP8` 4, `SNB16F` 3, `P-NSPS-D` 2). (B) 100 cable ends moved to the device placed from the draft they name — the first Foundry panel, rack, NSPS, SNB16F and EBDK placed had taken the others' — panic runs included this time (the EBDK's end is side A), and a several-unit symbol's runs put back on a unit of its own; texts regenerated where the wrong model had been written. (C) Area 55's two UFMP8 symbols (×3, ×5): a feed and a load circuit per unit (12 `277V`), the DMX chained by position (6 `X`, unconfirmed). Left for Landry: the 11 `DEBC-6` (two symbols with no cell: 9 units hold no cable), the unreviewed `P-TS18` network draft |
| 2026-12-02 | data | one sensor placed | server `4aef1d3` | At Landry's "place it there and change it to LR": the last unit of Level 01's Area 64 `P-DOC-C-SR` draft placed as `01-D83`, a `P-DOC-C-LR`, on the plan's `P-DOC-C-LR` tag in Stair 1 (`B.P150.ST1`, `Grid P4-P5 / PD'-PC'`, inside a revision cloud) — one `create` op as Place devices writes it (`Master edit`, his user, the server's install). Every placed sensor stood on a tag of its own model: the plan prints 18 LR and 47 SR on the floor, the riser counts 17 and 48. Level 01 has no draft unit left to place |
| 2026-12-02 | data | Level 01's stations, sensors and multi-unit Foundry groups | server `4aef1d3` | T234, part two, on Landry's "fix them so that they all have a connection that matches the area at least. It does not need to be perfect since we dont know exactly": a second script, dry run then `--apply`, 145 ordinary ops (`Correction`, his user, the server's install, group `01a237f3-85b3-…`). (A) 51 stations and sensors took the draft of the plan area their pin stands in (`PI1002` 14 of 22, `P-DOC-C-SR` 27 of 47, `P-LS` 8 of 13, `P-DOC-C-LR` 2 of 17), the cheapest assignment by distance to the area where an area holds more pins than the riser has units (nine units, all within 32 pt of the area they took) — so the iPad's next rules run proposes each one's Unison run to its own area's host. (B) The units one riser symbol counts several of — Area 55's 8 UFMP8 and 3 UFMP4, Area 65's 2 UFMP4 — each got a feed and a load circuit of its own (20 `277V` cables, `origin` manual) and the DMX was chained through them in the shortest order between where the riser brings it in and takes it out: `01-26` DIN28 → 18 → 17 → 24 → 07 → 06 → 05 → 04 → 09 → 08 → 14 → 19 → `01-15`, and `01-11` → 10 → 12 (10 new `X` cables, `endpoint_confirmed` false: the order is a guess, to be confirmed on site; four ends of the symbol's own runs moved to the chain's first and last unit). Afterwards each of the 21 Foundry panels holds two `277V` rows and one or two DMX ends, every end numbered; a second dry run changed nothing |
| 2026-12-02 | deploy | CI, push `2174aa0..4aef1d3` | migration 0024 | T234 (D332), JS only (with T233's task text and T230's deploy note): `/health` reported `4aef1d3` nine minutes after the push; the JS update is group `3acf454f-cea1-444c-9733-cbc54b8f2347` on runtime `aa772f1e` (no new build) |
| 2026-12-02 | data | Level 01's Foundry panels and cable ends | server `2174aa0` | T234 (D332), on Landry's "push and do the repair" and "use the grid positions to determine which is which": a script run once in the api container (dry run first, then `--apply`; ordinary `set` ops, `Correction`, his user, the server's install, one group `01a237e2-6f80-…`, 55 ops, nothing written by hand). (1) Each UFMP4 / UFMP8 is the unit of the plan area its pin stands in (the composite's match lines; pins per area equalled the riser's units per area for both models, the script's precondition): seven took their own area's draft as `baseline_ref_id` (`01-09`, `01-11`, `01-15`, `01-22`, `01-24`, `01-08`, `01-16`). (2) 41 cable ends the app had linked to a look-alike (`01-04` UFMP8, `01-26` DIN28) moved to the device placed from the draft they name; From / To texts and `vertical` written from the wrong panel's name regenerated on three DMX runs (`UFMP8` → `UFMP4`). Panic runs and hand-moved ends were excluded (none met). Afterwards every single-unit Foundry panel holds its feed, its load circuit and its DMX, every DIN28 its 120V, two network runs and one DMX; a second dry run moved nothing |
| 2026-12-02 | data | two vocabulary drafts | server `2174aa0` | At Landry's ask ("add any needed tag patterns into the project"): `vocab(tag_pattern)` drafts `H[0-9A-Z]{3,4}-RP\d?` and `P-TS-\d+` on IAH Airport - Terminal B, as two ordinary `create` ops (`Master edit`, reason `Vocabulary`, his user, the server's install) through `Push` from a script run once in the api container; no row written by hand. The project's list being its own now, the Tower's built-in tag patterns no longer apply there (they added no tag on its Level 01 or Level 02 sheet). T233 |
| 2026-12-02 | deploy | CI, push `b6cf53c..2174aa0` | migration 0024 | T230 (D331), server only: `/health` reported `2174aa0` nine minutes after the push (16:05 UTC). Before it, on Landry's word, the Level 01 upload of 15:30 UTC that was running on the old code (batch `01a23761`, 26 minutes in, holding the project's lock) was stopped by hand: `docker compose stop worker`, the batch set `failed` with its reason in `stats.error`, `docker compose start worker` |
| 2026-12-02 | deploy | CI, push `c7fe715..b6cf53c` | migration 0024 | T226 (D330), JS only: `/health` reported `b6cf53c`; the JS update is group `775e6186-f78d-4e6e-9889-45494f0f1bf5` on runtime `aa772f1e` (no new build) |
| 2026-12-01 | deploy | CI, push `5c3d868..c60b150` | migration 0023 | T212: the M6e server (Alembic 0022 `cable.fed_from`, 0023 `level.unison_host_id`) on the emptied database; `/health` reported `c60b150` within minutes of the push |
| 2026-12-01 | update | `aea60ebf-d963-457c-9a42-10ac24549b7c` | `aa772f1e` | from CI, commit `c60b150`: carries T198's last flow commits and T201–T212 (M6e) to TestFlight build 18 and dev build 16 (same fingerprint: no new build) |

### 5.5 JS updates (T84, D153, D157)

A TestFlight build runs its embedded JS until an **update** is published to its channel. At launch the app starts at once on the JS it has, checks for an update in the background (`checkAutomatically: ON_LOAD`, `fallbackToCacheTimeout: 0`) and applies a downloaded update on the **next cold launch**. So a TestFlight iPad gets new JS by launching the app twice (swipe it away from the app switcher in between). An offline iPad starts exactly as before and catches up the next time it launches online. The Sync screen's Install section shows the runtime version, the running update (or "embedded") and a **Check for update** button.

**Build or update?** The runtime version is a fingerprint of everything native: `app.json`, config plugins, native modules, the `react-native-pdf` patch (D92), the lockfile entries of native packages. An update only reaches binaries with the same runtime version.

| The change touches | Ship it with |
|---|---|
| Only TypeScript under `app/src`, `packages/core`, `packages/rules` | an update |
| A native module, `app.json`, `eas.json` build settings, a config plugin, a package patch, an Expo SDK bump | a new build (§5.2 and §5.3), then updates again |

Check before publishing: `cd app && npx expo-updates fingerprint:generate --platform ios` prints the hash the update will carry. If it is not the runtime version of the current TestFlight build (`eas build:list --platform ios --profile production --limit 1`), the change needs a build; an update published anyway reaches nobody.

**Keep the fingerprint the same everywhere.** EAS fails a build when the runtime version it computes on its Mac differs from the one `eas build` computed on the PC ("Runtime version mismatch" in the *Configure expo-updates* phase). T84 hit this and fixed three causes; keep them fixed: `virtualStoreDirMaxLength: 60` in `pnpm-workspace.yaml` (pnpm's Windows default; macOS and Linux default to 120, which changes every native module's path); `/ios` and `/android` in `app/.gitignore` (the builder has no `.git` and reads only that file, so a prebuilt `ios/` would otherwise count as a bare project); and LF line endings for the raw-hashed `app/.gitignore`, `app/eas.json`, `app/app.json`, `app/package.json` (`.gitattributes`). `app.json` lists `platforms: ["ios"]` because the local CLI otherwise adds `web` and EAS does not. To check without a build: `eas fingerprint:compare --build-id <id> --environment production` against a finished build.

**Publish** (manual fallback; CI does this after the server deploy, §2.1). From `app/`, in Git Bash, with the tree committed:

```
M="T<nn>: <title>"
EXPO_PUBLIC_UPDATE_MESSAGE="$M" eas update --channel production --environment production --platform ios --clear-cache --message "$M"
```

- `EXPO_PUBLIC_UPDATE_MESSAGE` is how the Sync screen knows the message: the EAS manifest does not carry it (D157), so Metro bakes it into the bundle.
- `--clear-cache` is required. Without it Metro reuses a cached bundle that still holds the previous message.
- `--environment production` is required when non-interactive. The project has no EAS environment variables; the flag just has to be there.

**Server first.** An update that needs a new endpoint or migration goes out only after the server deploy (§2). The JS must never call a server that does not have its routes yet.

**See what is out:** `eas update:list --branch production --non-interactive` (newest first, with group ids, messages and runtime versions). `eas channel:view production` shows which branch the channel serves.

**Roll back:** `eas update:republish --group <previous group id> --message "Rollback to <id>: <reason>"` publishes the older JS again as a new update; iPads take it on their next two launches. The Sync screen then shows a new update id with the older update's message, because the message is part of the republished bundle. **Never roll back past an update whose task added a `packages/core` migration.** Migrations are forward-only, and older JS on a newer local schema is not supported. In that case fix forward with a new update. `eas update:roll-back-to-embedded` is the same rule with the build's own JS as the target; use it only when no migration has shipped since that build.

**Development builds** have `updates` off. They load JS from Metro (`npx expo start --dev-client`) and show "JS from the development server (Metro)" on the Sync screen. Nothing is ever published to the `development` or `preview` channels.

Log every published update as an update row in §5.4.

## 6. The Mac test rig (T149, D248)

One Mac runs the **iOS Simulator** (since 2026-11-06 a Mac mini M4 rented from Rent-a-Mac, §6.1; before that Zach's Mac on the office Wi-Fi); Claude drives it with **Maestro** flows (`app/maestro/`) against a **local copy of the server** in Docker. It takes the functional half of the on-device checks (taps, screens, labels, sync between two simulators, offline against a stopped server). What stays on a real iPad: Pencil, camera, true airplane mode, TestFlight and dev builds and their updates, performance on the hardware, and every check of whether the *information* is right (CLAUDE.md §7 5a).

Nothing on the Mac ships. The iPads only ever get EAS builds (§5), and `eas.json` is **not** edited for the rig: it is hashed into the runtime fingerprint, and a `simulator` profile moves the runtime from `24fe50c2` to `bd041b87` (measured 2026-11-03), after which the next CI update would reach no installed build. The profile waits for the next build cycle (T150, D249). Until then the rig builds its own Simulator app locally.

### 6.1 Once: the Mac

Any Apple-silicon Mac with 16 GB or more; a base Mac mini is enough.

**The rig today (2026-11-06):** a dedicated Mac mini **M4, 16 GB, 256 GB**, macOS 26.7.2, rented monthly from **Rent-a-Mac** (rentamac.io), user `rentamac` (admin). On the PC, `~/.ssh/config` has:

```
Host mac
  HostName gate1.rentamac.io
  Port 27848
  User rentamac
  IdentityFile ~/.ssh/field_survey_mac
  IdentitiesOnly yes
  HostKeyAlgorithms ssh-ed25519        # SHA256:BgMqpYWRC9PVXdrt3MfbbjQ3sTujO7sUeWlrfn10yxg, from Rent-a-Mac
  ServerAliveInterval 30
  ServerAliveCountMax 4
```

Login is by key only (`field_survey_mac.pub` is in the Mac's `~/.ssh/authorized_keys`); the account password is in the Rent-a-Mac portal and is needed only for `sudo`. **Never shut down or restart the rented Mac** (no `shutdown`, `reboot`, or a macOS update that restarts): it is a physical machine, and Rent-a-Mac's staff take up to one business day to power it back on. Colima is a `brew services` agent, so Docker comes back by itself after any restart they do. The previous rig (Zach's Mac, behind a WireGuard tunnel since it left the office) is `Host mac-zach`.

Setting up a Mac from scratch (how the rented one was done):

1. **Xcode** (only for the Simulator and the local build). Rent-a-Mac preinstalls it; otherwise the App Store, opened once. Then the simulator runtime: `xcodebuild -downloadPlatform iOS` (about 8.5 GB). If `xcode-select -p` shows `/Library/Developer/CommandLineTools`, which Homebrew's installer leaves behind, point it back: `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`.
2. **Homebrew** (its installer needs `sudo`; over SSH run it with `NONINTERACTIVE=1` and a `SUDO_ASKPASS` helper you delete afterwards), then `brew install node@24 openjdk@17 cocoapods colima docker docker-compose` and Maestro from its tap (`brew tap mobile-dev-inc/tap && brew install mobile-dev-inc/tap/maestro`; `rig.sh setup` would otherwise use the `curl | bash` installer). Then `npm install -g pnpm`.
3. **Docker in Colima**, headless (Docker Desktop needs a click-through at the screen on first launch): `colima start --vm-type vz --mount-type virtiofs --cpu 4 --memory 4 --disk 40`, `brew services start colima`, `docker context use colima`, and point Compose at brew's plugin: `~/.docker/config.json` = `{"cliPluginsExtraDirs": ["/opt/homebrew/lib/docker/cli-plugins"]}`. `rig.sh server` then works unchanged.
4. **The repo.** The rented Mac has no GitHub credentials: it was cloned from a `git bundle` of `main` made on the PC, with `fixtures/` (private) sent as a tar over `ssh`; day-to-day changes arrive the same way (tar of the changed files). `origin` points at GitHub for when a read-only deploy key is added.
5. **SSH from the PC**, so Claude Code on Windows runs `ssh mac 'cd field-survey && bash scripts/mac/rig.sh …'` and pulls screenshots back with `scp` (on a Mac of your own: System Settings → General → Sharing → Remote Login). `ssh mac "…"` starts a non-login shell that reads only `~/.zshenv`, so brew, Node, Maestro and Java must be on the path there:

   ```
   # field-survey rig (T149; docs/ops.md §6.1): ssh mac "..." needs these without a login shell
   [ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv zsh)"
   export PATH="/opt/homebrew/opt/node@24/bin:$HOME/.maestro/bin:$PATH"
   export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8          # CocoaPods fails without a UTF-8 locale
   # Java 17 for Maestro (Homebrew openjdk@17 is keg-only)
   export JAVA_HOME="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
   export PATH="$JAVA_HOME/bin:$PATH"
   # Docker: Colima (headless; rented Mac, 2026-11-06), its docker context is active
   ```

   Run long commands under `caffeinate -i` (`ssh mac 'cd field-survey && caffeinate -i bash scripts/mac/rig.sh flows'`) so the Mac does not sleep mid-run, and start very long ones (the first `build`) with `nohup … > ~/rig-build.log 2>&1 &` so a dropped connection does not kill them.
6. In the repo: `bash scripts/mac/rig.sh setup`. It checks the Xcode command-line tools, installs Maestro and CocoaPods if they are missing, runs `pnpm install`, and creates and boots the simulator **Field Survey iPad** (the newest iPad Pro device type on the newest iOS runtime). It ends with `rig: ready`. Then `server`, `build`, `metro` and `flows` as in §6.2. On the rented Mac the first `build` took about 15 minutes with Xcode 26.6 and the iOS 26.5 runtime; over SSH it ends with an `osascript … System Events` error after installing the app, which is harmless (Expo tries to bring the Simulator window forward). The very first flow after a fresh Metro can fail in `_launch` because the cold bundle is slow and the dev client's onboarding *Continue* appears late: run it again. Smoke ran green twice in a row on 2026-11-06.

### 6.2 Each session

```
bash scripts/mac/rig.sh server      # Docker: postgres, s3, api on 127.0.0.1:8010 and the worker (upload jobs); token e2e, team Ann/Bob; migrated; bucket made
bash scripts/mac/rig.sh build       # expo run:ios → a local dev client on the simulator (first run 10–20 min: prebuild, pod install)
bash scripts/mac/rig.sh metro       # own terminal: Metro on 8081 for that dev client (EXPO_PUBLIC_RIG=1: no error toasts; `metro --clear` after changing it)
bash scripts/mac/rig.sh open        # loads the app from Metro (the fieldsurvey://expo-development-client deep link)
bash scripts/mac/rig.sh flows       # maestro test app/maestro → smoke.yaml
```

- `build` again only when native code changes (a new module, a patch, an SDK bump): JS changes arrive through Metro, as on the dev iPad. `build --release` embeds the JS (no Metro; flows then run with `RIG_METRO_URL=''`).
- `flows <file.yaml>` runs one flow; `flows --device B` runs on the second simulator. Each run creates its own project on the local server (`Maestro <month-day hour:minute>`), never on the Droplet.
- **Offline:** `rig.sh server stop` makes the app offline from its point of view (edits queue, the status bar shows the pending count); `rig.sh server start` brings it back. `server reset` wipes the local data, resets both simulators' keychains (the stored user id belongs to the old server, and the new one refuses every edit as "unknown user", T154, T160) and clears the app's data on both (T181: a kept store lists the old server's projects, every pull of them is a 404 and the whole cycle fails, so a peer flow that resumes B's store never pushes). The next `rig.sh server` waits for S3 before making the bucket and starts the worker only after the migration (on a fresh database the worker died on the first missing table, T154).
- **Two iPads:** `rig.sh second` boots **Field Survey iPad B** with the same build; `open B`, then `flows --device B` or hand-driven steps on both. `rig.sh two` is the scripted check: `setup.yaml` on A as Ann, `peer.yaml` on B as Bob (opens A's project, sees A's edit, makes one), `peer-back.yaml` on A (sees B's), all on one `PROJECT`.
- **Standing projects (T154):** `rig.sh seed` imports the master workbook through the app into **Maestro master** (the checklist's "Tower round project": 210 devices, 215 punch items, 85 parts) and walks its import review items once. `rig.sh pipeline` makes **Maestro pipeline** (B2–06M, BOM and riser extracted, the 06M sheet; the checklist's "pipeline test"). `rig.sh scale [--photos 1000 …]` runs the TP-3 generator (T32) for **Maestro scale** (about 45 s on the rig: 2,000 devices, 10,000 photos). Make it only in the session that needs it (export at scale, wave 5), last: an iPad pulls every server project at sign-in, so after it every fresh launch pulls 16,000 records and pushes the rules' 1,600 proposals and findings for it, and a flow's first sync takes minutes instead of seconds; `server reset` (then `seed` and `pipeline` again) takes it away. Each is made once per server lifetime: a second run says "skipped", and a project a stopped run left half-made is refused with the fix (`server reset`, or another name through `RIG_SEED_PROJECT`, `RIG_PIPELINE_PROJECT`, `RIG_SCALE_PROJECT`). Later flows open them with `RIG_PROJECT=…` instead of making data by hand.
- **Photos, logs, conflicts (T154):** `rig.sh media [A|B]` puts two PNGs in the simulator's photo library (there is no camera). `rig.sh log [A|B] [regex]` copies the app's log files (`Documents/logs`) out of the sandbox and prints `app.log`'s path, or the lines matching the regex (`rig.sh log A '\[rules\] run'`). `rig.sh conflict <edit-flow> [check-flow]` stops the api, runs the edit flow on A as Ann and on B as Bob (the flow reads `${SIDE}`, A or B), starts the api, syncs A then B, then runs the check flow on both. It needs `RIG_PROJECT` naming a project already on both simulators: `RIG_PROJECT="Maestro c1" rig.sh two`, then `RIG_PROJECT="Maestro c1" rig.sh conflict conflict-status.yaml conflict-check.yaml`. `rig.sh place-two` (T155) is the same orchestration with its own setup: `place-two-setup.yaml` on A (a new project with the 06M sheet and a Station draft ×2 moved to the pool), `place-two-peer.yaml` on B (opens the 06M plan so the sheet is cached), then `conflict place-two-edit.yaml place-two-check.yaml` (one unit placed on each iPad offline; both see `06M-S1`, `06M-S2`, an empty pool, no sync conflict); about 15 min.
- **Flows:** `smoke.yaml` (connect, project, level, sync) and `setup.yaml` (3 Sources → 4 Review drafts → 5 Place devices → the card → sync); the list is in `app/maestro/README.md`. The wave-1 flows (T155) each work on their own data, because they accept drafts and add records a second run would trip over: `ends.yaml` and `lists.yaml` import a fresh copy of the master (`_seed-copy.yaml`, 2.5 min; `flows` stages the workbook), `additions.yaml` makes a project with the 06M sheet. Run one flow at a time: two uploads at once queue on the one worker and a flow's wait runs out. `RIG_USER=Bob` runs as Bob; `RIG_PROJECT` names the project (default `Maestro <date time>`).
- **Files for pickers:** `rig.sh files [A|B] <file>…` puts exactly those files in the simulator's Files app ("On My iPad"); `flows` does it for a flow that includes `_sources.yaml` (the DaVinci pair and the 06M composite from `fixtures/`). Upload jobs need the worker, which `rig.sh server` starts; the Mac's `server/.env` has no Anthropic key, so the riser's far ends stay empty there and nothing calls Claude.
- **Wave 3 (T156):** `rig.sh offline` (O1: a seed copy, every kind of edit with the api stopped, then the server's op table must hold an applied op of each kind made in that window), `rig.sh conflicts` (O2: a status, a ruling against a hand note and an app-library type edited on both simulators offline, resolved with Choose B on A; about 17 min), `rig.sh same-user` (O3: both simulators as Ann; one status and one ink layer; A's log must read `ink_merged`), `rig.sh resume` (O4: a kill and a Re-sign in before the sync keep the edits and the photo). `cmd_conflict` takes `RIG_PEER` for B's user (default Bob). **Error toasts:** Metro from `rig.sh metro` sets `EXPO_PUBLIC_RIG=1` and the app then calls `LogBox.ignoreAllLogs()` in a dev build, because T161's toast sat over bottom-edge buttons (Import, Save) and took the taps (T161 itself is fixed, D253; the setting stays for any other error); the errors stay in `rig.sh log`. A Metro started any other way shows the toasts again (`_logbox.yaml` still closes one).
- **Pickup, restart, scale (T159):** `rig.sh pickup` (O5: B's edits reach A's open card and open library form with no Sync now, and a three-op library pull while A scrolls is followed by one rules run per project, read from A's log by `scripts/mac/applog.py`; about 10 min). With Maestro scale on the server (`rig.sh scale`, 40 s): `rig.sh scale-check` (W5: a fresh store on A downloads it, the quiet timing line, its 06M plan and the 500-pin demo; the log's numbers against `scripts/mac/scale-ceilings.txt`, `docs/perf/rig.md`; about 4 min), then `rig.sh restart` (O6: ~1,500 punch items generated offline, the api restarted mid-push with `docker compose restart api`; nothing refused, every op applied, numbering continues; about 4–6 min; needs A to hold Maestro scale, so after `scale-check`). Then `server reset`, `server`, `seed`, `pipeline`. A flow with no launch step carries on from the screen the previous flow left (how A keeps a card open while B edits); `RIG_ENV="K=v …"` passes extra flow variables, and every flow gets `SEED` and `SCALE`.
- **Long export (T165):** with Maestro scale on the server, `rig.sh long-export` (about 10 min): A (Ann) and B (Bob) download it first (`long-export-prep.yaml`, at once); the worker container is held to `RIG_EXPORT_CPUS` (0.1) of a CPU with `docker update --cpus`, so A's workbook runs for about 9 minutes instead of 16 s (stage line, leave and come back); then rig.sh `docker pause`s the worker (between two of its transactions: a pause inside a progress write held the export row's lock and B's Cancel waited on it until unpause, T181) so `Cancelling (Bob)…` stays on both iPads while B looks and cancels, and unpauses it for `Cancelled by Bob`; one workbook to Ready at full speed; the server's two newest workbooks are checked. A trap unpauses the worker and gives it all the VM's CPUs back (`docker update --cpus 0` does not lift a limit) whatever happens; a left-over running export is cancelled first. Run it while Maestro scale is on the server, before the `server reset` that takes it away.
- **A lost user (T160):** `rig.sh stranger` (A as a fresh name; rig.sh deletes that name's `app_user` row with the api stopped while the name queues an edit; the Sync screen then names the lost user and its Re-sign in carries the edit over to the name's new id, D252). It needs only the server and simulator A. A `server reset` resets the simulators' keychains, so the T154 incident does not happen on its own any more; this is how to stage it.
- **Setup leftovers (T166):** `rig.sh assigned` (about 20 min, A and B): rig.sh copies the master by curl (`POST /projects`, `POST /imports` — no Files picker) with the 06M and 03 display sheets; Ann assigns 06M × Bob, provokes and clears the network-kit Lint flag, and changes R3a's Run item owner; Bob's cleared store fetches 06M's sheet only and his draft follows the owner; the 14 MB `Level 02 Concourse` sheet is posted with the worker held to `RIG_SHEET_CPUS` (0.3) CPU while Bob syncs and opens a plan, and the job must still be running after. `rig.sh riser` (about 12 min, alone: it stops the api): a fresh pipeline project, riser crops downloaded once, cached, offline, and a riser cable accepted offline that finds its riser by file name; B sees the draft states. B's peer flows start from a cleared store (`_launch`): a store kept from before a `server reset` fails every pull with `GET /ops → 404` for its old projects.
- **Setup end to end (T49):** `rig.sh e2e` (about 5 min, A only, the server stays up) walks a new project from nothing to 06M locked on the fixtures — BOM, riser, the 06M composite on 06M and 07, review, place from the dashed proposals, a pooled station on 07, lock — and prints each stage's time from Maestro's `commands.json` (`scripts/mac/stages.py`), saved as `$TMPDIR/field-survey-rig/e2e-<time>.md`. `rig.sh e2e --unjoined` (T172) clears 06M's Share numbering and Split of in New project (they default to 06, D263), so the riser's "06 or 06M?" is offered by the codes alone; rig.sh then checks the server holds 06M joined to 06, or not, as asked. The proposal taps are whole-percentage spots on the "Field Survey iPad" simulator at fit; a new simulator model needs them read again from `rig.sh shot` (`docs/test/setup-e2e.md`).
- **Screenshots:** `rig.sh shot [A|B] [file]` prints the file; Maestro keeps its own per failed step under `~/.maestro/tests/`.
- **Logs:** Metro's terminal (press `j` for React Native DevTools, as on the iPad); the server's with `docker compose -f server/docker-compose.yml -f server/docker-compose.e2e.yml logs -f api`.
- `rig.sh status` says what is booted, built and answering.

### 6.3 Writing flows

A flow is YAML (`app/maestro/README.md`): `tapOn: {id: nav.sync}` taps a control by its `testID`, `tapOn: Cancel` by visible text (a regex), `inputText`, `assertVisible`, `extendedWaitUntil`, `runFlow` for sub-flows, `${VAR}` for the values `rig.sh` passes. Rules:

- Controls a flow taps carry `testID="<screen>.<element>"`; the shared `Btn` and `Field` in `app/src/setup/widgets.tsx` pass it through. Add IDs in the task that writes the flow, never a text match on wording that a vocab ruling could change.
- A task whose checks the rig can prove adds a flow (or extends one) and lists it in `TASKS.md`; the on-device checklist keeps only what the iPad or Landry must prove.
- Flows are unverified until they have run on the Mac: T151 is the first run, and its checks sit in `docs/ON_DEVICE_CHECKLIST.md` under T149. `smoke.yaml` first ran green on 2026-11-03 (T151).
- Text matches are a regex over the **whole** text of an element: `Synced .*` misses "● Online · Synced 8:45 PM"; write `.*Synced .*`.
- `launchApp: clearState: true` wipes the app's sandbox but **not the keychain**, where `expo-secure-store` keeps the server, token and name. A run can start on any identity-gate state, and `_launch` / `_connect` handle all three. For a truly fresh run: `xcrun simctl keychain <udid> reset` first.
- The dev client's floating **Tools button** sits over the top-right of every screen ("+ New project") and takes taps meant for it. `_launch` switches it off in the dev menu each run; launch arguments for its UserDefaults key did not take.
- System sheets (iOS's *Save Password?* after the token field) belong to another process: Maestro sees neither the sheet nor the app behind it. `_connect` uses that: if the next screen is not visible, it taps the sheet's button by position.
- The **Files picker** is another process too: the app's tree shows only the popover's `dismiss popup`. `_pick-wait` waits for it before every position tap (an early tap lands on the app: it once ticked "Retire the hand-made app-library types"), and `rig.sh files` keeps "On My iPad" to the files a flow expects, in name order. Its layout changes with the iOS runtime: on iOS 26 it is a floating sheet over the lower middle of the screen, and the first rig's spots (sidebar at 14 %, Open at 92 %) land outside it and close it without a pick. So the flows never hold a position for it: `rig.sh flows` passes `PICK_SIDE`, `PICK_1`…`PICK_3` and `PICK_OPEN` (and `PICK_PHOTO`, the photo picker's first photo, also a floating sheet on iOS 26) by the simulator's runtime (`picker_env`; iOS 26+ `new`, older `old`, `RIG_PICKER=old|new` to override) and prints which set it used. To re-measure on a new runtime: open a picker (a `zz` flow up to the *Choose…* tap and `_pick-wait`), `rig.sh shot`, and read the spots off the screenshot as whole percentages (T168).
- A **flow's own `env:` block beats `-e`**: `smoke.yaml` once ran as Ann under `RIG_USER=Bob`. Top-level flows have none; `rig.sh` passes every variable.
- An **in-app alert** sits over the screen it came from, and both can carry the same text ("Re-sign in"). Anchor the alert's button (`rightOf: Cancel`); `below:` the title picked the screen's button, because the alert's container carries the title and spans its buttons.
- **Off-screen is not there.** `tapOn` and `assertVisible` find only what is on the screen: a long list (Projects on a rig server that has lived a while, the mapping grid, Needs review's device list) needs `scrollUntilVisible` first (T154).
- **`hideKeyboard` fails on the iPad keyboard**; tap a plain label on the form instead (T154, the add-device form).
- **A row's text spans lines** when an item has a line break ("Gain access" + its Device text): the regex still matches across them, so match the distinctive part (`'.*Device "Walter Tower east wing" → link.*'`).
- **Quote a value with a JS expression in it**: `id: "card.status.${SIDE == 'A' ? 'Issue' : 'No access'}"`; unquoted, the `' : '` reads as a YAML key and the flow does not parse (T154).
- **A focused field's keyboard covers what is under it** (Quick actions' Apply on a long card): tap a plain label inside the same scroll view to close it, then tap (T154, `_card.yaml`).
- **The Files picker can open slowly**: once it was still blank and half-sized two seconds after "dismiss popup" showed, and the sidebar tap landed outside it and closed it. `_pick-wait` pauses 5 s (T154).
- **Answer every "Open in Field Survey?"**: a `rig.sh open` left unanswered stacks under the flow's own, and answering *Open* on a running app reloads its JS mid-flow. (Until T153 that reload crashed the dev client in expo-sqlite's FTS5 teardown; the store now opens with `finalizeUnusedStatementsBeforeClosing: false`, D251, and `reload.yaml` reloads twice.) `_devclient` cancels a leftover one.

### 6.4 What a run of the rig cannot tell you

The Simulator runs on the Mac's CPU and GPU: timings (`[plan] …`, `[rules] run`, the Sync screen's timing line) do not transfer to the iPad, and PDFKit's rendering of a heavy sheet feels different. Camera capture does not exist (the photo library does); Pencil pressure does not exist; `expo-updates` is off in a Debug build. Those stay in the checklist.
