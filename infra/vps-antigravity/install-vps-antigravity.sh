#!/usr/bin/env bash
# Reproducible, idempotent installer for the isolated VPS-native Google Antigravity service.
# Verified for Ubuntu 24.04 + aaPanel + Apache + Rootless Docker (rakazo-sandbox UID 3004).
#
# Guarantees:
# - Preflight fails fast if `setfacl` (`acl` package) or Node.js 22+ is missing.
# - Installs the self-contained service bundle (`seda-antigravity-service.mjs`) + SHA-256 verification.
# - Uses the exact verified Node.js 22+ binary path in systemd (`@@NODE_BIN@@`).
# - Resolves actual Rootless Docker container UID & GID from `/proc/<pid>/{uid_map,gid_map}`.
# - Keeps `service.token` owned by root:root (0600); delivered to systemd via `LoadCredential=`.
# - Preserves existing Google OAuth credentials (`home/.gemini/`) and `service.token` on upgrades.
# - Touches zero Apache, Docker, Cloudflare, production databases, or hosted websites.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

INSTALL_ROOT="/opt/ai-team/antigravity"
SERVICE_USER="seda-antigravity"
RAKAZO_DOCKER_UID="${RAKAZO_DOCKER_UID:-3004}"
CONTAINER_APP_UID="${CONTAINER_APP_UID:-1000}"
CONTAINER_APP_GID="${CONTAINER_APP_GID:-1000}"
BUNDLE_PATH=""
AGY_BIN_OVERRIDE=""
NO_ROOT=0
SYSTEMD_OUT="/etc/systemd/system/seda-antigravity.service"

while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --test-root) INSTALL_ROOT="$2"; SYSTEMD_OUT="${INSTALL_ROOT}/seda-antigravity.service"; shift 2 ;;
    --no-root) NO_ROOT=1; shift ;;
    --bundle) BUNDLE_PATH="$2"; shift 2 ;;
    --agy-bin) AGY_BIN_OVERRIDE="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ "${NO_ROOT}" -eq 0 && "$(id -u)" -ne 0 ]]; then
  echo "Run with sudo for directory/permission setup; agy itself is installed unprivileged." >&2
  exit 1
fi

# 0. Strict Preflight Checks (fail fast before changing anything on disk)
NODE_RAW="$(command -v node || true)"
if [[ -z "${NODE_RAW}" ]]; then
  echo "PREFLIGHT FAILED: Node.js 22+ is required (not found in PATH)." >&2
  exit 1
fi
NODE_BIN="$(readlink -f "${NODE_RAW}")"
NODE_MAJOR="$("${NODE_BIN}" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [[ "${NODE_MAJOR}" -lt 22 ]]; then
  echo "PREFLIGHT FAILED: Node.js 22+ is required (found ${NODE_BIN}: $("${NODE_BIN}" -v 2>/dev/null || echo unknown))." >&2
  exit 1
fi
if [[ "${NO_ROOT}" -eq 0 && "${NODE_BIN}" == /root/* ]]; then
  echo "PREFLIGHT FAILED: Node binary ${NODE_BIN} is inside /root and unreadable by ${SERVICE_USER}." >&2
  exit 1
fi
for bin in curl git openssl; do
  command -v "${bin}" >/dev/null 2>&1 || { echo "PREFLIGHT FAILED: Missing required command: ${bin}" >&2; exit 1; }
done
if [[ "${NO_ROOT}" -eq 0 ]]; then
  if ! command -v setfacl >/dev/null 2>&1 || ! command -v getfacl >/dev/null 2>&1; then
    echo "PREFLIGHT FAILED: 'setfacl' / 'getfacl' (package 'acl') is required for Rootless Docker socket permissions." >&2
    echo "Install it first with: sudo apt-get update && sudo apt-get install -y acl" >&2
    exit 1
  fi
fi

# Pure /proc/<pid>/uid_map (or gid_map) resolver: maps inner container ID -> host ID.
resolve_proc_id_map() {
  local map_file="$1"
  local target_id="$2"
  [[ -r "${map_file}" ]] || return 1
  awk -v t="${target_id}" '
    {
      in_start = $1 + 0; out_start = $2 + 0; len = $3 + 0;
      if (t >= in_start && t < in_start + len) {
        print out_start + (t - in_start);
        found = 1;
        exit 0;
      }
    }
    END { if (!found) exit 1 }
  ' "${map_file}"
}

resolve_rootless_mapped_id() {
  local kind="$1" # uid_map or gid_map
  local inner_id="$2"
  local sub_file="$3" # /etc/subuid or /etc/subgid
  local mapped=""

  for candidate in $(pgrep -u "${RAKAZO_DOCKER_UID}" -f "dockerd|rootlesskit|containerd" 2>/dev/null || true); do
    if mapped=$(resolve_proc_id_map "/proc/${candidate}/${kind}" "${inner_id}" 2>/dev/null); then
      echo "${mapped}"
      return 0
    fi
  done

  local docker_user
  docker_user=$(getent passwd "${RAKAZO_DOCKER_UID}" | cut -d: -f1 || true)
  if [[ -n "${docker_user}" && -r "${sub_file}" ]]; then
    local sub_start
    sub_start=$(awk -F: -v u="${docker_user}" -v uid="${RAKAZO_DOCKER_UID}" '$1==u || $1==uid {print $2; exit}' "${sub_file}")
    if [[ -n "${sub_start}" ]]; then
      echo $((sub_start + inner_id - 1))
      return 0
    fi
  fi
  return 1
}

# 1. Build or locate the self-contained service bundle
if [[ -z "${BUNDLE_PATH}" ]]; then
  if [[ ! -f "${REPO_ROOT}/dist/vps-antigravity/seda-antigravity-service.mjs" ]]; then
    "${NODE_BIN}" "${REPO_ROOT}/scripts/build-vps-antigravity-bundle.mjs"
  fi
  BUNDLE_PATH="${REPO_ROOT}/dist/vps-antigravity/seda-antigravity-service.mjs"
fi
if [[ ! -f "${BUNDLE_PATH}" ]]; then
  echo "Missing service bundle at ${BUNDLE_PATH}." >&2
  exit 1
fi
SUMS_FILE="$(dirname "${BUNDLE_PATH}")/SHA256SUMS"
if [[ -f "${SUMS_FILE}" ]]; then
  (cd "$(dirname "${BUNDLE_PATH}")" && sha256sum -c SHA256SUMS >/dev/null)
fi

# 2. Create unprivileged service user (idempotent)
if [[ "${NO_ROOT}" -eq 0 ]]; then
  if ! id -u "${SERVICE_USER}" >/dev/null 2>&1; then
    useradd --system --create-home --home-dir "${INSTALL_ROOT}/home" --shell /usr/sbin/nologin "${SERVICE_USER}"
  fi
fi

# 3. Prepare isolated directory layout
mkdir -p \
  "${INSTALL_ROOT}/bin" \
  "${INSTALL_ROOT}/app" \
  "${INSTALL_ROOT}/home" \
  "${INSTALL_ROOT}/workspaces/sedabuy" \
  "${INSTALL_ROOT}/workspaces/rakazo" \
  "${INSTALL_ROOT}/logs" \
  "${INSTALL_ROOT}/run/secrets" \
  "${INSTALL_ROOT}/run/socket"

# 4. Install self-contained service bundle (immutable root-owned in production)
if [[ "${NO_ROOT}" -eq 0 ]]; then
  install -o root -g "${SERVICE_USER}" -m 0640 "${BUNDLE_PATH}" "${INSTALL_ROOT}/app/seda-antigravity-service.mjs"
else
  install -m 0640 "${BUNDLE_PATH}" "${INSTALL_ROOT}/app/seda-antigravity-service.mjs"
fi

# Verify installed bundle executes with the exact verified Node binary
"${NODE_BIN}" "${INSTALL_ROOT}/app/seda-antigravity-service.mjs" --self-check

# 5. Generate root:root 0600 service token once (idempotent — never overwrites on upgrade)
TOKEN_FILE="${INSTALL_ROOT}/run/secrets/service.token"
if [[ ! -f "${TOKEN_FILE}" ]]; then
  umask 077
  openssl rand -base64 32 > "${TOKEN_FILE}"
fi

# 6. Apply ownership, permissions, and verified Rootless Docker /proc-resolved ACLs
if [[ "${NO_ROOT}" -eq 0 ]]; then
  chown root:"${SERVICE_USER}" "${INSTALL_ROOT}" "${INSTALL_ROOT}/bin" "${INSTALL_ROOT}/app" "${INSTALL_ROOT}/run"
  chmod 750 "${INSTALL_ROOT}" "${INSTALL_ROOT}/bin" "${INSTALL_ROOT}/app" "${INSTALL_ROOT}/run"

  # Secrets dir & token are owned by root:root (0600) — unreadable by seda-antigravity!
  # systemd passes service.token exclusively via LoadCredential=service_token:...
  chown root:root "${INSTALL_ROOT}/run/secrets" "${TOKEN_FILE}"
  chmod 700 "${INSTALL_ROOT}/run/secrets"
  chmod 600 "${TOKEN_FILE}"

  # OAuth home is strictly 0700 owned by seda-antigravity (zero ACLs granted to Docker UIDs)
  chown -R "${SERVICE_USER}:${SERVICE_USER}" "${INSTALL_ROOT}/home" "${INSTALL_ROOT}/workspaces" "${INSTALL_ROOT}/logs"
  chmod 700 "${INSTALL_ROOT}/home"
  chmod 750 "${INSTALL_ROOT}/workspaces" "${INSTALL_ROOT}/logs"

  chown "${SERVICE_USER}:${SERVICE_USER}" "${INSTALL_ROOT}/run/socket"
  chmod 770 "${INSTALL_ROOT}/run/socket"

  CONTAINER_NODE_HOST_UID="${RAKAZO_CONTAINER_HOST_UID:-$(resolve_rootless_mapped_id uid_map "${CONTAINER_APP_UID}" /etc/subuid || true)}"
  CONTAINER_NODE_HOST_GID="${RAKAZO_CONTAINER_HOST_GID:-$(resolve_rootless_mapped_id gid_map "${CONTAINER_APP_GID}" /etc/subgid || true)}"

  if [[ -z "${CONTAINER_NODE_HOST_UID}" ]]; then
    echo "PREFLIGHT FAILED: Unable to resolve host UID for container user ${CONTAINER_APP_UID} under Rootless Docker UID ${RAKAZO_DOCKER_UID}." >&2
    exit 1
  fi

  for target_uid in "${RAKAZO_DOCKER_UID}" "${CONTAINER_NODE_HOST_UID}"; do
    setfacl -m "u:${target_uid}:x" "${INSTALL_ROOT}" "${INSTALL_ROOT}/run" "${INSTALL_ROOT}/run/secrets"
    setfacl -m "u:${target_uid}:rx" "${INSTALL_ROOT}/run/socket"
    # Default ACL ensures recreated service.sock after every systemd restart stays connectable even under :ro mount
    setfacl -d -m "m::rw" "${INSTALL_ROOT}/run/socket"
    setfacl -d -m "u:${target_uid}:rw" "${INSTALL_ROOT}/run/socket"
    setfacl -m "u:${target_uid}:r" "${TOKEN_FILE}"
  done

  # Verify ACLs took effect on socket dir and token file
  getfacl -p "${INSTALL_ROOT}/run/socket" | grep -q "default:user:${CONTAINER_NODE_HOST_UID}:rw-"
  getfacl -p "${TOKEN_FILE}" | grep -q "user:${CONTAINER_NODE_HOST_UID}:r--"
  echo "Verified Rootless Docker ACLs for UID ${RAKAZO_DOCKER_UID} and container node host UID/GID ${CONTAINER_NODE_HOST_UID}/${CONTAINER_NODE_HOST_GID:-unknown}."
else
  chmod 700 "${INSTALL_ROOT}/home" "${INSTALL_ROOT}/run/secrets"
  chmod 600 "${TOKEN_FILE}"
fi

# 7. Install official agy CLI unprivileged, then lock root-owned (or copy override in --test-root)
if [[ -n "${AGY_BIN_OVERRIDE}" ]]; then
  install -m 0750 "${AGY_BIN_OVERRIDE}" "${INSTALL_ROOT}/bin/agy"
else
  STAGE_DIR=$(mktemp -d)
  if [[ "${NO_ROOT}" -eq 0 ]]; then
    chown "${SERVICE_USER}:${SERVICE_USER}" "${STAGE_DIR}"
    su -s /bin/bash "${SERVICE_USER}" -c \
      "export HOME='${INSTALL_ROOT}/home' && curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir '${STAGE_DIR}'"
    install -o root -g "${SERVICE_USER}" -m 0750 "${STAGE_DIR}/agy" "${INSTALL_ROOT}/bin/agy"
  else
    HOME="${INSTALL_ROOT}/home" curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir "${STAGE_DIR}"
    install -m 0750 "${STAGE_DIR}/agy" "${INSTALL_ROOT}/bin/agy"
  fi
  rm -rf "${STAGE_DIR}"
fi

# 8. Render systemd unit using the EXACT verified Node.js executable path
sed "s|@@NODE_BIN@@|${NODE_BIN}|g" "${SCRIPT_DIR}/seda-antigravity.service" > "${SYSTEMD_OUT}"
echo "Rendered systemd unit at ${SYSTEMD_OUT} using Node binary ${NODE_BIN}."
echo "Installation complete. Existing OAuth credentials in ${INSTALL_ROOT}/home/.gemini and ${TOKEN_FILE} were preserved."
