#!/usr/bin/env bash
# Docker 开发环境启动脚本（macOS / Linux）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/docker-compose.dev.yml"
BUILD=""
DETACH=false
PRUNE_BUILD_CACHE=false
DIAGNOSE=false

for arg in "$@"; do
  case "$arg" in
    --diagnose)
      DIAGNOSE=true
      ;;
    --build)
      BUILD=--build
      ;;
    --no-build)
      BUILD=--no-build
      ;;
    --prune-build-cache)
      PRUNE_BUILD_CACHE=true
      ;;
    -d|--detach)
      DETACH=true
      ;;
    -h|--help)
      cat <<'EOF'
用法：./scripts/start-docker.sh [选项]

选项：
  -d, --detach   后台启动
  --diagnose     只查看项目容器资源和 Docker 磁盘用量
  --build        启动前显式构建镜像
  --no-build     禁止构建开发镜像
  --prune-build-cache  清理 7 天未使用的 BuildKit 缓存（可能影响本机其他项目）
  -h, --help     显示帮助

默认复用本地开发镜像，缺少镜像时由 Compose 自动构建。
EOF
      exit 0
      ;;
    *)
      echo "[错误] 不支持的参数：$arg" >&2
      exit 2
      ;;
  esac
done

command -v docker >/dev/null 2>&1 || {
  echo "[错误] 未找到 Docker，请先安装 Docker Desktop。" >&2
  exit 1
}

if [ ! -f "$COMPOSE_FILE" ]; then
  echo "[错误] 未找到 $COMPOSE_FILE" >&2
  exit 1
fi

if [ "$DIAGNOSE" = true ]; then
  docker compose -f "$COMPOSE_FILE" stats --no-stream
  docker system df
  exit 0
fi

if ! docker info >/dev/null 2>&1; then
  if [ -d "/Applications/Docker.app" ]; then
    echo "==> Docker Desktop 未运行，正在启动"
    open -a Docker
    for _ in $(seq 1 30); do
      if docker info >/dev/null 2>&1; then
        break
      fi
      sleep 2
    done
  fi
fi

if ! docker info >/dev/null 2>&1; then
  echo "[错误] Docker daemon 未运行，请启动 Docker Desktop 后重试。" >&2
  exit 1
fi

cd "$ROOT"

CMD=(docker compose -f "$COMPOSE_FILE" up --remove-orphans)
[ "$DETACH" = true ] && CMD+=(-d)
[ -n "$BUILD" ] && CMD+=("$BUILD")

echo "==> 启动 video-canvas Docker 开发环境"
"${CMD[@]}"

# 后台启动成功或前台正常退出后，旧容器已不再引用被替换的开发镜像。
echo "==> 清理 video-canvas 悬空开发镜像"
docker image prune --force --filter label=io.video-canvas.dev=true || echo "[提示] 未能清理悬空开发镜像。" >&2

if [ "$PRUNE_BUILD_CACHE" = true ]; then
  echo "==> 清理 7 天未使用的 BuildKit 缓存（可能影响本机其他项目）"
  docker builder prune --force --filter until=168h
fi

if [ "$DETACH" = true ]; then
  echo
  echo "前端：http://localhost:5173"
  echo "后端：http://localhost:8080/health"
  echo "日志：docker compose -f docker-compose.dev.yml logs -f backend web"
fi
