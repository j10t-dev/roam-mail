#!/bin/bash
# Builds Proton Mail Bridge for the computer Roam runs on. Run it on a faster one, with Docker.
# Usage: bridge/build.sh <version, like v3.27.3> <folder for the result>
set -euo pipefail
version=$1
out=$(mkdir -p "$2" && cd "$2" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
source=$(mktemp -d)
trap 'docker run --rm -v "$source:/source" proton-bridge-build rm -rf /source/bridge; rm -rf "$source"' EXIT

docker build -q -t proton-bridge-build ${BUILD_ARGS:-} - < "$here/Dockerfile" >/dev/null
git -c advice.detachedHead=false clone -q --depth 1 --branch "$version" https://github.com/ProtonMail/proton-bridge.git "$source/bridge"
revision=$(git -C "$source/bridge" rev-parse --short=10 HEAD)
constants=github.com/ProtonMail/proton-bridge/v3/internal/constants
docker run --rm -v "$source/bridge:/source" -v "$out:/out" -v proton-bridge-cache:/root/.cache -v proton-bridge-go:/go/pkg \
	-w /source proton-bridge-build bash -c "
	(cd utils && ./credits.sh bridge)
	go build -buildvcs=false ${BUILD_TAGS:+-tags $BUILD_TAGS} -o /out/bridge -ldflags \"-X $constants.Version=${version#v}+git \
		-X $constants.Revision=$revision -X $constants.Tag=$version -X '$constants.FullAppName=Proton Mail Bridge'\" ./cmd/Desktop-Bridge/
	chown $(id -u):$(id -g) /out/bridge"
echo "Built Proton Mail Bridge $version ($revision): $out/bridge"
