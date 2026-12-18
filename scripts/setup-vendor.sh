#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR_DIR="$ROOT_DIR/vendor"

HARFRUST_REPO="https://github.com/harfbuzz/harfrust.git"
HARFRUST_REV="61fa4359c88257179e1791ec8255c407be4af0d3"

mkdir -p "$VENDOR_DIR"

if [ ! -d "$VENDOR_DIR/harfrust/.git" ]; then
  echo "==> Cloning harfrust @ $HARFRUST_REV"
  git init "$VENDOR_DIR/harfrust"
  git -C "$VENDOR_DIR/harfrust" remote add origin "$HARFRUST_REPO"
  git -C "$VENDOR_DIR/harfrust" fetch --depth 1 origin "$HARFRUST_REV"
  git -C "$VENDOR_DIR/harfrust" checkout --detach FETCH_HEAD
else
  echo "==> vendor/harfrust already present ($(git -C "$VENDOR_DIR/harfrust" rev-parse --short HEAD))"
fi
