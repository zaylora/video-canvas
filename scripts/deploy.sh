#!/usr/bin/env bash
# 一键部署（Linux / macOS），无需克隆仓库：
#   curl -fsSL https://raw.githubusercontent.com/zaylora/video-canvas/master/scripts/deploy.sh | bash
# 可选参数：bash -s -- --dir PATH --port 8080 --origin https://canvas.example.com --tag 0.1.6
set -euo pipefail

REPO="zaylora/video-canvas"
RAW="https://raw.githubusercontent.com/$REPO"
DIR="$PWD/video-canvas"
ORIGIN=""
TAG=""
PORT="38080"

while [ $# -gt 0 ]; do
  case "$1" in
    --dir)    DIR="${2:?--dir 需要参数}"; shift 2 ;;
    --origin) ORIGIN="${2:?--origin 需要参数}"; shift 2 ;;
    --tag)    TAG="${2:?--tag 需要参数}"; shift 2 ;;
    --port)   PORT="${2:?--port 需要参数}"; shift 2 ;;
    -h|--help)
      echo "用法：deploy.sh [--dir 部署目录] [--port Web端口] [--origin 访问地址] [--tag 镜像版本]"
      echo "默认：目录 ./video-canvas，端口 38080，访问地址 http://localhost:<端口>，新部署默认使用最新正式版；重新部署沿用原版本，切换版本请用最新版 update.sh。镜像为私有时先 docker login ghcr.io"
      exit 0 ;;
    *) echo "[错误] 不支持的参数：$1" >&2; exit 2 ;;
  esac
done

[ -n "$ORIGIN" ] || ORIGIN="http://localhost:$PORT"

command -v curl >/dev/null 2>&1 || { echo "[错误] 需要 curl。" >&2; exit 1; }
command -v docker >/dev/null 2>&1 || { echo "[错误] 未找到 Docker，请先安装。" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "[错误] 需要 Docker Compose v2。" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "[错误] Docker daemon 未运行。" >&2; exit 1; }

rand() { openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

# 重新安装已有部署时，不能用新版 Compose 覆盖旧版固定标签的服务定义。
# 例如旧版只有 video-canvas-backend 等镜像，直接套用统一镜像的 Compose 会拉取失败。
reuse_compose=false
pinned=""
if [ -f "$DIR/.env" ]; then
  pinned="$(sed -n 's/^IMAGE_TAG=//p' "$DIR/.env" | tail -n 1 | tr -d "\r\"'")"
  if [ -f "$DIR/docker-compose.yml" ]; then
    reuse_compose=true
    pinned="${pinned:-latest}"
  fi
  if [ -n "$pinned" ]; then
    if [ -n "${IMAGE_TAG:-}" ] && [ "$IMAGE_TAG" != "$pinned" ]; then
      echo "[错误] 环境变量 IMAGE_TAG 与部署目录版本 $pinned 不一致，现有配置未修改。" >&2
      exit 1
    fi
    if [ -n "$TAG" ] && [ "${TAG#v}" != "${pinned#v}" ]; then
      echo "[错误] 部署目录已使用 $pinned，切换版本请使用最新版 update.sh --tag $TAG。现有配置未修改。" >&2
      exit 1
    fi
    TAG="$pinned"
  fi
fi

# 默认部署最新的正式版本，并把具体版本号写进 .env：用 latest 时 update.sh 无法确认版本，失败也无法回退
if [ -z "$TAG" ]; then
  TAG="$(curl -fsSL --max-time 15 -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/releases/latest" \
    | grep -m1 '"tag_name"' | sed -E 's/.*"tag_name"[[:space:]]*:[[:space:]]*"v?([^"]+)".*/\1/' || true)"
  [ -n "$TAG" ] || { echo "[错误] 无法从 GitHub 获取最新版本号，请用 --tag 指定，如 --tag 0.4.0" >&2; exit 1; }
fi
TAG="${TAG#v}"
# Compose 对 shell 变量的优先级高于 .env，避免覆盖 --tag 选定的版本。
unset IMAGE_TAG
REF="v$TAG"
[ "$TAG" = "latest" ] && REF="master"

mkdir -p "$DIR"
cd "$DIR"

echo "==> 部署目录：$DIR，版本：$TAG"
# compose 文件在仓库根目录；取与镜像同一版本的那份
if [ "$reuse_compose" = true ]; then
  echo "==> 沿用已有 docker-compose.yml，升级请使用最新版 update.sh"
else
  curl -fsSL "$RAW/$REF/docker-compose.yml" -o docker-compose.yml
fi
curl -fsSL "$RAW/master/scripts/update.sh" -o update.sh && chmod +x update.sh || echo "[提示] 未能下载 update.sh，已跳过。" >&2

if [ -f .env ]; then
  echo "==> 沿用已有 .env（不重新生成密钥）"
  # 只预配了密钥、尚无部署文件时，把本次选择的版本写入，不能让 Compose 回落到 latest。
  if [ -z "$pinned" ]; then
    if grep -q '^IMAGE_TAG=' .env; then
      sed -i.bak '/^IMAGE_TAG=/d' .env && rm -f .env.bak
    fi
    printf '\nIMAGE_TAG=%s\n' "$TAG" >> .env
  fi
else
  echo "==> 生成 .env"
  (umask 077; cat > .env <<EOF
POSTGRES_PASSWORD=$(rand)
APP_JWT_SECRET=$(rand)
APP_AI_SECRET_KEY=$(rand)
APP_SERVER_ALLOWED_ORIGINS=$ORIGIN
IMAGE_TAG=$TAG
WEB_PORT=$PORT
# 后台一键升级用的共享密钥；一键升级默认不启用，启用方法见 docker-compose.yml 里 updater 的注释
UPDATER_TOKEN=$(rand)
# 画布 Agent 是独立的服务，backend 和它靠这个令牌互相认；请当作密码保管
AGENT_SERVICE_TOKEN=$(rand)
EOF
)
  echo "    请备份 $DIR/.env：APP_AI_SECRET_KEY 丢失后，已加密保存的密钥无法解密。"
fi
# 老部署的 .env 里没有 Agent 服务令牌（旧版本的 Agent 跑在 backend 容器里）：补一个，否则 backend 启用 Agent 时拒绝启动
if ! grep -qE '^AGENT_SERVICE_TOKEN=.{32,}' .env; then
  printf '\nAGENT_SERVICE_TOKEN=%s\n' "$(rand)" >> .env
  echo "==> 已在 .env 里补上 AGENT_SERVICE_TOKEN"
fi

# 两个脚本均可独立下载。只核对本次 Compose 启用的服务，已退出的容器不会出现在 ps 里。
services_ready() {
  docker compose ps --status running --format '{{.Service}} {{.Health}}' | EXPECTED_SERVICES="$1" awk '
    BEGIN { n = split(ENVIRON["EXPECTED_SERVICES"], services, "\n") }
    $2 == "" || $2 == "healthy" { ready[$1] = 1 }
    END {
      if (!n) exit 1
      for (i = 1; i <= n; i++) if (!ready[services[i]]) exit 1
    }'
}

services="$(docker compose config --services)"

echo "==> 拉取镜像并启动"
docker compose pull
docker compose up -d --remove-orphans

echo "==> 等待服务就绪"
for _ in $(seq 1 60); do
  if services_ready "$services"; then
    echo
    port="$(sed -n 's/^WEB_PORT=//p' .env | tail -n 1)"
    echo "部署完成：http://localhost:${WEB_PORT:-${port:-38080}}"
    echo "更新：cd $DIR && ./update.sh    日志：cd $DIR && docker compose logs -f backend agent"
    exit 0
  fi
  sleep 3
done

echo "[错误] 3 分钟内服务未全部就绪：cd $DIR && docker compose logs --tail=100 backend plugin-runner agent" >&2
docker compose ps >&2
exit 1
