#!/usr/bin/env bash
set -euo pipefail

# Astro <-> Hermes Agent Skills installer (runs as current user, no sudo)

BASE_URL=""
COLLECTION_ID=""
AGENT_SLUG="default"
HERMES_HOME_ARG=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url)
      BASE_URL="${2:-}"
      shift 2
      ;;
    --collection)
      COLLECTION_ID="${2:-}"
      shift 2
      ;;
    --agent)
      AGENT_SLUG="${2:-}"
      shift 2
      ;;
    --hermes-home)
      HERMES_HOME_ARG="${2:-}"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$BASE_URL" || -z "$COLLECTION_ID" ]]; then
  echo "Usage: install.sh --url <astro_base_url> --collection <collection_id> [--agent <slug>] [--hermes-home <path>]" >&2
  exit 1
fi

# Agent slugs use the skill-name rules (lowercase letters, digits, single hyphens).
if [[ ${#AGENT_SLUG} -gt 64 || ! "$AGENT_SLUG" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ || "$AGENT_SLUG" =~ ^[0-9]+$ ]]; then
  echo "Invalid --agent slug: use 1-64 lowercase letters, digits, and single hyphens (not all digits)." >&2
  exit 1
fi

BASE_URL="${BASE_URL%/}"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Error: python3 is required." >&2
  exit 1
fi
if ! command -v curl >/dev/null 2>&1; then
  echo "Error: curl is required." >&2
  exit 1
fi

ASTRO_DIR="${HOME}/.astro-skills"
BIN_DIR="${ASTRO_DIR}/bin"
BACKUP_DIR="${ASTRO_DIR}/backups"
CONFIG_FILE="${ASTRO_DIR}/config.json"
SYNC_SCRIPT="${BIN_DIR}/astro_skills_sync.py"

mkdir -p "$BIN_DIR" "$BACKUP_DIR"
chmod 700 "$ASTRO_DIR" "$BIN_DIR" "$BACKUP_DIR"

echo "Downloading Astro Skills sync utility from ${BASE_URL}..."
TMP_SCRIPT="$(mktemp "${BIN_DIR}/astro_skills_sync.py.XXXXXX")"
if ! curl -fsSL "${BASE_URL}/api/agent-skills/hermes/astro_skills_sync.py" -o "$TMP_SCRIPT"; then
  rm -f "$TMP_SCRIPT"
  echo "Error: Failed to download sync utility from ${BASE_URL}." >&2
  exit 1
fi
chmod 700 "$TMP_SCRIPT"
mv -f "$TMP_SCRIPT" "$SYNC_SCRIPT"

# Check if Astro API key authentication is enabled
AUTH_ENABLED="$(python3 - "$BASE_URL" <<'PYEOF'
import json, sys, urllib.request
url = sys.argv[1].rstrip("/") + "/api/auth/status"
try:
    with urllib.request.urlopen(url, timeout=15) as r:
        data = json.loads(r.read().decode("utf-8"))
        print("1" if data.get("enabled") else "0")
except Exception as e:
    print(f"ERR:{e}", file=sys.stderr)
    sys.exit(1)
PYEOF
)"

API_KEY=""
if [[ "$AUTH_ENABLED" == "1" ]]; then
  # Reuse existing saved key if valid for this URL
  if [[ -f "$CONFIG_FILE" ]]; then
    API_KEY="$(python3 - "$CONFIG_FILE" "$BASE_URL" <<'PYEOF'
import json, sys, urllib.request
try:
    cfg = json.loads(open(sys.argv[1], "r", encoding="utf-8").read())
    key = cfg.get("api_key", "")
    if key and cfg.get("base_url", "").rstrip("/") == sys.argv[2].rstrip("/"):
        req = urllib.request.Request(
            sys.argv[2].rstrip("/") + "/api/auth/login",
            data=json.dumps({"value": key}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as r:
            if r.status == 200:
                print(key)
except Exception:
    pass
PYEOF
)"
  fi

  if [[ -z "$API_KEY" ]]; then
    echo "This Astro instance requires an API key."
    if [[ ! -r /dev/tty ]]; then
      echo "Error: Interactive terminal (/dev/tty) required to enter API key." >&2
      exit 1
    fi
    for _attempt in 1 2 3; do
      printf "Enter Astro API key: " > /dev/tty
      IFS= read -rs API_KEY < /dev/tty
      printf "\n" > /dev/tty
      if python3 - "$BASE_URL" "$API_KEY" <<'PYEOF'
import json, sys, urllib.request
req = urllib.request.Request(
    sys.argv[1].rstrip("/") + "/api/auth/login",
    data=json.dumps({"value": sys.argv[2]}).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=15) as r:
        sys.exit(0 if r.status == 200 else 1)
except Exception:
    sys.exit(1)
PYEOF
      then
        break
      fi
      echo "Invalid API key. Please try again." >&2
      API_KEY=""
    done
    if [[ -z "$API_KEY" ]]; then
      echo "Error: Authentication failed." >&2
      exit 1
    fi
  fi
fi

# Detect active Hermes home (default ~/.hermes)
DEFAULT_HERMES_HOME="${HERMES_HOME_ARG:-${HERMES_HOME:-${HOME}/.hermes}}"
HERMES_HOME_FINAL="$DEFAULT_HERMES_HOME"

if [[ -z "$HERMES_HOME_ARG" && -r /dev/tty ]]; then
  echo ""
  echo "Detected Hermes profile home: ${DEFAULT_HERMES_HOME}"
  echo "Resolved skills directory:    ${DEFAULT_HERMES_HOME}/skills"
  printf "Press Enter to use this profile, or enter a different Hermes home path: " > /dev/tty
  IFS= read -r USER_HERMES_HOME < /dev/tty || USER_HERMES_HOME=""
  if [[ -n "$USER_HERMES_HOME" ]]; then
    HERMES_HOME_FINAL="${USER_HERMES_HOME/#\~/$HOME}"
  fi
fi

SKILLS_DIR="${HERMES_HOME_FINAL%/}/skills"
mkdir -p "$SKILLS_DIR"

# Save configuration securely (chmod 600)
python3 - "$CONFIG_FILE" "$BASE_URL" "$COLLECTION_ID" "$HERMES_HOME_FINAL" "$SKILLS_DIR" "$API_KEY" "$AGENT_SLUG" <<'PYEOF'
import json, os, sys
cfg_path, base_url, coll_id, hermes_home, skills_dir, api_key, agent = sys.argv[1:8]
existing = {}
if os.path.exists(cfg_path):
    try:
        existing = json.loads(open(cfg_path, "r", encoding="utf-8").read())
    except Exception:
        existing = {}
existing["base_url"] = base_url.rstrip("/")
existing["collection_id"] = int(coll_id)
existing["agent"] = agent
existing["hermes_home"] = os.path.abspath(os.path.expanduser(hermes_home))
existing["skills_dir"] = os.path.abspath(os.path.expanduser(skills_dir))
if api_key:
    existing["api_key"] = api_key
elif "api_key" in existing and not api_key:
    existing.pop("api_key", None)
existing.setdefault("extra_dirs", [])

tmp = cfg_path + ".tmp"
fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f:
    json.dump(existing, f, indent=2)
os.replace(tmp, cfg_path)
os.chmod(cfg_path, 0o600)
PYEOF

# Run first-run preview, confirmation, and initial two-way sync
python3 "$SYNC_SCRIPT" init

# Install/update systemd user service and 60-second timer (idempotent, no duplicates)
SYSTEMD_DIR="${HOME}/.config/systemd/user"
SERVICE_FILE="${SYSTEMD_DIR}/astro-skills-sync.service"
TIMER_FILE="${SYSTEMD_DIR}/astro-skills-sync.timer"
mkdir -p "$SYSTEMD_DIR"

cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=Sync Hermes skills with Astro Agent Skills registry
After=network-online.target

[Service]
Type=oneshot
ExecStart=$(command -v python3) ${SYNC_SCRIPT} sync
EOF

cat > "$TIMER_FILE" <<EOF
[Unit]
Description=Run Astro Agent Skills sync every 60 seconds

[Timer]
OnBootSec=60s
OnUnitActiveSec=60s
Unit=astro-skills-sync.service
Persistent=true

[Install]
WantedBy=timers.target
EOF

echo ""
if command -v systemctl >/dev/null 2>&1 && systemctl --user daemon-reload >/dev/null 2>&1; then
  systemctl --user enable --now astro-skills-sync.timer >/dev/null 2>&1 || true
  echo "Systemd user timer enabled (runs every 60 seconds): astro-skills-sync.timer"
else
  echo "Note: systemd user bus is not active in this session."
  echo "Unit files were written to ${SYSTEMD_DIR}."
  echo "When systemd --user is available, run:"
  echo "  systemctl --user daemon-reload && systemctl --user enable --now astro-skills-sync.timer"
fi

echo ""
echo "Setup complete! To run a manual sync anytime:"
echo "  python3 ${SYNC_SCRIPT} sync"
