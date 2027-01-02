#!/usr/bin/env bash
# 用假的 docker 精确比对调用序列，确保测试绝不清理开发机。
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/dev/scripts"
cp "$root/scripts/start-docker.sh" "$tmp/dev/scripts/"
touch "$tmp/dev/docker-compose.dev.yml" "$tmp/dev/.env" "$tmp/dev/docker-compose.yml"
export PATH="$tmp/bin:$PATH" CALLS="$tmp/calls"
cat > "$tmp/bin/docker" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = compose ] && [ "${2:-}" = -f ]; then
  [[ "$3" = */docker-compose.dev.yml ]] || exit 3
  shift 3
  set -- compose "$@"
fi
[ "$1" = info ] && exit 0
echo "$*" >> "$CALLS"
case "$*" in
  'compose up '*) exit "${UP_STATUS:-0}" ;;
  'image prune '*) exit "${PRUNE_STATUS:-0}" ;;
  'builder prune '*|'compose stats --no-stream'|'system df'|'compose version') exit 0 ;;
  *) exit 4 ;;
esac
EOF
chmod +x "$tmp/bin/docker"

run_start() {
  : > "$CALLS"
  bash "$tmp/dev/scripts/start-docker.sh" "$@" >/dev/null
}
expect_calls() {
  printf '%s\n' "$@" > "$tmp/expected"
  diff -u "$tmp/expected" "$CALLS"
}
up='compose up --remove-orphans'
prune='image prune --force --filter label=io.video-canvas.dev=true'
run_start
expect_calls "$up" "$prune"
run_start --detach
expect_calls "$up -d" "$prune"
run_start --build -d
expect_calls "$up -d --build" "$prune"
run_start --no-build
expect_calls "$up --no-build" "$prune"
run_start -d --prune-build-cache
expect_calls "$up -d" "$prune" 'builder prune --force --filter until=168h'
if UP_STATUS=1 run_start --build --prune-build-cache; then exit 1; fi
expect_calls "$up --build"
PRUNE_STATUS=1 run_start -d 2>"$tmp/notice"
grep -q "未能清理悬空开发镜像" "$tmp/notice"
expect_calls "$up -d" "$prune"
run_start --diagnose --prune-build-cache
expect_calls 'compose stats --no-stream' 'system df'
: > "$CALLS"
bash "$root/scripts/update.sh" --dir "$tmp/dev" --diagnose >/dev/null
expect_calls 'compose version' 'compose stats --no-stream' 'system df'
test ! -s "$tmp/dev/.env"
test ! -e "$tmp/dev/backups"
echo 'Docker 启动、清理和只读诊断测试通过'
