#!/bin/sh
# Run from the Hub candidate repository root. Input must be the separately checked-out, reviewed Host source.
set -eu
test "$#" = 1 || { echo 'usage: sh hub/v2/interop/go-host-smoke.sh /absolute/host/internal/hub' >&2; exit 2; }
case "$1" in /*) ;; *) echo 'absolute Host source path required' >&2; exit 2;; esac
root=$(pwd); tmp=$(mktemp -d); chmod 700 "$tmp"; srv=''
cleanup(){ if [ -n "$srv" ]; then kill "$srv" 2>/dev/null || true; wait "$srv" 2>/dev/null || true; fi; rm -rf -- "$tmp"; }
trap cleanup EXIT
trap 'exit 1' INT TERM
cp "$1/client.go" "$1/outcome.go" "$tmp"/
cp hub/v2/interop/live-host_test.go.txt "$tmp/live_test.go"
node hub/v2/interop/serve.mjs --state "$tmp/state" >"$tmp/server.log" 2>&1 & srv=$!
n=0; while [ ! -f "$tmp/state/ready.json" ]; do n=$((n+1)); [ "$n" -lt 150 ] && kill -0 "$srv" 2>/dev/null || { echo 'loopback Hub did not become ready' >&2; exit 1; }; sleep .1; done
(cd "$tmp" && AAG_WIRE_STATE="$tmp/state" AAG_WIRE_REPO="$root" GOCACHE="$tmp/cache" GO111MODULE=off GOTOOLCHAIN=local GOPROXY=off "${GO:-go}" test -v -run '^TestRealHostWire$' client.go outcome.go live_test.go)
