#!/bin/bash
# Builds a temporary Debian image, then exercises isolation on loopback only.
set -Eeuo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
binary=$(realpath -e -- "${1:?Pass an absolute path to the production Linux binary built for the Docker host}")
[[ -f $binary && -x $binary ]] || { echo 'Expected a compiled Linux binary.' >&2; exit 2; }
command -v docker >/dev/null || { echo 'A local Docker Engine is required for this real sshd test.' >&2; exit 1; }
# No remote daemon: bind mounts must name the same filesystem, not a third-party computer.
endpoint=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null)}
[[ $endpoint == unix://* ]] || { echo 'Refusing nonlocal Docker context.' >&2; exit 1; }
image="aag-sshd-test-$$-$RANDOM"
trap 'docker image rm "$image" >/dev/null 2>&1 || :' EXIT
docker build -t "$image" - <<'IMAGE'
FROM debian:trixie-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server openssh-client passwd procps util-linux python3 openssl ca-certificates sudo && rm -rf /var/lib/apt/lists/* && echo 'ephemeral-aag-test' > /AAG_DISPOSABLE_TEST_IMAGE
IMAGE
docker run --rm --network none --hostname aag-sshd-fixture --tmpfs /run:rw,nosuid,nodev,mode=755 \
  --mount "type=bind,source=$root/install,target=/test/install,readonly" \
  --mount "type=bind,source=$root/scripts/sshd-test-inside.sh,target=/test/run,readonly" \
  --mount "type=bind,source=$binary,target=/test/aag,readonly" \
  "$image" /bin/bash /test/run
