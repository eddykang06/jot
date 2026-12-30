#!/bin/sh
# Compiles and signs the iPhone shortcuts into public/shortcuts with Cherri (https://cherrilang.org).
# Without a Mac, signing goes through the Shortcuty service, which receives these shortcuts. They hold no keys.
set -e
cd "$(dirname "$0")/../shortcuts"
mkdir -p ../public/shortcuts
for f in jot-this jot-a-thought; do
  name=$(sed -n 's/^#define name //p' "$f.cherri")
  cherri "$f.cherri" --signing-server=shortcuty --derive-uuids
  mv "$name.shortcut" "../public/shortcuts/$f.shortcut"
done
