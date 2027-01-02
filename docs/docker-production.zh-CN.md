# 生产 Docker 部署

[English](docker-production.md)

推送 `v*` 标签后，GitHub Actions 通过检查再发布一个支持 amd64 和 arm64 的应用镜像 `ghcr.io/<GitHub 用户或组织>/video-canvas:<tag>`。本地可在仓库根目录运行 `docker build -t video-canvas .`。

默认启动 5 个容器。三个应用服务使用同一镜像，分别运行内嵌前端的 Go 服务 `backend`、独立的 Node.js 服务 `agent` 和断网的 `plugin-runner`。PostgreSQL 与 Redis 继续使用各自的镜像。可选的 `updater` 也复用应用镜像，只有它以 root 身份挂载 Docker Socket。

自构建时，前端默认通过同源的 `/api/v1` 访问 API。若 API 由网关提供，可使用 `docker build --build-arg VITE_API_BASE_URL=/gateway/api/v1 -t video-canvas .`。该地址会写入前端产物，修改后需要重新构建，网关也需转发 WebSocket。

## 发布

```bash
git tag v1.0.0
git push origin v1.0.0
```

发布完成后，镜像会有 `1.0.0`、`1.0` 和 `latest` 标签。

**首次公开分发统一镜像时**，请单独检查 `video-canvas` 包的可见性。GitHub 容器注册表的[新包默认私有](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#pushing-container-images)。若要支持免登录安装，发布者应先确认新包允许公开访问，再在未登录 GHCR 的环境中运行 `docker buildx imagetools inspect ghcr.io/zaylora/video-canvas:1.0.0`，核对 `linux/amd64` 和 `linux/arm64`。请替换为实际的所有者和版本号。保留旧包供旧版用户回退。

## 启动

在部署机器上准备环境变量（建议放在 Compose 同目录的 `.env`，不要提交）：

```dotenv
IMAGE_OWNER=your-github-owner
IMAGE_TAG=1.0.0
POSTGRES_PASSWORD=change-this
APP_JWT_SECRET=change-this
AGENT_SERVICE_TOKEN=replace-with-a-random-secret-at-least-32-characters-long
APP_AI_SECRET_KEY=change-this
APP_SERVER_ALLOWED_ORIGINS=https://canvas.example.com
WEB_PORT=38080
```

私有镜像需要先登录 GHCR。公开镜像可以直接从 `docker compose pull` 开始。

```bash
docker login ghcr.io
docker compose pull
docker compose up -d
```

`backend` 通过 `WEB_PORT`（默认 38080）同时提供页面、`/api/`、WebSocket 和 `/files/`。素材默认存在容器的本地磁盘卷里。生产环境建议接对象存储：以超级管理员登录后台，在「系统设置 → 存储配置」里添加阿里云 OSS / 腾讯云 COS / AWS S3 / Cloudflare R2，测试连接通过后设为默认即可，不需要改环境变量也不需要重启；密钥用 `APP_AI_SECRET_KEY` 加密后存库，页面上只写不读。换存储只影响新素材，旧素材仍从原存储读取。

> 从旧版升级：如果之前用 `APP_STORAGE_DRIVER=s3` 加 `APP_STORAGE_S3_*` 环境变量配置过对象存储（并且这些变量确实传进了后端容器），升级后首次启动会自动把它导入为一套名为「迁移自环境变量」的存储并设为默认，旧素材继续可用；导入后可以删掉这些环境变量。导入需要已配置 `APP_AI_SECRET_KEY`，否则后端会拒绝启动并说明原因。

## 资源用量和限制

在部署目录运行 `./update.sh --diagnose` 可只读查看本项目容器的内存、CPU 和整个 Docker 引擎的磁盘用量。可在升级前、升级完成后和空闲时分别取样。日志、镜像、缓存和备份主要占磁盘，容器内存用量单独查看。

| 服务 | 容器内存上限 | 运行时设置 |
| --- | --- | --- |
| 后端 | `BACKEND_MEM_LIMIT=4g` | Go 软限制 `BACKEND_GOMEMLIMIT=2GiB` |
| Agent | `AGENT_MEM_LIMIT=2g` | Node 老生代 `AGENT_NODE_MAX_OLD_SPACE_MB=1536` |
| PostgreSQL / Redis | `POSTGRES_MEM_LIMIT=2g` / `REDIS_MEM_LIMIT=1g` | |
| 插件 | `PLUGIN_RUNNER_MEM_LIMIT=512m` | |
| 可选服务 | `UPDATER_MEM_LIMIT=512m` / `SEARXNG_MEM_LIMIT=1g` | |

上限按容器独立生效，不会预留这些内存。重负载可能触发进程终止，升级前请按数据库、并发和视频处理峰值调整，并给 FFmpeg 等子进程留出余量。每个服务的 Docker 日志默认单文件 50 MB，最多 3 份（`DOCKER_LOG_MAX_SIZE=50m`、`DOCKER_LOG_MAX_FILE=3`），后端文件日志另行轮转。修改 `.env` 后用原有的 Compose 配置和 profile 执行 `up -d`，容器重建后生效。

## 从独立 Web 镜像迁移

首次安装时，若只预置了密钥，`deploy.sh` 会把选定版本补进 `.env`。安装和升级请用 `--tag` 指定版本，不要在终端导出 `IMAGE_TAG`。脚本让 Compose 读取部署目录的 `.env`，回退时也会使用该文件中的原版本。

在已有部署目录再次运行 `deploy.sh` 会沿用原有版本和 Compose 文件。首次切换时，在部署目录更新脚本并执行一次命令行升级。旧脚本和旧版后台升级器会一直等独立的 `web` 服务，可能触发回退。请保留旧版本镜像和原有的 `.env`、数据卷及密钥。

```bash
curl -fsSL https://raw.githubusercontent.com/zaylora/video-canvas/master/scripts/update.sh -o update.sh && chmod +x update.sh && ./update.sh
```

脚本会在备份后移除旧的 `web` 容器并将原端口交给 `backend`。若曾启用后台一键升级，成功后运行 `docker compose --profile updater up -d --no-deps updater` 更新升级器。反向代理指向宿主机 `WEB_PORT` 的无需调整，指向 Compose 内部 `web:80` 的改为 `backend:8080`。生产环境不再使用 `WEB_MEM_LIMIT`。回退到独立 Web 版本时请使用新版脚本和对应旧版 Compose。

## 升级与数据库迁移

数据库结构由后端镜像里内嵌的迁移文件决定。新版本的 backend 启动时会先执行还没执行过的迁移，成功后才开始提供服务；迁移失败时进程直接退出，日志里有具体的 SQL 错误，不会带着没迁移完的库运行。从接入迁移之前的老版本（v0.3.2 及更早）升级时，第一次启动会先把旧库补齐到基线结构，不需要手工处理。

推荐用部署目录里的 `update.sh` 升级（`deploy.sh` 部署时已下载；也可以 `curl -fsSL https://raw.githubusercontent.com/zaylora/video-canvas/master/scripts/update.sh -o update.sh`）：

```bash
./update.sh               # 升级到 GitHub 上最新的正式版本
./update.sh --tag 0.4.0   # 升级或回退到指定版本
```

脚本更新 `IMAGE_TAG` 和 Compose 文件，拉取镜像并备份 PostgreSQL 和 Agent 数据，最后重建服务并核对健康状态和版本。两类备份各保留最近 3 份，按时间轮转，始终保留本次备份。新服务启动失败时会尝试回退。从独立 Web 镜像迁移失败时，即便新旧标签都为 `latest`，脚本也会尝试恢复旧 Compose 并重启原入口。同一仓库的 `latest` 会变化，无法保证恢复原镜像，建议固定版本号。

**旧镜像清理**仅在确认从一个正式版升级到更高的正式版且新服务就绪后执行。脚本按 Compose 中的完整仓库路径匹配项目镜像，保留当前版、回退版和所有更新的版本，跳过非正式版标签和任何容器引用的镜像（含已停止的容器）。`--keep-images 4` 可额外保留回退版之前的两个版本。使用 `--no-prune` 跳过本次清理，或在部署目录的 `.env` 设置 `UPDATE_PRUNE_OLD_IMAGES=false` 持续关闭，命令行 `--prune` 可覆盖。清理失败只提示，不回退已成功的升级。

已有部署需先更新部署目录的 `update.sh`。后台一键升级使用 updater 镜像内的脚本，需按下文单独更新 updater 才会生效。

不用脚本时，先手动备份（迁移只向前，没有自动回滚），再把 `.env` 里的 `IMAGE_TAG` 改成目标版本，执行 `docker compose pull && docker compose up -d`：

```bash
docker compose exec -T postgres pg_dump -U postgres -Fc video_canvas > backup-$(date +%Y%m%d%H%M).dump
```

### 后台一键升级（可选）

启用后，超级管理员可以在后台「系统设置 → 版本与升级」里点按钮升级或回退，流程和 `update.sh` 完全相同（它就是在 updater 容器里执行 `update.sh`）。updater 挂载 docker.sock，**等同服务器 root 权限**，所以默认不启动：

```bash
# 在部署目录执行；deploy.sh 新部署的 .env 里已经有 UPDATER_TOKEN，老部署先补一行
grep -q '^UPDATER_TOKEN=' .env || echo "UPDATER_TOKEN=$(openssl rand -hex 32)" >> .env
docker compose up -d                      # 让 backend 读到 token
docker compose --profile updater up -d    # 启动 updater
```

- updater 必须在宿主机的部署目录里启动：它把当前目录挂载为 `/deploy`。
- 一键升级只能升到后台检查到的最新正式版本；回退只能退到最近一次一键升级之前的版本。部署用 `IMAGE_TAG=latest` 时不能一键升级。
- 即使在 `.env` 设置了 `COMPOSE_PROFILES=updater`，升级和自动回退时也会保留正在运行的升级器。升级完成后，可单独执行 `docker compose --profile updater up -d --no-deps updater` 更新它。
- 停用：`docker compose --profile updater rm -sf updater`。

### 画布实时协作（内测）

站点默认允许开启实时协作。后台一键升级到支持此默认值的版本后，画布所有者可以从画布菜单逐张开启。

在部署目录的 `.env` 设置 `APP_CANVAS_COLLABORATION_ENABLED=false` 并执行 `docker compose up -d backend`，可停止开启更多画布。已开启的画布仍可协同编辑。要结束某张画布的协作，由所有者选择「关闭协作」，系统按最后确认版本恢复个人编辑，已有共享成员仍可查看。

### Agent 服务

画布 Agent 是独立的常驻服务（`agent` 容器，共用应用镜像，Pi Durable + SQLite），**默认随 Compose 一起启动**：

- 会话、运行、审批、事件和对话历史都在 agent 容器自己的数据里（`agent_data` 卷）；backend 负责登录校验、反向代理前端的接口，并提供平台能力（画布读写、模型代理和计费、生成任务、素材）；
- 服务重启后没跑完的运行，停机时间不超过 `AGENT_RESUME_WINDOW_SECONDS`（默认 300 秒）会自动续跑，界面显示「恢复中」，超过就标为「已中断」由用户点「继续」。backend 重启不影响运行；
- 与 backend 使用同一版本，仍可单独重启和限制内存。

只在 compose 内网提供服务，不对外开放任何端口。backend 和 agent 之间用同一个服务令牌（`.env` 里的 `AGENT_SERVICE_TOKEN`）互相认，令牌是唯一的凭据，请当作密码保管。**`deploy.sh` 新部署时会生成它；`update.sh`（包括后台一键升级）从没有独立 Agent 服务的旧版本升上来时，发现 `.env` 里没有就自动生成一个**（已有的不会动）。

- **确认生效**：`docker compose ps` 里有 `agent` 且状态是 healthy；backend 启动日志里有「画布 Agent 平台 API 已启动」。agent 的健康检查还包含一项自检：它启动后会向 backend 核对「对外 ID 的编码密钥」是否一致，**不一致时报 unhealthy**（一键升级会因此自动回退），日志里会说明怎么改。backend 默认使用镜像里配置文件的 `id_key`，agent 的 `AGENT_ID_KEY` 默认也是 `id_key`；只有你改过 backend 的密钥才需要在 `.env` 里同步设 `AGENT_ID_KEY`。
- **不用 Agent**：`.env` 里设 `APP_AGENT_ENABLED=false`，画布里的 Agent 会提示「暂不可用」（agent 容器仍会启动，空闲时几乎不占资源）。还要在后台「AI 配置」里发布 agent 类型的模型才有可用模型。
- **旧会话不会迁移**：从旧版本（Agent 跑在 backend 容器里）升上来之后，画布上看到的是 agent 服务里的新会话；之前保存在 backend 数据库里的旧会话不再显示（数据还在，后台的运行记录、导出和统计仍可查旧运行）。
- **后台的「运行记录」、导出、统计**：新的运行和旧的运行在同一个列表里；新的运行比实际结束晚几秒（最多约 10 秒）出现在列表里，评价和撤销之后摘要也是这样更新。
- **Gemini 工具调用 ID**：原始 ID 内含 `thoughtSignature`，可能长达数千字符，保留在 Agent 的 Pi 对话历史供下一次模型请求使用；发给 backend 的工具记录、画布改动和运行时间线只用确定性的短关联 ID（最多 64 字符）。审批内部仍保留原始 ID 以便恢复对话，导出的审批 ID 使用短关联 ID；不要截断原始 ID 或拿关联 ID 代替写工具的幂等键。
- **重启 agent 容器**：没跑完的运行按上面的窗口续跑。停止时服务有最多 30 秒收尾，不会中止运行。
- 现在只支持**一个** agent 容器：不要把它扩成多副本（SQLite 单写者）。`agent_data` 是本地卷，不要换成网络盘。
- agent 容器不访问 Postgres、不持有任何渠道密钥；模型调用（含计费）、画布读写、生成任务、素材都经 backend。

**升级与备份**

`update.sh`（包括后台一键升级）除了 Postgres 的 `pre-<版本>-<时间>.dump`，还会**在线**备份 agent 的数据到 `backups/pre-<版本>-<时间>.agent.sqlite`：不用停机、不打断运行，用目标版本的镜像读 `agent_data` 卷，备份完做完整性检查，两种备份各保留最近 `--keep-backups` 份。**备份失败会中止升级**（服务保持原样）；卷里还没有数据（第一次升级到有 Agent 服务的版本）时不算失败。Agent 的数据只向前升级（迁移只新增），所以升级前备份。

升级失败会自动退回旧版本。如果新版本已经升级过 agent 的数据、旧镜像因此拒绝启动（日志里是「数据库的版本 N 比当前代码新」），`update.sh` 会报「需要人工处理」并指出备份文件：换回新版镜像，或按下面的步骤恢复。

**恢复 agent 的数据**（在部署目录执行；先停 agent，恢复后再起）：

```bash
docker compose stop agent
docker compose run --rm --no-deps -T --entrypoint sh agent -c \
  'rm -f /data/agent.sqlite /data/agent.sqlite-wal /data/agent.sqlite-shm && cat > /data/agent.sqlite' \
  < backups/pre-0.4.0-20261026120000.agent.sqlite      # 换成要恢复的备份文件
docker compose up -d agent
```

手动备份（随时可以做，服务不停）：

```bash
docker compose run --rm --no-deps -T --entrypoint sh agent -c \
  'AGENT_DB_PATH=/data/agent.sqlite node dist/backup-cli.js /tmp/b.sqlite 1>&2 && cat /tmp/b.sqlite' > backups/manual-$(date +%Y%m%d%H%M%S).agent.sqlite
```

**从旧版本升级后回退到旧版本**：用 `update.sh --tag <旧版本>` 回退镜像即可，旧版本的 Agent 跑在 backend 容器里，看到的是 backend 数据库里的旧会话；agent 服务里的新会话留在 `agent_data` 卷里（再升级回来还在）。**没跑完的新运行在退回时不会自动续跑**，退回前先等它们结束。想彻底清掉 agent 的数据：`docker compose down` 后 `docker volume rm <项目名>_agent_data`（先确认已备份）。

**数据和缓存**。Agent 运行结束后释放文字订阅和内存中的请求绑定，重新启动时按需读取本轮的恢复事件。网页临时目录随联网进程回收，服务重启时会尝试清理上次残留的网页缓存。SQLite 里的会话和事件默认长期保留，请按业务量规划 `agent_data` 卷与备份空间。

**可选的事件清理默认关闭**（`AGENT_DELETED_EVENT_RETENTION_DAYS=0`）。需要清理时先备份。在部署目录的 `.env` 设为正整数（如 `AGENT_DELETED_EVENT_RETENTION_DAYS=90`）并执行 `docker compose up -d agent`。服务从启动时开始，每批最多永久删除 256 条事件。会话已被用户删除超过指定天数、事件也已过期且会话没有活跃运行时才会清理。历史导出会缺少这些明细。运行、审批、未删除会话和 Pi 对话数据均保留。SQLite 可复用释放的空间，数据库文件不一定立即缩小。

### 联网工具与搜索（可选）

画布 Agent 通过自己管理的 pi-web-access MCP 子进程查资料、读网页（`web_search`、`web_fetch`），使用 `get_search_content` 分页读取完整内容。联网请求不再经过 backend；平台仍决定本轮是否提供联网工具，所有调用沿用 Agent 的时间线、取消和步数限制。画布每个运行片段最多搜索或抓取 20 次，后台模式不限，分页读取缓存不占联网次数。网页只作为不可信资料，不执行其中的指令。

- **开关**：默认开启；`.env` 里设 `APP_AGENT_WEB_ENABLED=false` 可以关闭，关闭后模型看不到这两个工具。
- **搜索源**：缺省可使用 Exa 的公开免 Key MCP，会限流。生产环境建议在 `.env` 配置独立的 `EXA_API_KEY`、`BRAVE_API_KEY` 或 `TAVILY_API_KEY`，Compose 只传给 Agent；也支持 `FIRECRAWL_API_KEY`。这些凭据不会传入模型提示词。配置变化后重新创建 Agent 容器。
- **抓取**：优先请求网站提供的 Markdown，再提取 HTML 正文；不启用浏览器 Cookie、GitHub 克隆、视频或 PDF。第三方托管正文抓取兜底关闭。
- **自部署搜索**：`APP_AGENT_SEARXNG_URL` 同时映射为子进程的 `SEARXNG_BASE_URL`。插件仍校验该地址的出站策略；默认 Compose 的 `http://searxng:8080` 解析到私网，不能直接沿用旧 Go 端的可信内网例外。当前优先使用独立搜索 Key；自部署端点需单独验证，不能通过广泛放行内网来绕过检查。平台联网开关仍使用 `APP_AGENT_WEB_ENABLED`。
- **隔离与资源**：每个用户会话独立 MCP 进程与配置目录，位于 Agent 数据卷的 `web-access/`。最多保留 8 个进程，空闲超过 15 分钟回收；进程回收、故障或服务重启后，旧 responseId 可能失效，需要重新读取网页。超过容量时优先回收空闲进程，全忙时返回稍后重试。付费请求中断后不自动重放。
- **开发代理**：仅本地开发 Compose 设置 `AGENT_WEB_ALLOW_FAKE_IP=true`，放行代理使用的 `198.18.0.0/15`；生产默认关闭，其他内网地址仍受插件出站检查限制。
- 搜索词会发给第三方。系统提示词要求 Agent 不要把未公开的剧本、台词放进搜索词；有保密要求的部署请关闭联网。

查看迁移状态（只读）：

```bash
docker compose run --rm --no-deps backend migrate status
```

退回旧版本镜像时，如果新版本已经执行过迁移，旧程序会拒绝启动并提示「数据库已执行过本程序没有的迁移」。确认那些迁移只是新增表或列（向后兼容）后，可以设置 `APP_DATABASE_ALLOW_NEWER_SCHEMA=true` 让旧版本照常运行；否则用升级前的备份恢复：

```bash
docker compose stop backend plugin-runner
docker compose exec -T postgres pg_restore -U postgres -d video_canvas --clean --if-exists < backup-xxx.dump
```
