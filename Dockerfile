# videodownloadbot-warp (Tugport target `warp`): Cloudflare WARP as an HTTP proxy on :25345 that the bot sends
# YouTube through (WARP_PROXY, #415). wireproxy runs the WireGuard tunnel in userspace (no NET_ADMIN); its config,
# a wgcf profile plus `[http] BindAddress = 0.0.0.0:25345`, is the service's file mount /wireproxy.conf.
# wireproxy built from source: v1.1.3 is upstream's latest release, and its prebuilt binary carries Go 1.26.5 and
# x/net and x/crypto versions with known CVEs (#913). The module and the bumped x/ versions (x/sys follows) are
# pinned and checked against sum.golang.org.
FROM golang:1.27.4-trixie@sha256:0265811751813d84b20ece57dc7af6c2f9832595c5e8dc3d138f05aca9f9bf28 AS wireproxy
RUN go mod download github.com/windtf/wireproxy@v1.1.3 \
  && cp -r "$(go env GOMODCACHE)/github.com/windtf/wireproxy@v1.1.3" /src && chmod -R u+w /src
WORKDIR /src
RUN go get golang.org/x/net@v0.63.0 golang.org/x/crypto@v0.59.0 \
  && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=v1.1.3" -o /wireproxy ./cmd/wireproxy

FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS warp
# Debian's updates newer than the base image (openssl, zlib1g, libzstd1, ...), not a list that needs a new package for
# each DSA: a later one only needs a no-cache build (#1421). upgrade keeps back an update that needs a new package
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
COPY --from=wireproxy /wireproxy /usr/local/bin/wireproxy
CMD ["wireproxy", "-s", "-c", "/wireproxy.conf"]
# Healthy while Cloudflare's trace, fetched through the proxy from an IPv6 literal (so wireproxy can't pick IPv4), says
# WARP carried it (warp=on, or warp=plus with a WARP+ key): the bot sends YouTube to WARP over IPv6 alone (#1132), and
# a dead tunnel or IPv6 path otherwise shows only as hanging YouTube jobs and the keepalive's DM blaming the cookies.
# Docker waits 5 s before each check (counted from the container's start, then from the end of the last check) while
# the container is in its first 30 s and no check has passed yet, and 30 s otherwise. Until a check passes, it doesn't
# count failures of checks started in those 30 s. Three counted failures in a row make the container unhealthy. A dead
# tunnel's check hangs until its fetch gives up after 10 s, so its checks start about 5, 20, 60, 100 and 140 s in: the
# first two don't count, and the fifth turns the container unhealthy when it fails about 150 s in, within the 180 s
# Tugport gives a deploy to get healthy. Tugport rolls back a deploy that doesn't, but neither restarts nor alerts on a
# replica that turns unhealthy later (#1139; Tugport follow-up #1146).
HEALTHCHECK --start-period=30s CMD ["bun", "-e", "const r = await fetch('https://[2606:4700:4700::1111]/cdn-cgi/trace', { proxy: 'http://127.0.0.1:25345', signal: AbortSignal.timeout(10000) }); const t = await r.text(); console.log(t); process.exit(/^warp=(on|plus)$/m.test(t) ? 0 : 1)"]

FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18
# Upgraded like the warp stage; ffmpeg installs at its newest, and a no-cache build refreshes both (#1421)
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
# yt-dlp solves YouTube's JS challenges on Deno, its default runtime, not on the bot's Bun, which it has deprecated
# (bot.ts JS_RUNTIME, #1299). The plain version tag lets Renovate bump it (its versioning can't read bin-2.9.8).
# yt-dlp fails a solve when Deno exits non-zero or writes anything to stderr, so a Deno that doesn't start, or warns
# about a flag of those yt-dlp's deno.py runs it with (nightly 2026.12.02), fails the build rather than lose every
# YouTube format.
COPY --from=denoland/deno:2.9.8@sha256:a0d88a7fcbd44f062cba2748e19df67d30290ad12aa203c7c1e0b12462c483f0 /usr/bin/deno /usr/local/bin/deno
RUN out=$(echo 'console.log(1)' | deno run --ext=js --no-code-cache --no-prompt --no-remote --no-lock --node-modules-dir=none --no-config --no-npm --cached-only - 2>&1) && [ "$out" = 1 ]
# The newest nightly when the image is built, not a pinned one: the bot updates yt-dlp to the newest nightly before
# it starts polling and then daily, but when that first update fails (GitHub's API limit, #416) it polls on the
# image's yt-dlp until a retry works (about an hour, a day if none does), and a pin falls behind YouTube's player
# (2026.10.23's solver failed on it by 2026-12-02, #1310). Every build asks GitHub for it: once BuildKit holds a
# download, only for the ETag (HEAD requests), keeping this layer until a new nightly is out. A build that can't reach
# GitHub fails, and the running container stays. Run once here, so a download that doesn't run (an error page) fails
# the build.
ADD --chmod=755 https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp_linux /usr/local/bin/yt-dlp
RUN ["yt-dlp", "--version"]
WORKDIR /app
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --production --frozen-lockfile
COPY *.ts ./
ENV DATA_DIR=/data
CMD ["bun", "bot.ts"]
