#!/usr/bin/env bash
# 生产环境更新脚本（Linux / macOS），无需克隆仓库，可直接通过管道运行：
#   curl -fsSL https://raw.githubusercontent.com/zaylora/video-canvas/master/scripts/update.sh | bash
#
# 流程：改 IMAGE_TAG → 取目标版本的 compose 文件 → 确保有 Agent 服务令牌 → 拉镜像 → 备份数据库和 Agent 的数据（在线）→ 重建 → 等新版本健康 → 清理旧项目镜像
# 任何一步失败都会退回更新前的 IMAGE_TAG 和 compose 文件。后台「一键升级」（updater 容器）调用的也是这个脚本。
set -euo pipefail

REPO="zaylora/video-canvas"
RAW="https://raw.githubusercontent.com/$REPO"
ROOT=""
TAG=""
BACKUP=true
KEEP_BACKUPS=3
KEEP_IMAGES=2
PRUNE=""
DIAGNOSE=false
TIMEOUT=600
STATUS_FILE=""
ORPHANS="--remove-orphans"

usage() {
  cat <<'EOF'
用法：update.sh [选项]

部署目录按以下顺序确定：--dir 指定 > 当前目录（含 .env）> 脚本所在目录（含 .env）> ./video-canvas

拉取镜像并重建 backend（含前端）/ plugin-runner / agent（旧版还包括 web），数据卷（数据库、素材）保持不变。
新版本 backend 启动时会自动执行数据库迁移；迁移只向前，所以重建前默认先备份数据库。
启动失败会尝试恢复原配置和服务，使用固定版本号才能可靠回退。

选项：
  --dir PATH           部署目录（deploy.sh 生成 .env 的目录）
  --tag VERSION        目标版本，如 0.4.0（也可用于回退，如 --tag 0.3.2）；
                       不带时取 GitHub 上最新的正式版本。latest 也可以，但无法保证回到原来的镜像版本
  --diagnose           只查看项目容器资源和 Docker 磁盘用量，不执行升级或清理
  --no-backup          不备份数据库（不推荐）
  --keep-backups N     保留最近 N 份备份，默认 3
  --timeout SECONDS    等新版本健康的最长时间，默认 600（老库首次迁移可能较慢）
  --status-file PATH   每一步把进度写成 JSON（给后台一键升级读取）
  --keep-orphans       重建时不删除 compose 文件里已经没有的容器（后台一键升级用：回退到没有 updater 的旧版本时，
                       正在执行本脚本的 updater 容器不能被当成孤儿删掉）
  --keep-images N      每个仓库至少保留 N 个正式版本（含本次与回退版本），默认 2，最少 2
  --prune              完成后清理本项目未使用的旧版本镜像（默认）
  --no-prune           跳过本次清理（在 .env 设置 UPDATE_PRUNE_OLD_IMAGES=false 可持续关闭）
  -h, --help           显示帮助

备份位置：部署目录下的 backups/（pre-<版本>-<时间>.dump 是数据库；pre-<版本>-<时间>.agent.sqlite 是 Agent 服务的数据，
没有数据时不备份），恢复方法见 docs/docker-production.zh-CN.md「升级与数据库迁移」和「Agent 服务」。
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir)          ROOT="${2:?--dir 需要参数}"; shift 2 ;;
    --tag)          TAG="${2:?--tag 需要参数}"; shift 2 ;;
    --diagnose)     DIAGNOSE=true; shift ;;
    --no-backup)    BACKUP=false; shift ;;
    --keep-backups) KEEP_BACKUPS="${2:?--keep-backups 需要参数}"; shift 2 ;;
    --keep-images)  KEEP_IMAGES="${2:?--keep-images 需要参数}"; shift 2 ;;
    --timeout)      TIMEOUT="${2:?--timeout 需要参数}"; shift 2 ;;
    --status-file)  STATUS_FILE="${2:?--status-file 需要参数}"; shift 2 ;;
    --prune)        PRUNE=true; shift ;;
    --keep-orphans) ORPHANS=""; shift ;;
    --no-prune)     PRUNE=false; shift ;;
    -h|--help)      usage; exit 0 ;;
    *) echo "[错误] 不支持的参数：$1" >&2; usage >&2; exit 2 ;;
  esac
done
TAG="${TAG#v}"
if [ "$DIAGNOSE" = true ]; then STATUS_FILE=""; fi
[ -z "$STATUS_FILE" ] || mkdir -p "$(dirname "$STATUS_FILE")"
case "$KEEP_BACKUPS" in ''|*[!0-9]*) echo "[错误] --keep-backups 应为正整数" >&2; exit 2 ;; esac
if ! [[ "$KEEP_IMAGES" =~ ^[1-9][0-9]{0,8}$ ]] || [ "$KEEP_IMAGES" -lt 2 ]; then
  echo "[错误] --keep-images 应为至少 2 的整数" >&2
  exit 2
fi
case "$TIMEOUT" in ''|*[!0-9]*) echo "[错误] --timeout 应为秒数" >&2; exit 2 ;; esac
[ "$KEEP_BACKUPS" -ge 1 ] || KEEP_BACKUPS=1

# ---------- 进度输出 ----------

OLD_TAG=""
NEW_TAG=""
BACKUP_FILE=""
AGENT_BACKUP_FILE=""
PHASE="prepare"

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\n'/\\n}"; s="${s//$'\r'/}"; s="${s//$'\t'/ }"
  printf '%s' "$s"
}

# status <phase> <state> <message>：打印进度；指定了 --status-file 时同时写 JSON（先写临时文件再改名，读的一方不会读到半截）
# state：running / succeeded / failed / failed_rolled_back / failed_needs_attention
status() {
  PHASE="$1"
  local state="$2" msg="$3"
  echo "==> $msg"
  [ -n "$STATUS_FILE" ] || return 0
  local tmp="$STATUS_FILE.tmp"
  printf '{"target":"%s","previous":"%s","phase":"%s","state":"%s","message":"%s","backup":"%s","updated_at":"%s"}\n' \
    "$(json_escape "$NEW_TAG")" "$(json_escape "$OLD_TAG")" "$PHASE" "$state" "$(json_escape "$msg")" \
    "$(json_escape "$BACKUP_FILE")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp"
  mv -f "$tmp" "$STATUS_FILE"
}

fail() {
  echo "[错误] $2" >&2
  status "$PHASE" "$1" "$2"
  exit 1
}

# ---------- 部署目录与前置检查 ----------

if [ -z "$ROOT" ]; then
  script_dir=""
  [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ] && script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [ -f "$PWD/.env" ] && [ -f "$PWD/docker-compose.yml" ]; then
    ROOT="$PWD"
  elif [ -n "$script_dir" ] && [ -f "$script_dir/.env" ] && [ -f "$script_dir/docker-compose.yml" ]; then
    ROOT="$script_dir"
  else
    ROOT="$PWD/video-canvas"
  fi
fi
[ -d "$ROOT" ] || { echo "[错误] 部署目录不存在：$ROOT，请用 --dir 指定。" >&2; exit 1; }
ROOT="$(cd "$ROOT" && pwd)"
ENV_FILE="$ROOT/.env"
COMPOSE_FILE="$ROOT/docker-compose.yml"

command -v docker >/dev/null 2>&1 || fail failed "未找到 Docker。"
docker info >/dev/null 2>&1 || fail failed "Docker daemon 未运行。"
docker compose version >/dev/null 2>&1 || fail failed "需要 Docker Compose v2。"
[ -f "$ENV_FILE" ] || fail failed "未找到 $ENV_FILE，请先运行 deploy.sh 或用 --dir 指定部署目录"
cd "$ROOT"

if [ "$DIAGNOSE" = true ]; then
  docker compose stats --no-stream
  docker system df
  exit 0
fi

# 同一时间只允许一个更新：mkdir 是原子的；进程被杀留下的锁，按里面记的 pid 判断是否失效
LOCK_DIR="$ROOT/.update.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  holder="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
    # 不写状态文件：那是正在进行的那次更新的进度
    echo "[错误] 已有更新在进行中（pid $holder），请等它结束" >&2
    exit 3
  fi
  rm -rf "$LOCK_DIR" && mkdir "$LOCK_DIR"
fi
echo $$ > "$LOCK_DIR/pid"
trap 'rm -rf "$LOCK_DIR" "$COMPOSE_FILE.next"' EXIT

env_value() {
  grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- || true
}

set_tag() {
  if grep -qE '^IMAGE_TAG=' "$ENV_FILE"; then
    sed -i.bak "s|^IMAGE_TAG=.*|IMAGE_TAG=$1|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  else
    printf '\nIMAGE_TAG=%s\n' "$1" >> "$ENV_FILE"
  fi
}

# latest_release 读 GitHub 上最新正式版本的版本号（不含 v）
latest_release() {
  command -v curl >/dev/null 2>&1 || return 1
  curl -fsSL --max-time 15 -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/releases/latest" \
    | grep -m1 '"tag_name"' | sed -E 's/.*"tag_name"[[:space:]]*:[[:space:]]*"v?([^"]+)".*/\1/'
}

# 补齐每段后按字典序比较，避免把 0.10.0 排在 0.9.0 之前。v 前缀不影响版本计数。
release_key() {
  local major minor patch
  [[ "${1#v}" =~ ^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$ ]] || return 1
  IFS=. read -r major minor patch <<< "${1#v}"
  printf '%09d%09d%09d' "$major" "$minor" "$patch"
}

# Compose 的完整仓库路径决定范围。只选回退版本之前的正式版，跳过预拉取和非版本标签。
older_images() {
  local refs="$1" cutoff="$2" repo tag id version
  while read -r repo tag id; do
    case "${repo##*/}" in
      video-canvas|video-canvas-backend|video-canvas-web|video-canvas-agent|video-canvas-updater) ;;
      *) continue ;;
    esac
    grep -Fxq -- "$repo:$NEW_TAG" <<< "$refs" || continue
    version="$(release_key "$tag")" || continue
    [[ "$version" < "$cutoff" && -n "$id" ]] || continue
    printf '%s %s %s %s\n' "$repo" "$version" "$tag" "$id"
  done
}

# 先查全所有容器（包括已停止的），任一步查询失败就放弃本轮清理。只按标签移除，不强制删镜像。
prune_project_images() {
  local refs rows containers used="" container image repo version tag id last_repo="" last_version="" count=0
  local running_services service
  running_services="$(docker compose ps --status running --services)" || return 1
  for service in postgres redis backend plugin-runner agent; do
    grep -Fxq "$service" <<< "$running_services" || return 1
  done
  if grep -Fxq web <<< "$target_services"; then
    grep -Fxq web <<< "$running_services" || return 1
  fi
  refs="$(docker compose --profile updater config --images)" || return 1
  [ -n "$refs" ] || return 1
  rows="$(docker image ls --no-trunc --format '{{.Repository}} {{.Tag}} {{.ID}}' \
    | older_images "$refs" "$1" | LC_ALL=C sort -k1,1 -k2,2r)" || return 1
  [ -n "$rows" ] || return 0
  containers="$(docker container ls -aq --no-trunc)" || return 1
  while IFS= read -r container; do
    [ -n "$container" ] || continue
    image="$(docker container inspect --format '{{.Image}}' "$container")" || return 1
    [ -n "$image" ] || return 1
    used+="$image"$'\n'
  done <<< "$containers"

  while read -r repo version tag id; do
    if [ "$repo" != "$last_repo" ]; then
      last_repo="$repo"
      last_version=""
      count=2
    fi
    if [ "$version" != "$last_version" ]; then
      last_version="$version"
      count=$((count + 1))
    fi
    [ "$count" -gt "$KEEP_IMAGES" ] || continue
    grep -Fxq -- "$id" <<< "$used" && continue
    # 列表生成后标签可能已被重新指向别的镜像。
    image="$(docker image inspect --format '{{.Id}}' "$repo:$tag")" || return 1
    [ "$image" = "$id" ] || continue
    docker image rm --no-prune "$repo:$tag" || echo "[提示] 无法清理旧镜像 $repo:$tag，已继续。" >&2
  done <<< "$rows"
}

# 版本号排在时间前面，不能直接按文件名排序。只轮转脚本的备份，并始终保留这次刚写好的文件。
rotate_backups() {
  local suffix="$1" newest="$2" file name
  for file in "$ROOT"/backups/pre-*."$suffix"; do
    [ -f "$file" ] && [ "$file" != "$newest" ] || continue
    name="${file##*/}"
    [[ "${name%."$suffix"}" =~ ^pre-[a-zA-Z0-9._-]+-([0-9]{14})$ ]] || continue
    printf '%s %s\n' "${BASH_REMATCH[1]}" "$name"
  done | LC_ALL=C sort -r | tail -n +"$KEEP_BACKUPS" | while read -r _ name; do
    rm -f "$ROOT/backups/$name" || echo "[提示] 无法清理旧备份 $name" >&2
  done
}

# Compose 优先读取 shell 环境变量。升级和回退必须使用脚本每一步写入 .env 的版本。
unset IMAGE_TAG
OLD_TAG_RAW="$(env_value IMAGE_TAG)"
OLD_TAG="$(printf '%s' "$OLD_TAG_RAW" | tr -d "\r\"'")"
OLD_TAG="${OLD_TAG:-latest}"
if [ -z "$TAG" ]; then
  TAG="$(latest_release || true)"
  [ -n "$TAG" ] || fail failed "无法从 GitHub 获取最新版本号，请用 --tag 指定，如 --tag 0.4.0"
fi
NEW_TAG="$TAG"
PRUNE="${PRUNE:-${UPDATE_PRUNE_OLD_IMAGES:-$(env_value UPDATE_PRUNE_OLD_IMAGES)}}"
PRUNE="${PRUNE:-true}"
PG_USER="$(env_value POSTGRES_USER)"; PG_USER="${PG_USER:-postgres}"
PG_DB="$(env_value POSTGRES_DB)"; PG_DB="${PG_DB:-video_canvas}"

echo "==> 部署目录：$ROOT"
status prepare running "当前版本 $OLD_TAG，目标版本 $NEW_TAG"
if [ "$NEW_TAG" = "latest" ] || [ "$OLD_TAG" = "latest" ]; then
  echo "[提示] 使用 latest 时无法确认版本，也无法保证恢复原镜像；建议改用具体版本号（--tag x.y.z）。" >&2
fi

# ---------- 回退 ----------

COMPOSE_REPLACED=false

restore_files() {
  [ "$NEW_TAG" != "$OLD_TAG" ] && set_tag "${OLD_TAG_RAW:-latest}"
  if [ "$COMPOSE_REPLACED" = true ] && [ -f "$COMPOSE_FILE.bak" ]; then
    mv -f "$COMPOSE_FILE.bak" "$COMPOSE_FILE"
  fi
}

# health_version 输出 backend /health 里的版本号；backend 还没起来时输出空
health_version() {
  docker compose exec -T backend wget -qO- http://127.0.0.1:8080/health 2>/dev/null \
    | grep -o '"version":"[^"]*"' | head -n1 | cut -d'"' -f4 || true
}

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

# 只重建应用及其依赖。即使 .env 持续启用了 updater profile，也不能在执行脚本时替换升级器自己。
# 保留其他启用的 profile（如 search），回退时使用旧 Compose 的服务清单。
application_services() {
  docker compose config --services | awk 'NF && $0 != "updater"'
}

recreate_services() {
  local service
  local -a names=()
  while IFS= read -r service; do
    [ -n "$service" ] && names+=("$service")
  done <<< "$1"
  [ "${#names[@]}" -gt 0 ] || return 1
  docker compose up -d $ORPHANS "${names[@]}"
}

# 只检查本次重建的服务，回退时也能识别独立 web。
wait_ready() {
  local want="$1" deadline=$(( $(date +%s) + TIMEOUT ))
  local services="$2" ver
  while true; do
    if services_ready "$services"; then
      ver="$(health_version)"
      if [ "$want" = "latest" ] || [ "${ver#v}" = "${want#v}" ]; then
        return 0
      fi
    fi
    [ "$(date +%s)" -lt "$deadline" ] || return 1
    sleep 3
  done
}

# rollback <原因>：退回旧 tag 和旧 compose 文件并重建。旧版本因为「数据库已被新版本迁移」起不来时，需要人工处理
rollback() {
  local reason="$1" logs
  logs="$(docker compose logs --tail=100 backend 2>&1 || true)"
  logs="$logs"$'\n'"----- agent 最后 50 行日志 -----"$'\n'"$(docker compose logs --tail=50 agent 2>&1 || true)"
  echo "[错误] $reason" >&2
  echo "----- 新版本 backend 最后 100 行日志 -----" >&2
  echo "$logs" >&2
  echo "-------------------------------------------" >&2
  # 旧版和统一镜像在不同仓库，即使都叫 latest，也要恢复旧配置并重新启动原入口。
  if [ "$NEW_TAG" = "$OLD_TAG" ] && [ "$web_change" = unchanged ]; then
    fail failed "$reason；目标版本与当前版本相同（$OLD_TAG），无法自动回退，可用 --tag <旧版本> 回退"
  fi
  status rollback running "$reason，正在退回 $OLD_TAG"
  # 从统一镜像降级失败时，刚启动的旧 web 也可能占着端口。
  if [ "$web_change" = added ]; then
    docker compose rm -sf web || true
  fi
  restore_files
  recreate_services "$previous_services" || true
  if wait_ready "$OLD_TAG" "$previous_services"; then
    fail failed_rolled_back "$reason；已退回 $OLD_TAG，服务正常"
  fi
  if docker compose logs --tail=50 backend 2>&1 | grep -q "数据库已执行过本程序没有的迁移"; then
    fail failed_needs_attention "$reason；退回 $OLD_TAG 后它拒绝启动：数据库已被 $NEW_TAG 迁移过。确认那些迁移只新增表或列后，在 .env 加 APP_DATABASE_ALLOW_NEWER_SCHEMA=true 再 docker compose up -d；否则用备份 ${BACKUP_FILE:-（无）} 恢复"
  fi
  if docker compose logs --tail=50 agent 2>&1 | grep -q "比当前代码"; then
    fail failed_needs_attention "$reason；退回 $OLD_TAG 后 agent 拒绝启动：它的数据已被 $NEW_TAG 升级过。换回 $NEW_TAG，或停掉 agent、用备份 ${AGENT_BACKUP_FILE:-（无）} 恢复数据（见 docs/docker-production.zh-CN.md「Agent 服务」）"
  fi
  fail failed_needs_attention "$reason；退回 $OLD_TAG 后服务仍未就绪，请查看 docker compose logs backend agent 手动排查"
}

# 升级前确认真实运行版本，避免 .env 与正在运行的版本不一致时误清回退镜像。
prune_before=""
if [ "$PRUNE" = true ] && previous="$(release_key "$OLD_TAG")" && target="$(release_key "$NEW_TAG")" &&
    [[ "$previous" < "$target" ]]; then
  running="$(health_version)"
  if [ "${running#v}" = "${OLD_TAG#v}" ]; then prune_before="$previous"; fi
fi

# ---------- 1. 改 tag、取目标版本的 compose 文件 ----------

if ! previous_services="$(application_services)" || ! grep -Fxq backend <<< "$previous_services"; then
  fail failed "无法读取当前 Compose 服务列表"
fi

[ "$NEW_TAG" != "$OLD_TAG" ] && set_tag "$NEW_TAG"

status compose running "获取 $NEW_TAG 的 docker-compose.yml"
ref="v$NEW_TAG"
[ "$NEW_TAG" = "latest" ] && ref="master"
if command -v curl >/dev/null 2>&1 && curl -fsSL --max-time 30 "$RAW/$ref/docker-compose.yml" -o "$COMPOSE_FILE.next"; then
  if ! cmp -s "$COMPOSE_FILE.next" "$COMPOSE_FILE"; then
    cp "$COMPOSE_FILE" "$COMPOSE_FILE.bak"
    mv "$COMPOSE_FILE.next" "$COMPOSE_FILE"
    COMPOSE_REPLACED=true
    echo "    已更新 docker-compose.yml（旧文件备份为 docker-compose.yml.bak）"
  fi
else
  echo "[提示] 无法获取 $ref 的 compose 文件，沿用本地版本。" >&2
fi

# ---------- 1b. 确保有 Agent 服务令牌 ----------

# 画布 Agent 是独立的服务，backend 和它靠这个令牌互相认；没有它 backend 启用 Agent 时拒绝启动、agent 容器也起不来。
# 从没有独立 Agent 服务的旧版本升上来时 .env 里还没有，这里生成一个（只增不改：已有的不动，回退也不用删）
ensure_agent_token() {
  local tok
  tok="$(env_value AGENT_SERVICE_TOKEN)"
  if [ "${#tok}" -ge 32 ]; then
    return 0
  fi
  tok="$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  [ "${#tok}" -ge 32 ] || fail failed "无法生成 Agent 服务令牌，请在 .env 里手动加一行 AGENT_SERVICE_TOKEN=<至少 32 个字符>"
  if grep -qE '^AGENT_SERVICE_TOKEN=' "$ENV_FILE"; then
    sed -i.bak "s|^AGENT_SERVICE_TOKEN=.*|AGENT_SERVICE_TOKEN=$tok|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  else
    printf '\nAGENT_SERVICE_TOKEN=%s\n' "$tok" >> "$ENV_FILE"
  fi
  echo "    已在 .env 里生成 AGENT_SERVICE_TOKEN（Agent 服务和 backend 互相认的凭据）"
}
ensure_agent_token

# ---------- 2. 拉镜像（失败时服务一直没动） ----------

if ! target_services="$(application_services)" || ! grep -Fxq backend <<< "$target_services"; then
  restore_files
  fail failed "目标 Compose 配置无效，未改动运行中的服务"
fi
web_change=unchanged
if [ "$COMPOSE_REPLACED" = true ]; then
  if grep -Fxq web <<< "$previous_services" && ! grep -Fxq web <<< "$target_services"; then
    web_change=removed
  elif grep -Fxq web <<< "$target_services" && ! grep -Fxq web <<< "$previous_services"; then
    web_change=added
  fi
fi
status pull running "拉取镜像"
if ! docker compose pull; then
  restore_files
  fail failed "拉取镜像失败，未改动运行中的服务"
fi

# ---------- 3. 备份数据库（拉取成功后才备份，镜像拉不下来就不白做） ----------

if [ "$BACKUP" = true ]; then
  mkdir -p "$ROOT/backups"
  BACKUP_FILE="$ROOT/backups/pre-$NEW_TAG-$(date +%Y%m%d%H%M%S).dump"
  status backup running "备份数据库到 $BACKUP_FILE"
  if ! docker compose exec -T postgres pg_dump -U "$PG_USER" -Fc "$PG_DB" > "$BACKUP_FILE" || [ ! -s "$BACKUP_FILE" ]; then
    rm -f "$BACKUP_FILE"
    BACKUP_FILE=""
    restore_files
    fail failed "备份数据库失败，已中止更新（服务未改动）；确认 postgres 容器在运行，或用 --no-backup 跳过备份"
  fi
else
  echo "[提示] 已跳过数据库备份（--no-backup）。" >&2
fi

# ---------- 3b. 在线备份 Agent 的数据 ----------

# 会话、运行、审批、事件和对话历史都在 agent_data 卷的 SQLite 里，Postgres 的备份里没有。用目标版本的镜像起一个一次性容器读卷：
# agent 正在运行也行（SQLite 在线备份，不用停机），没在运行也行；备份先写到容器里的临时文件，再从标准输出流到宿主机，
# 日志和结果 JSON 走标准错误。卷里还没有数据（第一次启用）退出码 3，不算失败。
backup_agent() {
  local tmp="$ROOT/backups/.agent-backup.tmp" rc=0
  mkdir -p "$ROOT/backups"
  AGENT_BACKUP_FILE="$ROOT/backups/pre-$NEW_TAG-$(date +%Y%m%d%H%M%S).agent.sqlite"
  status backup running "在线备份 Agent 数据到 $AGENT_BACKUP_FILE"
  docker compose run --rm --no-deps -T --entrypoint sh agent -c \
    '[ -f /data/agent.sqlite ] || exit 3; AGENT_DB_PATH=/data/agent.sqlite node dist/backup-cli.js /tmp/agent-backup.sqlite 1>&2 && cat /tmp/agent-backup.sqlite' \
    > "$tmp" || rc=$?
  if [ "$rc" -eq 3 ]; then
    rm -f "$tmp"
    AGENT_BACKUP_FILE=""
    echo "[提示] Agent 还没有数据（第一次启用），无需备份。"
    return 0
  fi
  if [ "$rc" -ne 0 ] || [ ! -s "$tmp" ] || ! head -c 15 "$tmp" | grep -q "SQLite format 3"; then
    rm -f "$tmp"
    AGENT_BACKUP_FILE=""
    restore_files
    fail failed "备份 Agent 数据失败，已中止更新（服务未改动）；目标版本的镜像里需要有备份命令（dist/backup-cli.js），或用 --no-backup 跳过备份"
  fi
  mv -f "$tmp" "$AGENT_BACKUP_FILE"
}

if [ "$BACKUP" = true ]; then
  backup_agent
  rotate_backups dump "$BACKUP_FILE" || echo "[提示] 数据库旧备份清理未完成。" >&2
  if [ -n "$AGENT_BACKUP_FILE" ]; then
    rotate_backups agent.sqlite "$AGENT_BACKUP_FILE" || echo "[提示] Agent 旧备份清理未完成。" >&2
  fi
fi

# ---------- 4. 重建并等新版本就绪 ----------

status recreate running "重建服务（新版本启动时会自动执行数据库迁移）"
# 只在跨布局升级时移除旧入口，避免后台 --keep-orphans 保留 web 占用 WEB_PORT。
# 此时两个备份均已完成。始终使用旧配置定位 web，不动 updater 和数据卷。
if [ "$web_change" = removed ]; then
  docker compose -f "$COMPOSE_FILE.bak" rm -sf web || rollback "无法释放旧 web 端口"
fi
# 新版本起不来时 up -d 本身就会失败，不能让 set -e 直接退出，要走回退
if ! recreate_services "$target_services"; then
  rollback "新版本启动失败"
fi

status health running "等待 $NEW_TAG 就绪（最多 $TIMEOUT 秒）"
if ! wait_ready "$NEW_TAG" "$target_services"; then
  rollback "新版本在 $TIMEOUT 秒内没有就绪"
fi

rm -f "$COMPOSE_FILE.bak"
if [ -n "$prune_before" ]; then
  echo "==> 清理本项目旧镜像，保护当前版本 $NEW_TAG 和回退版本 $OLD_TAG"
  prune_project_images "$prune_before" || echo "[提示] 无法核对镜像或容器，已停止清理。升级成功。" >&2
elif [ "$PRUNE" != false ]; then
  echo "[提示] 未确认正式版本向前升级或清理配置无效，跳过镜像清理。" >&2
fi

echo
docker compose ps
echo
status finish succeeded "更新完成：$NEW_TAG"
