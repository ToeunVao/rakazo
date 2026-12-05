# VPS-Native Google Antigravity Deployment Guide (Rootless Docker + aaPanel + Apache)

This architecture runs Google Antigravity **24/7 directly on your Linux VPS** under an isolated unprivileged user (`seda-antigravity`) at `/opt/ai-team/antigravity`.

## Why Restricted Unix Domain Socket Beats `127.0.0.1:4195` for Rootless Docker

In Rootless Docker (`/run/user/3004/docker.sock`), a container's `127.0.0.1` is isolated from host `127.0.0.1`. Binding the host service to a **restricted Unix domain socket** (`/opt/ai-team/antigravity/run/socket/service.sock`, mode `0660`) and bind-mounting **only** `/opt/ai-team/antigravity/run/socket:/run/seda-antigravity` into the Rakazo `api` and `worker` containers provides:
- **Zero TCP ports opened** (not even on Docker bridge interfaces).
- **Zero firewall / ufw / iptables changes** and **zero `network_mode: host`**.
- **Zero production Docker socket access** and **zero changes to existing website networks**.
- **Double authentication:** POSIX/ACL socket permissions (UID `3004` only) **plus** `Authorization: Bearer <token>` (`timingSafeEqual`) on every request.

## Runtime Read & Write Isolation

`infra/vps-antigravity/seda-antigravity.service` enforces:
- **Immutable binaries & config:** `/opt/ai-team/antigravity/bin`, `/opt/ai-team/antigravity/app`, and `/opt/ai-team/antigravity/run/secrets` are owned by `root:seda-antigravity` and mounted `ReadOnlyPaths=`. Coding agents cannot overwrite `agy`, the service code, or `service.token`.
- **Unreadable host & production paths (`InaccessiblePaths=`):** `/var/run/docker.sock`, `/run/user` (blocking `/run/user/3004/docker.sock`), `/etc/apache2`, `/etc/cloudflared`, `/www` (aaPanel websites/configs), `/var/www`, `/root`, and `/home`.
- **Out-of-model credential protection:** `task-policy.ts` blocks any file tool targeting paths outside `/opt/ai-team/antigravity/workspaces/*` (protecting `/opt/ai-team/antigravity/home/.gemini` and `service.token`), and `cliEnv` + `ISOLATED_CHILD_ENV` strip secrets and disable host SSH/git credential helpers.

---

## Step-by-Step VPS Installation (Do Not Run Until Approved)

### Step 1 — Read-Only VPS Compatibility Audit (**Completed on `luxurywatchkh`**)
Verified on `luxurywatchkh` (Ubuntu 24.04.4 LTS, `x86_64`, 12 cores, 37 GB free RAM, 96 GB free disk, `/usr/bin/node` `v24.18.0`, Rootless Docker user `rakazo-sandbox` UID/GID `3004`, namespace map `0 3004 1` / `1 624288 65536` → container `node` UID/GID `1000` maps to host **`625287`**). Missing prerequisite identified: `acl` (`setfacl`/`getfacl`).

### Step 2 — Install Prerequisite (`acl`) and the Isolated Antigravity Service
```bash
sudo apt-get update && sudo apt-get install -y acl
sudo bash infra/vps-antigravity/install-vps-antigravity.sh
sudo cp infra/vps-antigravity/seda-antigravity.logrotate /etc/logrotate.d/seda-antigravity
sudo systemctl daemon-reload && sudo systemctl enable --now seda-antigravity.service
```
- **What it does:** Installs `acl` (`setfacl`/`getfacl`), creates `seda-antigravity` user and `/opt/ai-team/antigravity`, builds/verifies the self-contained service bundle (`SHA256SUMS` + `--self-check`), creates `root:root 0600` `service.token`, resolves host UID/GID `625287` from `/proc/<pid>/{uid_map,gid_map}`, applies verified default ACLs on `run/socket/` (for `:ro` Docker mount) and read-only ACL on `service.token`, renders `/etc/systemd/system/seda-antigravity.service` with exact `/usr/bin/node` (`v24.18.0`), and starts the service. Preserves existing OAuth credentials on upgrades.
- **Safe to execute?** Yes (touches only `/opt/ai-team/antigravity` and its own systemd/logrotate files).
- **Output safe to share?** Yes (never prints `service.token`).
- **Changes production services?** No (zero Apache, Docker, Cloudflare, DB, or hosted site changes).
- **Rollback:** `sudo systemctl disable --now seda-antigravity.service && sudo rm -f /etc/systemd/system/seda-antigravity.service /etc/logrotate.d/seda-antigravity && sudo systemctl daemon-reload`.

### Step 3 — Authenticate Your Google Antigravity Account (Official Remote SSH OAuth)
```bash
sudo -u seda-antigravity HOME=/opt/ai-team/antigravity/home /opt/ai-team/antigravity/bin/agy
```
- **What it does:** Runs official `agy` SSH OAuth as `seda-antigravity`, printing a Google authorization URL to open on your phone/computer and prompting for the verification code. Persists credentials under `/opt/ai-team/antigravity/home/.gemini/` (`chmod 700`).
- **Safe to execute?** Yes.
- **Output safe to share?** **NO** — never share the authorization URL or one-time code.
- **Changes production services?** No.
- **Rollback:** Run `/logout` inside `agy` or `sudo rm -rf /opt/ai-team/antigravity/home/.gemini`.

### Step 4 — Verify Real Available Models & Service Health Over Unix Socket
```bash
TOKEN=$(sudo cat /opt/ai-team/antigravity/run/secrets/service.token)
curl --unix-socket /opt/ai-team/antigravity/run/socket/service.sock -H "Authorization: Bearer ${TOKEN}" http://localhost/health
curl --unix-socket /opt/ai-team/antigravity/run/socket/service.sock -H "Authorization: Bearer ${TOKEN}" http://localhost/models
```
- **What it does:** Verifies authenticated Unix socket connectivity, real CLI version, `"authenticated": true`, and real dynamically discovered models.
- **Safe to execute?** Yes (read-only).
- **Output safe to share?** Yes (JSON response only; never echo `${TOKEN}`).
- **Changes production services?** No.
- **Rollback:** None needed.

### Step 5 — Test Real Antigravity Execution in a Disposable Workspace
```bash
sudo -u seda-antigravity mkdir -p /opt/ai-team/antigravity/workspaces/rakazo
curl --unix-socket /opt/ai-team/antigravity/run/socket/service.sock \
  -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" \
  -d '{"taskId":"smoke-1","prompt":"Reply with ok","workspace":"/opt/ai-team/antigravity/workspaces/rakazo","access":"read-only"}' \
  http://localhost/tasks
```
- **What it does:** Runs one real read-only Antigravity task in `/opt/ai-team/antigravity/workspaces/rakazo` and streams NDJSON output.
- **Safe to execute?** Yes (read-only inside isolated workspace).
- **Output safe to share?** Yes.
- **Changes production services?** No.
- **Rollback:** None needed.

### Step 6 — Connect Rakazo API and Worker Containers (Rootless Docker)
```bash
export ANTIGRAVITY_SERVICE_TOKEN="$(sudo cat /opt/ai-team/antigravity/run/secrets/service.token)"
DOCKER_HOST=unix:///run/user/3004/docker.sock docker compose \
  -f compose.yml -f infra/vps-antigravity/docker-compose.antigravity.override.yml \
  up -d api worker
```
- **What it does:** Mounts **only** `/opt/ai-team/antigravity/run/socket:/run/seda-antigravity` into `api` and `worker` with `ENABLE_ANTIGRAVITY_PROVIDER=false` (still off by default) and passes `ANTIGRAVITY_SERVICE_TOKEN`.
- **Safe to execute?** Yes, during a planned restart of `api` and `worker`.
- **Output safe to share?** Yes (never share `ANTIGRAVITY_SERVICE_TOKEN`).
- **Changes production services?** Recreates **only** Rakazo `api` and `worker` containers (does NOT touch PostgreSQL, Apache, Cloudflare, Team Computer, or other hosted websites).
- **Rollback:** Re-run `docker compose -f compose.yml up -d api worker` without the override file.

### Step 7 — Enable the Google Antigravity Provider
Set `ENABLE_ANTIGRAVITY_PROVIDER=true` in the Rakazo compose environment and re-run Step 6 (`up -d api worker`).
- **What it does:** Exposes **Google Antigravity** (`Auto` + discovered models) in Settings → Model Providers and in the bot model selector.
- **Safe to execute?** Yes.
- **Output safe to share?** Yes.
- **Changes production services?** Restarts Rakazo `api` and `worker` only.
- **Rollback:** Set `ENABLE_ANTIGRAVITY_PROVIDER=false` and re-run `up -d api worker`.

### Step 8 — Create and Test an Antigravity-Powered Bot
In SEDA AI (`https://ai.sedabuy.com`), open **Settings → Model Providers → Google Antigravity**, click **Test connection**, then assign a test bot to **Provider: Google Antigravity**, **Execution location: VPS**, **Model: Auto**, **Workspace: `/opt/ai-team/antigravity/workspaces/rakazo`**, **Permissions: Read only**, and send a test prompt.
- **Safe to execute?** Yes.
- **Output safe to share?** Yes.
- **Changes production services?** No.
- **Rollback:** Switch the bot back to another provider or disable `ENABLE_ANTIGRAVITY_PROVIDER`.
