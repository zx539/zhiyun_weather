#!/usr/bin/env bash
# Uses only dummy credentials, a separate bus and temporary keyring files.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
if [[ "${1:-}" != --isolated ]]; then
    keyring_root=$(mktemp -d /tmp/zhiyun-keyring-XXXXXX)
    trap 'rm -rf -- "$keyring_root"' EXIT
    export XDG_RUNTIME_DIR="$keyring_root/runtime" XDG_DATA_HOME="$keyring_root/data"
    export XDG_CONFIG_HOME="$keyring_root/config" XDG_CACHE_HOME="$keyring_root/cache"
    export GIO_USE_VFS=local
    mkdir -m 700 -p "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
    timeout 30s dbus-run-session -- bash "$0" --isolated "$keyring_root"
    exit
fi
keyring_root=$2
[[ "$keyring_root" == /tmp/zhiyun-keyring-* && "$XDG_DATA_HOME" == "$keyring_root/data" ]]
unset GNOME_KEYRING_CONTROL CREDENTIALS_DIRECTORY
if command -v oo7-daemon >/dev/null; then
    oo7=$(command -v oo7-daemon)
elif [[ -x /usr/libexec/oo7-daemon ]]; then
    oo7=/usr/libexec/oo7-daemon
else
    command -v gnome-keyring-daemon >/dev/null || {
        echo '需要 oo7-daemon 或 gnome-keyring-daemon。' >&2
        exit 1
    }
    oo7=
fi
keyring_pid=
stop_keyring() {
    if [[ -n "$keyring_pid" ]]; then
        kill "$keyring_pid" 2>/dev/null || true
        wait "$keyring_pid" || true
        keyring_pid=
    fi
}
trap stop_keyring EXIT
start_keyring() {
    local unlock=${1:-}
    if [[ -n "$oo7" ]]; then
        local args=()
        [[ "$unlock" != --unlock ]] || args+=(--login)
        "$oo7" "${args[@]}" >"$keyring_root/daemon.log" 2>&1 <<< 'dummy-keyring-password' &
    else
        gnome-keyring-daemon --foreground --components=secrets \
            --control-directory="$keyring_root/control" "$@" \
            >"$keyring_root/daemon.log" 2>&1 <<< 'dummy-keyring-password' &
    fi
    keyring_pid=$!
    for attempt in {1..50}; do
        if gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
            --method org.freedesktop.DBus.NameHasOwner org.freedesktop.secrets | rg -q true; then
            return
        fi
        sleep 0.1
    done
    cat "$keyring_root/daemon.log"
    return 1
}
start_keyring --unlock
gjs -m tests/gjs-keyring.mjs store
gjs -m tests/gjs-keyring.mjs enable-automatic
stop_keyring
start_keyring
gjs -m tests/gjs-keyring.mjs locked
stop_keyring
start_keyring --unlock
gjs -m tests/gjs-keyring.mjs restored
