# Builds Proton Mail Bridge from Proton's own source for a 64-bit ARM Debian 12: Proton publishes Linux builds for
# Intel and AMD only. `bridge/build.sh` uses it.
ARG GO_IMAGE=golang:1.26-bookworm
FROM ${GO_IMAGE}
ARG ARCH=arm64
ARG CROSS=aarch64-linux-gnu
RUN dpkg --add-architecture ${ARCH} && apt-get update -qq && apt-get install -y -qq --no-install-recommends \
	gcc-${CROSS} g++-${CROSS} pkg-config \
	libsecret-1-dev:${ARCH} libfido2-dev:${ARCH} libcbor-dev:${ARCH} libglib2.0-dev:${ARCH} >/dev/null
ENV GOOS=linux GOARCH=${ARCH} CGO_ENABLED=1 CC=${CROSS}-gcc CXX=${CROSS}-g++ \
	CGO_LDFLAGS="-lfido2 -lcbor -lssl -lcrypto" PKG_CONFIG_PATH=/usr/lib/${CROSS}/pkgconfig
