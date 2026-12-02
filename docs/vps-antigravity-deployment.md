# VPS-Native Google Antigravity Deployment Guide (24/7 Online)

This architecture runs Google Antigravity **directly on your Linux VPS** under an isolated, unprivileged user (`seda-antigravity`) at `/opt/ai-team/antigravity`, bound strictly to loopback (`127.0.0.1:4195`) with **zero new public ports** and **zero dependency on Windows or Mac computers**.

---

## 1. Production Safety Guarantee

Nothing in this setup modifies or restarts:
- Apache (`/etc/apache2` is explicitly marked `InaccessiblePaths` in systemd)
- Docker (`/var/run/docker.sock` is explicitly marked `InaccessiblePaths`)
- Existing hosted websites (Sedabuy, LuxuryWatchKH, WatchAU, Nails Express KY)
- Existing Rakazo Team Computer, Cloudflare Access, Cloudflare Tunnel, or production databases

---

## 2. VPS Commands (Annotated for Safety & Output Sharing)

| Step | Command | Safe to Execute? | Output Safe to Share? |
| --- | --- | --- | --- |
| 1. Check arch & Node | `uname -m && node -v` | Yes (read-only) | Yes |
| 2. Run installer | `sudo bash infra/vps-antigravity/install-vps-antigravity.sh` | Yes (creates only `seda-antigravity` & `/opt/ai-team/antigravity`) | Yes (does not print the generated token) |
| 3. Authenticate Google account (Official Remote SSH OAuth) | `sudo -u seda-antigravity HOME=/opt/ai-team/antigravity/home /opt/ai-team/antigravity/bin/agy` | Yes (interactive OAuth as isolated user) | **NO** — do not share the authorization URL or one-time code |
| 4. Verify CLI auth & models | `sudo -u seda-antigravity HOME=/opt/ai-team/antigravity/home /opt/ai-team/antigravity/bin/agy models` | Yes (read-only) | Yes (model slugs only) |
| 5. Clone isolated workspaces | `sudo -u seda-antigravity git clone <repo-url> /opt/ai-team/antigravity/workspaces/rakazo` | Yes (separate clone, never live prod dir) | Yes (strip any PAT from URL) |
| 6. Install systemd & logrotate | `sudo cp infra/vps-antigravity/seda-antigravity.service /etc/systemd/system/ && sudo cp infra/vps-antigravity/seda-antigravity.logrotate /etc/logrotate.d/seda-antigravity && sudo systemctl daemon-reload && sudo systemctl enable --now seda-antigravity.service` | Yes (starts isolated loopback service only) | Yes |
| 7. Verify service health | `curl -sS -H "Authorization: Bearer $(sudo cat /opt/ai-team/antigravity/run/service.token)" http://127.0.0.1:4195/health` | Yes (loopback read-only) | Yes (JSON status only; never share `service.token`) |
| 8. Verify persistence after restart | `sudo systemctl restart seda-antigravity.service && sleep 2 && sudo systemctl is-active seda-antigravity.service` | Yes (restarts only `seda-antigravity`) | Yes |

---

## 3. Official Remote SSH Google OAuth Flow (Step-by-Step)

1. SSH into your VPS and launch `agy` as the isolated runtime user:
   ```bash
   sudo -u seda-antigravity HOME=/opt/ai-team/antigravity/home /opt/ai-team/antigravity/bin/agy
   ```
2. `agy` detects the SSH session and prints an official Google authorization URL.
3. Open that URL on your phone or laptop browser, sign in with your Google Antigravity account, and copy the verification code.
4. Paste the verification code back into the VPS terminal and press Enter.
5. Credentials persist under `/opt/ai-team/antigravity/home/.gemini/` (`chmod 700`, owned by `seda-antigravity`), surviving both `systemctl restart seda-antigravity` and full VPS reboots.
6. Optional alternatives (not required for Google account sign-in): `GEMINI_API_KEY` or Google Cloud ADC (`AGY_ADC_AUTH=true`).

---

## 4. Resource Requirements

- **Minimum:** 2 vCPU, 2 GB free RAM, 2 GB free disk under `/opt/ai-team/antigravity`.
- **Enforced systemd caps:** `CPUQuota=150%`, `MemoryMax=2G`, `TasksMax=128`, `ANTIGRAVITY_MAX_CONCURRENT=2` (adjustable per deployment).

---

## 5. Live Verification Checklist (Run After Owner OAuth)

- [ ] Real Google authentication succeeds (`GET /health` returns `"status": "online"`, `"authenticated": true`).
- [ ] `GET /models` returns `"auto"` plus real officially discovered Antigravity models.
- [ ] Real Antigravity response streams into Rakazo chat over loopback NDJSON.
- [ ] File editing succeeds inside disposable `/opt/ai-team/antigravity/workspaces/rakazo` and is rejected (`HTTP 403`) outside allowed workspaces.
- [ ] Approved test command (`pnpm test`) executes; `git push`, `sudo`, and shell chaining are blocked (`REFUSED`).
- [ ] `POST /tasks/:taskId/cancel` cancels an active task and terminates its process group.
- [ ] Two bots run concurrently up to `ANTIGRAVITY_MAX_CONCURRENT=2`; a 3rd receives `HTTP 429`.
- [ ] `systemctl restart seda-antigravity.service` preserves Google authentication and recovers cleanly.

---

## 6. Deployment & Rollback

### Enable in SEDA AI / Rakazo
Set `ENABLE_ANTIGRAVITY_PROVIDER=true` in Rakazo's environment (disabled by default) and point it to `http://127.0.0.1:4195` with the token from `/opt/ai-team/antigravity/run/service.token`.

### Rollback (Zero Impact on Production Sites)
1. Set `ENABLE_ANTIGRAVITY_PROVIDER=false` (or unset it) in Rakazo.
2. Stop and disable the isolated service:
   ```bash
   sudo systemctl disable --now seda-antigravity.service
   ```
3. Optionally remove `/etc/systemd/system/seda-antigravity.service`, `/etc/logrotate.d/seda-antigravity`, and `/opt/ai-team/antigravity`.
