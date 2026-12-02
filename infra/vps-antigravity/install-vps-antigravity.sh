#!/usr/bin/env bash
# Safe, idempotent installer for the isolated VPS-native Google Antigravity service.
# Does NOT touch Apache, Docker, Cloudflare Tunnel/Access, production databases, or existing sites.
# Review and approve before executing on the production VPS.
set -euo pipefail

INSTALL_ROOT="/opt/ai-team/antigravity"
SERVICE_USER="seda-antigravity"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run with sudo for initial user/directory creation; agy itself is installed as ${SERVICE_USER}." >&2
  exit 1
fi

# 1. Create dedicated unprivileged service user (no login shell, isolated home)
if ! id -u "${SERVICE_USER}" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "${INSTALL_ROOT}/home" --shell /usr/sbin/nologin "${SERVICE_USER}"
fi

# 2. Prepare isolated directory layout
mkdir -p "${INSTALL_ROOT}"/{bin,home,workspaces/sedabuy,workspaces/rakazo,logs,run}
chown -R "${SERVICE_USER}:${SERVICE_USER}" "${INSTALL_ROOT}"
chmod 700 "${INSTALL_ROOT}/home" "${INSTALL_ROOT}/run"
chmod 750 "${INSTALL_ROOT}" "${INSTALL_ROOT}/workspaces" "${INSTALL_ROOT}/logs"

# 3. Generate a local loopback-only shared token (chmod 600) if missing
TOKEN_FILE="${INSTALL_ROOT}/run/service.token"
if [[ ! -f "${TOKEN_FILE}" ]]; then
  umask 077
  openssl rand -base64 32 > "${TOKEN_FILE}"
  chown "${SERVICE_USER}:${SERVICE_USER}" "${TOKEN_FILE}"
  chmod 600 "${TOKEN_FILE}"
fi

# 4. Install official Antigravity Linux CLI as the unprivileged service user (never as root)
su -s /bin/bash "${SERVICE_USER}" -c \
  "export HOME='${INSTALL_ROOT}/home' && curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir '${INSTALL_ROOT}/bin'"

echo "Installed agy version:"
su -s /bin/bash "${SERVICE_USER}" -c "'${INSTALL_ROOT}/bin/agy' --version"

echo ""
echo "Next steps (owner approval required):"
echo "  1. Authenticate Google account via official remote SSH OAuth:"
echo "     sudo -u ${SERVICE_USER} HOME=${INSTALL_ROOT}/home ${INSTALL_ROOT}/bin/agy"
echo "  2. Install systemd unit & logrotate:"
echo "     sudo cp infra/vps-antigravity/seda-antigravity.service /etc/systemd/system/"
echo "     sudo cp infra/vps-antigravity/seda-antigravity.logrotate /etc/logrotate.d/seda-antigravity"
echo "     sudo systemctl daemon-reload && sudo systemctl enable --now seda-antigravity.service"
