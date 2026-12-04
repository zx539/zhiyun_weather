#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
glib-compile-schemas --strict --dry-run schemas
for source in extension.js prefs.js lib/*.js lib/*.mjs tests/*.mjs tests/*.js scripts/*.mjs; do
    node --check "$source"
done
for script in scripts/*.sh; do
    bash -n "$script"
done
npm test
glib-compile-schemas --strict schemas
GSETTINGS_BACKEND=memory gjs -m tests/gjs-smoke.mjs
GSETTINGS_BACKEND=memory gjs -m tests/gjs-service.mjs
gjs -m tests/gjs-credentials.mjs
gjs -m tests/gjs-weather-client.mjs
gjs -m tests/gjs-artwork.mjs
# GNOME Shell installs its private typelibs in versioned Mutter directories.
mutter_typelib_dir=$(find /usr/lib64 -maxdepth 2 -type f -name 'Clutter-*.typelib' -printf '%h\n' -quit)
shell_gi_path="/usr/lib64/gnome-shell${mutter_typelib_dir:+:$mutter_typelib_dir}${GI_TYPELIB_PATH:+:$GI_TYPELIB_PATH}"
shell_library_path="/usr/lib64/gnome-shell${mutter_typelib_dir:+:$mutter_typelib_dir}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
GI_TYPELIB_PATH="$shell_gi_path" LD_LIBRARY_PATH="$shell_library_path" \
    gjs -m tests/gjs-interfaces.mjs
