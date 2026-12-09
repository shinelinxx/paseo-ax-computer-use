#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
PLUGIN_ID="paseo-ax-computer-use"

FORCE_REBUILD=0
INSTALL_SKILL=0
SKIP_SELF_TEST=0
HOST_URL=""

usage() {
  cat <<'EOF'
Usage: ./scripts/install.sh [options]

Options:
  --force-rebuild   Force recompilation of native/ax-helper.swift (ignore cache)
  --install-skill   Symlink SKILL.md to ~/.gemini/config/skills/paseo-ax-computer-use/SKILL.md
  --skip-self-test  Skip running scripts/self-test.mjs at the end
  --host <url>      Pass explicit Paseo daemon endpoint to paseo plugin commands
  -h, --help        Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --force-rebuild)
      FORCE_REBUILD=1
      shift
      ;;
    --install-skill)
      INSTALL_SKILL=1
      shift
      ;;
    --skip-self-test)
      SKIP_SELF_TEST=1
      shift
      ;;
    --host)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "[install] ERROR: --host requires a value" >&2
        exit 1
      fi
      HOST_URL="$2"
      shift 2
      ;;
    --host=*)
      HOST_URL="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[install] ERROR: Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

log() {
  printf '\n[paseo-ax-computer-use] %s\n' "$1"
}

warn() {
  printf '[paseo-ax-computer-use] WARN: %s\n' "$1" >&2
}

fail() {
  printf '[paseo-ax-computer-use] ERROR: %s\n' "$1" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# Step 1: Verify macOS, swiftc, node, npm, paseo
# ---------------------------------------------------------------------------
log "Step 1/7: Checking environment prerequisites..."

if [[ "$(uname -s)" != "Darwin" ]]; then
  fail "paseo-ax-computer-use requires macOS (Darwin)."
fi

if ! command -v swiftc >/dev/null 2>&1; then
  fail "swiftc not found. Install Xcode Command Line Tools first: xcode-select --install"
fi

if ! command -v node >/dev/null 2>&1; then
  fail "node not found. Install Node.js >= 18 first."
fi

if ! command -v npm >/dev/null 2>&1; then
  fail "npm not found. Install Node.js / npm first."
fi

if ! command -v paseo >/dev/null 2>&1; then
  fail "paseo CLI not found in PATH. Install or enable Paseo >= 0.20.0 first."
fi

echo "  OS:     $(sw_vers -productName) $(sw_vers -productVersion) ($(uname -m))"
echo "  Swift:  $(swiftc --version 2>/dev/null | head -n 1)"
echo "  Node:   $(node -v) / npm $(npm -v)"
echo "  Paseo:  $(paseo --version 2>/dev/null || echo 'available')"

# ---------------------------------------------------------------------------
# Step 2: Build native Swift ax-helper binary
# ---------------------------------------------------------------------------
log "Step 2/7: Building native Swift helper (scripts/build-swift.sh)..."

if [[ "${FORCE_REBUILD}" -eq 1 ]]; then
  bash "${PLUGIN_DIR}/scripts/build-swift.sh" --force
else
  bash "${PLUGIN_DIR}/scripts/build-swift.sh"
fi

if [[ ! -x "${PLUGIN_DIR}/bin/ax-helper" ]]; then
  fail "Expected executable binary at ${PLUGIN_DIR}/bin/ax-helper after build."
fi

# ---------------------------------------------------------------------------
# Step 3: Install Node dependencies & run typecheck
# ---------------------------------------------------------------------------
log "Step 3/7: Ensuring npm dependencies and running typecheck..."

NEED_NPM_INSTALL=0
if [[ ! -d "${PLUGIN_DIR}/node_modules" ]]; then
  NEED_NPM_INSTALL=1
elif [[ -f "${PLUGIN_DIR}/package-lock.json" ]]; then
  if [[ ! -f "${PLUGIN_DIR}/node_modules/.package-lock.json" ]] || [[ "${PLUGIN_DIR}/package-lock.json" -nt "${PLUGIN_DIR}/node_modules/.package-lock.json" ]]; then
    NEED_NPM_INSTALL=1
  fi
elif [[ "${PLUGIN_DIR}/package.json" -nt "${PLUGIN_DIR}/node_modules" ]]; then
  NEED_NPM_INSTALL=1
fi

if [[ "${NEED_NPM_INSTALL}" -eq 1 ]]; then
  echo "  Running npm install..."
  (cd "${PLUGIN_DIR}" && npm install)
else
  echo "  node_modules is up to date; skipping npm install."
fi

echo "  Running npm run typecheck..."
(cd "${PLUGIN_DIR}" && npm run typecheck)

# ---------------------------------------------------------------------------
# Step 4: Check ~/.paseo/config.json & register/reload Paseo plugin
# ---------------------------------------------------------------------------
log "Step 4/7: Registering / reloading Paseo plugin (${PLUGIN_ID})..."

PASEO_CONFIG="${HOME}/.paseo/config.json"
if [[ -f "${PASEO_CONFIG}" ]]; then
  PLUGINS_ENABLED="$(node -e '
    const fs = require("fs");
    try {
      const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      process.stdout.write(String(Boolean(cfg.pluginsEnabled)));
    } catch {
      process.stdout.write("parse_error");
    }
  ' "${PASEO_CONFIG}")"
  if [[ "${PLUGINS_ENABLED}" == "false" ]]; then
    warn "~/.paseo/config.json has pluginsEnabled=false. Enable plugins (\"pluginsEnabled\": true) so Paseo loads this plugin."
  elif [[ "${PLUGINS_ENABLED}" == "parse_error" ]]; then
    warn "Could not parse ${PASEO_CONFIG}; continuing."
  else
    echo "  ~/.paseo/config.json: pluginsEnabled=true"
  fi
else
  warn "${PASEO_CONFIG} not found; assuming custom daemon home or remote --host."
fi

paseo_cmd() {
  if [[ -n "${HOST_URL}" ]]; then
    paseo --host "${HOST_URL}" "$@"
  else
    paseo "$@"
  fi
}

PLUGIN_LIST_JSON="$(paseo_cmd plugin ls --json 2>/dev/null || echo '[]')"
IS_INSTALLED="$(node -e '
  const id = process.argv[1];
  try {
    const raw = JSON.parse(process.argv[2]);
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.plugins) ? raw.plugins : []);
    const found = list.some((p) => p && p.id === id);
    process.stdout.write(found ? "1" : "0");
  } catch {
    process.stdout.write("0");
  }
' "${PLUGIN_ID}" "${PLUGIN_LIST_JSON}")"

if [[ "${IS_INSTALLED}" == "1" ]]; then
  echo "  Plugin '${PLUGIN_ID}' already installed; reloading..."
  paseo_cmd plugin reload "${PLUGIN_ID}"
else
  echo "  Installing plugin '${PLUGIN_ID}' from ${PLUGIN_DIR}..."
  paseo_cmd plugin install "${PLUGIN_DIR}" --id "${PLUGIN_ID}"
fi

sleep 1
VERIFY_JSON="$(paseo_cmd plugin ls --json)"
VERIFY_RESULT="$(node -e '
  const id = process.argv[1];
  const raw = JSON.parse(process.argv[2]);
  const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.plugins) ? raw.plugins : []);
  const entry = list.find((p) => p && p.id === id) || null;
  if (!entry) {
    console.log("MISSING");
    process.exit(0);
  }
  const status = entry.status || "unknown";
  const err = entry.error ? String(entry.error) : "";
  console.log(`${status}|${err}`);
' "${PLUGIN_ID}" "${VERIFY_JSON}")"

STATUS_VAL="${VERIFY_RESULT%%|*}"
ERROR_VAL="${VERIFY_RESULT#*|}"
if [[ "${VERIFY_RESULT}" == "MISSING" || "${STATUS_VAL}" != "running" ]]; then
  fail "Plugin '${PLUGIN_ID}' is not running (status=${STATUS_VAL}, error=${ERROR_VAL:-none}). Check: paseo plugin logs ${PLUGIN_ID}"
fi
echo "  Verified Paseo plugin '${PLUGIN_ID}' status: running"

# ---------------------------------------------------------------------------
# Step 5: Optional SKILL.md symlink
# ---------------------------------------------------------------------------
if [[ "${INSTALL_SKILL}" -eq 1 ]]; then
  log "Step 5/7: Symlinking SKILL.md to ~/.gemini/config/skills/${PLUGIN_ID}/SKILL.md..."
  SKILL_TARGET_DIR="${HOME}/.gemini/config/skills/${PLUGIN_ID}"
  mkdir -p "${SKILL_TARGET_DIR}"
  ln -sfn "${PLUGIN_DIR}/SKILL.md" "${SKILL_TARGET_DIR}/SKILL.md"
  echo "  Linked: ${SKILL_TARGET_DIR}/SKILL.md -> ${PLUGIN_DIR}/SKILL.md"
else
  log "Step 5/7: Skipping global skill symlink (pass --install-skill to enable)."
fi

# ---------------------------------------------------------------------------
# Step 6: Print standalone MCP JSON snippet
# ---------------------------------------------------------------------------
log "Step 6/7: Standalone MCP configuration snippet (for Antigravity / Claude Code / Gemini CLI):"
cat <<EOF
{
  "mcpServers": {
    "paseo-ax-computer-use": {
      "command": "node",
      "args": ["${PLUGIN_DIR}/mcp/server.mjs"]
    }
  }
}
EOF

# ---------------------------------------------------------------------------
# Step 7: End-to-end self-test
# ---------------------------------------------------------------------------
if [[ "${SKIP_SELF_TEST}" -eq 1 ]]; then
  log "Step 7/7: Skipped self-test (--skip-self-test). Run manually later:"
  echo "  node \"${PLUGIN_DIR}/scripts/self-test.mjs\""
else
  log "Step 7/7: Running end-to-end real-machine self-test..."
  if [[ -n "${HOST_URL}" ]]; then
    node "${PLUGIN_DIR}/scripts/self-test.mjs" --host "${HOST_URL}"
  else
    node "${PLUGIN_DIR}/scripts/self-test.mjs"
  fi
fi

log "Installation complete."
