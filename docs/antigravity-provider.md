# Google Antigravity Agent Provider

Google Antigravity (`antigravity`) is integrated as an optional, feature-flag-gated autonomous software development agent provider under `packages/adapters/src/providers/agent-cli/antigravity/`.

## Feature Flag (Disabled by Default)

Set `ENABLE_ANTIGRAVITY_PROVIDER=true` in the API/worker environment to expose **Google Antigravity** (`Auto` default + dynamically discovered models) in the model catalog and allow bots to execute tasks on it. When unset or `false`, the provider stays hidden and any run attempt is refused cleanly without falling back to another provider.

## Execution Modes & Authentication

### Mode A: Official Antigravity CLI (`agy`)
1. Install the official binary:
   - **macOS / Linux:** `curl -fsSL https://antigravity.google/cli/install.sh | bash`
   - **Windows (PowerShell):** `irm https://antigravity.google/cli/install.ps1 | iex`
2. Authenticate on the worker or remote runner host with your authorized Google account:
   - **Interactive Google OAuth (local or SSH):** run `agy` (or `agy acp --login`) and complete the browser OAuth prompt.
   - **Headless Google Cloud ADC:** `gcloud auth application-default login --project <PROJECT>` and set `AGY_ADC_AUTH=true`.

### Mode B: Official Python SDK (`google-antigravity`)
1. Install Python 3.10+ and `pip install google-antigravity`.
2. Authenticate via `GEMINI_API_KEY` or Vertex AI ADC (`GOOGLE_GENAI_USE_VERTEXAI=true`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`).

## Remote Development Runner Installation (Zero Inbound Ports)

The standalone runner (`scripts/antigravity-runner.mjs`) connects **strictly outbound** over HTTPS (compatible with Cloudflare Tunnel and Tailscale) and requires zero open inbound firewall ports.

### Pair a Development Computer
```bash
node scripts/antigravity-runner.mjs \
  --server https://ai.sedabuy.com \
  --runner-id dev-workstation \
  --workspace /path/to/allowed/repo \
  --ticket-id <one-time-ticket-id> \
  --pairing-code <one-time-pairing-code>
```

### Run as a Background Service
- **Linux (`systemd --user`):**
  - Export `SEDA_RUNNER_TOKEN` in an owner-only (`chmod 600`) env file and run `ExecStart=/usr/bin/node /opt/seda/scripts/antigravity-runner.mjs --server https://ai.sedabuy.com --runner-id dev-linux --workspace /srv/repos`.
- **macOS (`launchd`):**
  - Place a `~/Library/LaunchAgents/com.sedabuy.antigravity-runner.plist` invoking `node scripts/antigravity-runner.mjs` with `KeepAlive=true` and `SEDA_RUNNER_TOKEN` from Keychain/env.
- **Windows (PowerShell / Task Scheduler):**
  - Store `SEDA_RUNNER_TOKEN` in user-scoped protected environment/Credential Manager and schedule `node.exe C:\seda\scripts\antigravity-runner.mjs --server https://ai.sedabuy.com --runner-id dev-win --workspace C:\repos`.

## Security Controls (Enforced Outside the Model)

- **Workspace & Symlink Containment:** `resolveWorkspace()` and `landingPath()` resolve symlinks (including dangling symlinks) and block any read/write outside configured allowed roots.
- **Shell & Git Guardrails:** Blocks shell chaining (`;`, `&&`, `||`, `|`, newlines), command substitution (`$(...)`, backticks), nested shells (`bash -c`, `sh -c`, `python -c`, `node -e`, `eval`), indirect scripts (`npm run`, `pnpm run`, `make`, `./script.sh`), unauthorized git operations (`git push`, `git merge`, `git remote`, `git config --global`, `git -C`, `GIT_DIR=`), privileged commands (`sudo`, `su`, `doas`), package installs, and deployments.
- **OS Credential Isolation:** Child processes run with an allowlisted environment (`cliEnv`) plus `GIT_TERMINAL_PROMPT=0`, `GIT_SSH_COMMAND=/bin/false`, `GIT_CONFIG_GLOBAL=/dev/null`, and `GIT_CONFIG_NOSYSTEM=1`. Stdout/stderr/errors are scrubbed with `redactSensitiveText`.
- **Cross-User & Cross-Bot Isolation:** One-time expiring pairing codes, SHA-256 `timingSafeEqual` device token checks, and strict `ownerUserId` / `allowedBotIds` enforcement.

## Rollback

1. Set `ENABLE_ANTIGRAVITY_PROVIDER=false` (or unset it) and restart the API/worker.
2. Revoke any paired remote runner tokens if no longer needed.
3. To remove all provider code, switch back to `main` (`git checkout main`).
