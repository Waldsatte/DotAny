#!/usr/bin/env bash
# Makes the engines' file of DotAny Academic's typesetting kit (src-tauri/src/kit.rs) for one system, from the engines'
# own releases:
#
#   bash academic/scripts/make-kit.sh <windows|macos> <folder> [downloads]
#
# writes <folder>/academic-engines-<kit>-<system>.tar.xz, holding
#
#   tectonic(.exe)  Tectonic 0.17.0, from its GitHub release
#   typst(.exe)     Typst 0.15.1, from its GitHub release
#   biber(.exe)     biber 2.20, from its SourceForge release; its version has to be the one the bundle's biblatex asks for
#
# and prints the line to put in src-tauri/kit.json for it. Every download is checked against the checksum its maker
# publishes (GitHub's sha256; SourceForge gives md5); a mismatch stops the script. A file already in [downloads] whose
# checksum is right isn't downloaded again; the downloads are kept there.
#
# The kit's other file, academic-packages-<bundle>.tar.xz, is the same for every system: texmf/ (newer Chinese
# bibliography styles, biblatex-gb7714-2015 and gbt7714, found before the bundle) and packages/ (the packages the papers
# people write most use, laid out as Tectonic's cache for the bundle in src-tauri/src/app.rs, BUNDLE). The kit's files
# are put under the address kit.json names; once there, a file is never changed: a new one gets a new name.
#
# The archive is made the same way each time (names in order, one owner, one date, every program executable, which a
# Windows disk doesn't record), so the same downloads make the same file with the same xz.
set -euo pipefail

KIT=1
PLATFORM="${1:?say windows or macos}"
OUT="${2:?say the folder to write to}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
DL="${3:-$TMP/downloads}"
mkdir -p "$DL"

get() { # url file
  curl --fail --location --silent --show-error --retry 5 --retry-delay 10 --retry-all-errors -o "$2" "$1"
}
sum() { # algorithm file
  if command -v "${1}sum" >/dev/null; then "${1}sum" "$2" | cut -d' ' -f1; else shasum -a "${1#sha}" "$2" | cut -d' ' -f1; fi
}
digest() { # algorithm file
  if [ "$1" = md5 ]; then
    if command -v md5sum >/dev/null; then md5sum "$2" | cut -d' ' -f1; else md5 -q "$2"; fi
  else
    sum "$1" "$2"
  fi
}
check() { # algorithm expected file
  local got
  got="$(digest "$1" "$3")"
  if [ "$got" != "$2" ]; then
    echo "$(basename "$3"): $1 is $got, expected $2" >&2
    exit 1
  fi
}
unpack() { # archive folder
  mkdir -p "$2"
  case "$1" in
    *.zip) unzip -q "$1" -d "$2" ;;
    *.tar.gz) tar -xzf "$1" -C "$2" ;;
    *.tar.xz) tar -xJf "$1" -C "$2" ;;
  esac
}
# the one program of that name in an unpacked archive, wherever the archive keeps it
take() { # folder name
  local found
  found="$(find "$1" -type f -name "$2" | head -n 1)"
  [ -n "$found" ] || { echo "no $2 in the download" >&2; exit 1; }
  cp "$found" "$TMP/kit/$2"
  chmod 755 "$TMP/kit/$2"
}

TECTONIC=https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0
TYPST=https://github.com/typst/typst/releases/download/v0.15.1
BIBER=https://downloads.sourceforge.net/project/biblatex-biber/biblatex-biber/2.20/binaries

case "$PLATFORM" in
  windows)
    EXE=.exe
    TECTONIC_FILE=tectonic-0.17.0-x86_64-pc-windows-msvc.zip
    TECTONIC_SHA256=f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f
    TYPST_FILE=typst-x86_64-pc-windows-msvc.zip
    TYPST_SHA256=19ce3551153c2fe7ee9fa2f95208310c8f4d3209fedb699e0333faf8913f6736
    BIBER_FILE=Windows/biber-MSWIN64.zip
    BIBER_MD5=f126f510748aa015e467db3366fbd7a2
    ;;
  macos)
    # Apple silicon, as the Mac's DotAny is; biber is released for the Mac as one program for both kinds of processor.
    # Each is signed by its maker as Apple silicon asks of every program; the kit keeps them as they are
    EXE=
    TECTONIC_FILE=tectonic-0.17.0-aarch64-apple-darwin.tar.gz
    TECTONIC_SHA256=a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667
    TYPST_FILE=typst-aarch64-apple-darwin.tar.xz
    TYPST_SHA256=48f62ed034aa3a7978309579ac6ca00045e2ef0da73114e8af27cfd8e74dc05a
    BIBER_FILE=MacOS/biber-darwin_universal.tar.gz
    BIBER_MD5=fa5c3143936822e9350983930898c34f
    ;;
  *)
    echo "say windows or macos" >&2
    exit 2
    ;;
esac

mkdir -p "$OUT" "$TMP/kit"

# a download kept from before is taken when its checksum is right
fetch() { # url name algorithm expected
  if [ -f "$DL/$2" ] && [ "$(digest "$3" "$DL/$2")" = "$4" ]; then
    return
  fi
  get "$1" "$DL/$2"
  check "$3" "$4" "$DL/$2"
}

fetch "$TECTONIC/$TECTONIC_FILE" "$TECTONIC_FILE" sha256 "$TECTONIC_SHA256"
unpack "$DL/$TECTONIC_FILE" "$TMP/tectonic"
take "$TMP/tectonic" "tectonic$EXE"

fetch "$TYPST/$TYPST_FILE" "$TYPST_FILE" sha256 "$TYPST_SHA256"
unpack "$DL/$TYPST_FILE" "$TMP/typst"
take "$TMP/typst" "typst$EXE"

BIBER_NAME="$(basename "$BIBER_FILE")"
fetch "$BIBER/$BIBER_FILE" "$BIBER_NAME" md5 "$BIBER_MD5"
unpack "$DL/$BIBER_NAME" "$TMP/biber"
take "$TMP/biber" "biber$EXE"

NAME="academic-engines-$KIT-$PLATFORM.tar.xz"
( cd "$TMP/kit" && tar --sort=name --owner=0 --group=0 --numeric-owner --mode=755 --mtime=2025-03-08T00:00:00Z --format=gnu -cf - * ) |
  xz -9e -T1 >"$OUT/$NAME"
SIZE="$(wc -c <"$OUT/$NAME" | tr -d ' ')"
echo "{ \"name\": \"$NAME\", \"size\": $SIZE, \"sha256\": \"$(sum sha256 "$OUT/$NAME")\" }"
