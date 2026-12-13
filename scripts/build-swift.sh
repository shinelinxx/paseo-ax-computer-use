#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SRC_FILE="${PLUGIN_DIR}/native/ax-helper.swift"
BIN_DIR="${PLUGIN_DIR}/bin"
LOCAL_BIN="${BIN_DIR}/ax-helper"

CACHE_DIR="${HOME}/.cache/paseo-ax-computer-use"
CACHE_BIN="${CACHE_DIR}/ax-helper"
CACHE_HASH_FILE="${CACHE_DIR}/ax-helper.sha256"

FORCE_REBUILD=0
if [[ "${1:-}" == "--force" ]]; then
  FORCE_REBUILD=1
fi

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[paseo-ax-computer-use] ERROR: ax-helper requires macOS (Darwin)." >&2
  exit 1
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "[paseo-ax-computer-use] ERROR: swiftc not found. Install Xcode Command Line Tools: xcode-select --install" >&2
  exit 1
fi

if [[ ! -f "${SRC_FILE}" ]]; then
  echo "[paseo-ax-computer-use] ERROR: Swift source not found: ${SRC_FILE}" >&2
  exit 1
fi

mkdir -p "${BIN_DIR}" "${CACHE_DIR}"

ARCH="$(uname -m)"
SRC_HASH="$(shasum -a 256 "${SRC_FILE}" | awk '{print $1}')"
SWIFT_VER="$(swiftc --version 2>/dev/null | head -n 1)"
COMPOSITE_HASH="$(printf '%s\n%s\n%s\n' "${SRC_HASH}" "${ARCH}" "${SWIFT_VER}" | shasum -a 256 | awk '{print $1}')"

TMP_BIN="${CACHE_BIN}.tmp.$$"
HASH_TMP="${CACHE_HASH_FILE}.tmp.$$"
LOCAL_TMP="${LOCAL_BIN}.tmp.$$"
trap 'rm -f "${TMP_BIN}" "${HASH_TMP}" "${LOCAL_TMP}"' EXIT

if [[ "${FORCE_REBUILD}" -eq 0 && -x "${CACHE_BIN}" && -f "${CACHE_HASH_FILE}" ]]; then
  EXISTING_HASH="$(cat "${CACHE_HASH_FILE}")"
  if [[ "${EXISTING_HASH}" == "${COMPOSITE_HASH}" ]]; then
    if [[ ! -x "${LOCAL_BIN}" ]] || ! cmp -s "${CACHE_BIN}" "${LOCAL_BIN}"; then
      cp -f "${CACHE_BIN}" "${LOCAL_TMP}"
      chmod 755 "${LOCAL_TMP}"
      mv -f "${LOCAL_TMP}" "${LOCAL_BIN}"
    fi
    echo "[paseo-ax-computer-use] Using cached ax-helper binary (${ARCH}, sha256=${COMPOSITE_HASH:0:12})."
    exit 0
  fi
fi

echo "[paseo-ax-computer-use] Compiling native/ax-helper.swift (${ARCH})..."

swiftc \
  -O \
  -parse-as-library \
  -swift-version 5 \
  "${SRC_FILE}" \
  -framework AppKit \
  -framework ApplicationServices \
  -framework CoreGraphics \
  -framework ScreenCaptureKit \
  -framework ImageIO \
  -framework UniformTypeIdentifiers \
  -o "${TMP_BIN}"

chmod 755 "${TMP_BIN}"
mv -f "${TMP_BIN}" "${CACHE_BIN}"
printf '%s\n' "${COMPOSITE_HASH}" > "${HASH_TMP}"
mv -f "${HASH_TMP}" "${CACHE_HASH_FILE}"

cp -f "${CACHE_BIN}" "${LOCAL_TMP}"
chmod 755 "${LOCAL_TMP}"
mv -f "${LOCAL_TMP}" "${LOCAL_BIN}"

echo "[paseo-ax-computer-use] Built ax-helper successfully:"
echo "  - Cache: ${CACHE_BIN}"
echo "  - Local: ${LOCAL_BIN}"
