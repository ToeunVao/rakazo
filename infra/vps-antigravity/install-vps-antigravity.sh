#!/usr/bin/env bash
# Safe, idempotent installer for the isolated VPS-native Google Antigravity service.
# Compatible with Ubuntu + aaPanel + Apache + Rootless Docker (/run/user/3004/docker.sock).
# Does NOT overwrite existing Google OAuth credentials or service tokens on upgrade.
# Does NOT touch Apache, Docker, Cloudflare, production databases, or existing hosted websites.
set -euo pipefail

INSTALL_ROOT="/opt/ai-team/antigravity"
SERVICE_USER="seda-antigravity"
# Rootless Docker user UID (default 3004) granted group-access ONLY to the Unix socket directory.
RAKAZO_DOCKER_UID="${RAKAZO_DOCKER_UID:-3004}"
SOCKET_GROUP="seda-antigravity"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run with sudo for directory/permission setup; agy itself is installed unprivileged." >&2
  exit 1
fi

# 0. Verify prerequisites
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [[ "${NODE_MAJOR}" -lt 22 ]]; then
  echo "Node.js 22+ is required (found: $(node -v 2>/dev/null || echo none))." >&2
  exit 1
fi
for bin in curl git openssl systemctl; do
  command -v "${bin}" >/dev/null 2>&1 || { echo "Missing required command: ${bin}" >&2; exit 1; }
done

# 1. Create dedicated unprivileged service user (idempotent)
if ! id -u "${SERVICE_USER}" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "${INSTALL_ROOT}/home" --shell /usr/sbin/nologin "${SERVICE_USER}"
fi

# 2. Prepare isolated directory layout with strict read/write separation
mkdir -p \
  "${INSTALL_ROOT}/bin" \
  "${INSTALL_ROOT}/app" \
  "${INSTALL_ROOT}/home" \
  "${INSTALL_ROOT}/workspaces/sedabuy" \
  "${INSTALL_ROOT}/workspaces/rakazo" \
  "${INSTALL_ROOT}/logs" \
  "${INSTALL_ROOT}/run/secrets" \
  "${INSTALL_ROOT}/run/socket"

# Binaries and app code are owned by root (immutable to the service user / coding agents)
chown root:"${SERVICE_USER}" "${INSTALL_ROOT}" "${INSTALL_ROOT}/bin" "${INSTALL_ROOT}/app" "${INSTALL_ROOT}/run"
chmod 750 "${INSTALL_ROOT}" "${INSTALL_ROOT}/bin" "${INSTALL_ROOT}/app" "${INSTALL_ROOT}/run"

# Runtime writable areas owned by seda-antigravity (never overwrites existing OAuth files in home/.gemini)
chown -R "${SERVICE_USER}:${SERVICE_USER}" "${INSTALL_ROOT}/home" "${INSTALL_ROOT}/workspaces" "${INSTALL_ROOT}/logs"
chmod 700 "${INSTALL_ROOT}/home"
chmod 750 "${INSTALL_ROOT}/workspaces" "${INSTALL_ROOT}/logs"

# Dedicated socket directory (mounted into Rakazo API/worker containers — exposes ONLY service.sock)
chown "${SERVICE_USER}:${SOCKET_GROUP}" "${INSTALL_ROOT}/run/socket"
chmod 770 "${INSTALL_ROOT}/run/socket"
if command -v setfacl >/dev/null 2>&1; then
  # Grant the Rootless Docker UID read/execute on the socket dir (never on home/ or secrets/)
  setfacl -m "u:${RAKAZO_DOCKER_UID}:rx" "${INSTALL_ROOT}" "${INSTALL_ROOT}/run"
  setfacl -m "u:${RAKAZO_DOCKER_UID}:rwx" "${INSTALL_ROOT}/run/socket"
  setfacl -d -m "u:${RAKAZO_DOCKER_UID}:rw" "${INSTALL_ROOT}/run/socket"
fi

# 3. Generate local bearer token once (idempotent — preserves existing token on upgrade)
TOKEN_FILE="${INSTALL_ROOT}/run/secrets/service.token"
chown root:"${SERVICE_USER}" "${INSTALL_ROOT}/run/secrets"
chmod 750 "${INSTALL_ROOT}/run/secrets"
if [[ ! -f "${TOKEN_FILE}" ]]; then
  umask 077
  openssl rand -base64 32 > "${TOKEN_FILE}"
  chown root:"${SERVICE_USER}" "${TOKEN_FILE}"
  chmod 640 "${TOKEN_FILE}"
fi

# 4. Install or upgrade official Antigravity Linux CLI into a staging dir as unprivileged user, then lock root-owned
STAGE_DIR=$(mktemp -d)
chown "${SERVICE_USER}:${SERVICE_USER}" "${STAGE_DIR}"
su -s /bin/bash "${SERVICE_USER}" -c \
  "export HOME='${INSTALL_ROOT}/home' && curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir '${STAGE_DIR}'"
install -o root -g "${SERVICE_USER}" -m 0750 "${STAGE_DIR}/agy" "${INSTALL_ROOT}/bin/agy"
rm -rf "${STAGE_DIR}"

echo "Verified agy binary:"
su -s /bin/bash "${SERVICE_USER}" -c "'${INSTALL_ROOT}/bin/agy' --version"
echo "Installation complete. Existing OAuth credentials in ${INSTALL_ROOT}/home/.gemini were preserved."
