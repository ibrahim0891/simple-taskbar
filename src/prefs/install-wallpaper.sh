#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later

set -euo pipefail

PACK_ID="${1:-}"
DEST_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/backgrounds"
TMP_DIR="$(mktemp -d)"

cleanup() {
    rm -rf "$TMP_DIR"
}
trap cleanup EXIT

if ! command -v git >/dev/null 2>&1; then
    echo "Error: git is required to download wallpapers." >&2
    exit 1
fi

copy_images() {
    local src_dir="$1"
    local dest_dir="$2"
    mkdir -p "$dest_dir"
    find "$src_dir" -not -path '*/.git/*' -type f \( -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.png' -o -iname '*.webp' \) -print0 | \
        while IFS= read -r -d '' img; do
            cp -f "$img" "$dest_dir/"
        done
}

case "$PACK_ID" in
    mactahoe)
        echo "Cloning MacTahoe wallpapers..."
        git clone --depth=1 --filter=blob:none --sparse --progress \
            https://github.com/vinceliuice/MacTahoe-gtk-theme.git "$TMP_DIR/mactahoe" 2>&1
        git -C "$TMP_DIR/mactahoe" sparse-checkout set wallpaper 2>&1
        echo "Installing to $DEST_ROOT/mactahoe ..."
        copy_images "$TMP_DIR/mactahoe/wallpaper" "$DEST_ROOT/mactahoe"
        ;;
    windows11)
        echo "Cloning Windows 11 wallpapers..."
        git clone --depth=1 --progress \
            https://github.com/viridivn/windows11wallpapers.git "$TMP_DIR/windows11" 2>&1
        echo "Installing to $DEST_ROOT/windows11 ..."
        copy_images "$TMP_DIR/windows11" "$DEST_ROOT/windows11"
        ;;
    windows10)
        echo "Cloning Windows 10 wallpapers..."
        git clone --depth=1 --progress \
            https://github.com/thedoggybrad/Windows-10-22H2-Web-Folder.git "$TMP_DIR/windows10" 2>&1
        echo "Installing to $DEST_ROOT/windows10 ..."
        copy_images "$TMP_DIR/windows10/Web/Wallpaper" "$DEST_ROOT/windows10"
        copy_images "$TMP_DIR/windows10/Web/Screen" "$DEST_ROOT/windows10"
        ;;
    ubuntu)
        echo "Cloning Ubuntu Noble Numbat wallpapers..."
        git clone --depth=1 --progress \
            https://github.com/joaoamaral/NobleNumbatWallpapers.git "$TMP_DIR/ubuntu" 2>&1
        echo "Installing to $DEST_ROOT/ubuntu ..."
        copy_images "$TMP_DIR/ubuntu" "$DEST_ROOT/ubuntu"
        ;;
    repo)
        REPO_URL="${2:-}"
        RAW_NAME="${3:-}"
        if [ -z "$REPO_URL" ]; then
            echo "Error: repository URL is required." >&2
            exit 2
        fi
        case "$REPO_URL" in
            https://*|http://*|git@*) ;;
            *)
                echo "Error: unsupported repository URL." >&2
                exit 2
                ;;
        esac
        if [ -z "$RAW_NAME" ]; then
            RAW_NAME=$(basename "${REPO_URL%.git}")
        fi
        SAFE_NAME=$(printf '%s' "$RAW_NAME" | tr -cd 'A-Za-z0-9._-')
        SAFE_NAME="${SAFE_NAME:-custom-repo}"
        echo "Cloning $REPO_URL..."
        git clone --depth=1 --progress "$REPO_URL" "$TMP_DIR/repo" 2>&1
        echo "Installing to $DEST_ROOT/$SAFE_NAME ..."
        copy_images "$TMP_DIR/repo" "$DEST_ROOT/$SAFE_NAME"
        PACK_ID="$SAFE_NAME"
        ;;
    stage-repo)
        REPO_URL="${2:-}"
        STAGING_DIR="${3:-}"
        if [ -z "$REPO_URL" ] || [ -z "$STAGING_DIR" ]; then
            echo "Error: repository URL and staging directory are required." >&2
            exit 2
        fi
        case "$REPO_URL" in
            https://*|http://*|git@*) ;;
            *)
                echo "Error: unsupported repository URL." >&2
                exit 2
                ;;
        esac
        echo "Cloning $REPO_URL..."
        git clone --depth=1 --progress "$REPO_URL" "$TMP_DIR/repo" 2>&1
        echo "Collecting images..."
        copy_images "$TMP_DIR/repo" "$STAGING_DIR"
        exit 0
        ;;
    *)
        echo "Usage: $0 {mactahoe|windows11|windows10|ubuntu|repo <url> [name]|stage-repo <url> <dir>}" >&2
        exit 2
        ;;
esac

echo "Done! Installed $PACK_ID wallpapers to $DEST_ROOT/$PACK_ID."
