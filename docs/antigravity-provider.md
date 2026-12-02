# Google Antigravity Agent Provider

Google Antigravity (`antigravity`) is integrated as an optional, feature-flag-gated autonomous software development agent provider under `packages/adapters/src/providers/agent-cli/antigravity/`.

## Feature Flag (Disabled by Default)

Set `ENABLE_ANTIGRAVITY_PROVIDER=true` in the API/worker environment to expose **Google Antigravity** (`Auto` default + dynamically discovered models) in the model catalog and allow bots to execute tasks on it. When unset or `false`, the provider stays hidden and any run attempt is refused cleanly without falling back to another provider.

## Execution Modes

### Mode A: Official Antigravity CLI (`agy`)
- Uses the official `agy` binary (`--output-format stream-json`, `--mode plan|accept-edits`, `--sandbox`, `--model`, `--effort`, `--conversation`, or `agy acp`).
- Authenticate on the worker/runner host with your authorized Google account:
  - Interactive / browser sign-in: `agy` or `agy acp --login`
  - Headless Google Cloud ADC: `gcloud auth application-default login --project <PROJECT>` with `AGY_ADC_AUTH=true`

### Mode B: Official Python SDK (`google-antigravity`)
- Uses `sdk-worker.py` + `sdk-bridge.ts` against the official `google-antigravity` Python package (`Agent`, `LocalAgentConfig`, `hooks.policy`, `ChatResponse.chunks`, `ChatResponse.cancel()`).
- Authenticate via `GEMINI_API_KEY` or Vertex AI ADC (`GOOGLE_GENAI_USE_VERTEXAI=true`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`).

## Security & Permission Boundaries

- **Workspace Containment:** `resolveWorkspace()` resolves symlinks with `realpath` and rejects paths outside configured allowed roots (`WorkspaceRefusedError`).
- **Out-of-Model Enforcement:** `refuseToolCall()` inspects every observed tool step outside the model and immediately stops the process tree if a `read-only` bot attempts file writes/commands or if any bot attempts owner-approval commands (`git push`, `git merge`, `gh pr create|merge`, `sudo`/`su`/`doas`, package installs, or deploys).
- **Secret Redaction:** `cliEnv()` isolates child environments via an explicit allowlist, and `redactSensitiveText()` strips keys/tokens from stderr and error outputs.
- **Remote Development Runner:** `RemoteRunnerRegistry` supports outbound-authenticated runners (compatible with Tailscale or HTTPS) using SHA-256 `timingSafeEqual` token verification, heartbeat TTLs, per-runner concurrency caps, and task cancellation.

## Rollback

1. Set `ENABLE_ANTIGRAVITY_PROVIDER=false` (or unset it) and restart the API/worker.
2. To remove the branch changes completely, switch back to `main` (`git checkout main`).
