# 在仓库根目录构建。四个服务复用同一镜像，各自的入口、权限和卷由 Compose 指定。
FROM --platform=$BUILDPLATFORM oven/bun:1.3 AS web
WORKDIR /web
COPY web/package.json web/bun.lock ./
COPY web/patches ./patches
RUN bun install --frozen-lockfile
COPY web/ ./
ARG VITE_API_BASE_URL=/api/v1
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
# 发布前 quality 已单独跑过 bun run typecheck，避免与 Go、Agent 并行构建时重复占用内存。
RUN bun run vite build && test -s dist/index.html

FROM --platform=$BUILDPLATFORM node:22-alpine AS agent-build
WORKDIR /agent
COPY agent/package.json agent/package-lock.json ./
RUN npm ci
COPY agent/tsconfig.json agent/tsconfig.build.json ./
COPY agent/src ./src
RUN npm run build && test -f dist/serve.js && test -f dist/backup-cli.js

# 生产依赖必须匹配目标平台，不能复用构建主机的 node_modules。
FROM node:22-alpine AS agent-deps
WORKDIR /agent
COPY agent/package.json agent/package-lock.json ./
RUN npm ci --omit=dev

FROM --platform=$BUILDPLATFORM golang:1.27-bookworm AS build
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
ARG TARGETOS
ARG TARGETARCH
ENV CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH
RUN --mount=type=cache,target=/root/.cache/go-build \
    go build -trimpath -ldflags "-s -w" -o /out/updater ./cmd/updater
COPY --from=web /web/dist ./internal/webui/dist
ARG VERSION=dev
ARG COMMIT=unknown
ARG BUILDTIME=unknown
RUN --mount=type=cache,target=/root/.cache/go-build \
    go build -tags webui -trimpath -ldflags "-s -w -X video-canvas/pkg/version.Version=${VERSION} -X video-canvas/pkg/version.GitCommit=${COMMIT} -X video-canvas/pkg/version.BuildTime=${BUILDTIME}" \
    -o /out/server ./cmd/server

FROM docker:27-cli AS docker-cli
FROM alpine:3.22
WORKDIR /app
# 保持原有 app 用户及命名卷属主。中文烧录使用 Noto CJK，升级脚本需要 Compose 和 GNU 工具。
RUN apk add --no-cache ca-certificates ffmpeg font-noto-cjk libstdc++ bash curl coreutils \
    && addgroup -S app && adduser -S -G app app \
    && mkdir -p /app/data/assets /app/logs /run/plugin-runner /data \
    && chown -R app:app /app/data /app/logs /run/plugin-runner /data
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=agent-deps /usr/local/bin/node /usr/local/bin/node
COPY --from=agent-deps /agent/node_modules ./node_modules
COPY --from=agent-deps /agent/package.json ./
COPY --from=agent-build /agent/dist ./dist
COPY --from=build /out/updater /out/server ./
COPY backend/configs/config.yaml ./configs/config.yaml
COPY --chmod=755 scripts/update.sh ./update.sh
ENV NODE_ENV=production
USER app:app
EXPOSE 8080
ENTRYPOINT ["/app/server", "-c", "/app/configs/config.yaml"]
