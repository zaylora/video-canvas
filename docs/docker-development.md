# Docker development environment

[简体中文](docker-development.zh-CN.md)

`docker-compose.dev.yml` starts PostgreSQL, Redis, the Go backend and the Vite frontend.

## Start

```bash
docker compose -f docker-compose.dev.yml up
```

Or run the script in the repository root:

```bash
# macOS / Linux
./scripts/start-docker.sh

# Windows CMD or PowerShell
scripts/start-docker.bat
```

Run in the background:

```bash
./scripts/start-docker.sh --detach
scripts/start-docker.bat --detach
```

Once it is up:

- Frontend: <http://localhost:5173>
- Backend health check: <http://localhost:8080/health>
- PostgreSQL: `localhost:15432`, user `postgres`, password `root`, database `video_canvas`
- Redis: `localhost:16379`

Inside the frontend container, the Vite proxy reaches the backend at `http://backend:8080`; the browser still uses same-origin `/api/v1` and WebSocket URLs. The backend connects to the Compose service names through environment variables such as `APP_DATABASE_DSN` and `APP_REDIS_ADDR`. Do not use `127.0.0.1` in container configuration.

The start script reuses existing development images. Compose builds missing images. Use `--build` after changing a `Dockerfile.dev` or system dependencies, or `--no-build` to prohibit builds. The backend and frontend run `go mod download` and `bun install --frozen-lockfile` at container startup. After changing dependencies, run `docker compose -f docker-compose.dev.yml restart backend web`.

### Usage and cleanup

- `./scripts/start-docker.sh --diagnose` shows running project container stats and engine-wide Docker disk usage without making changes. On Windows use `scripts/start-docker.bat --diagnose`.
- After successful detached startup or normal foreground exit, the script removes only dangling images labeled `io.video-canvas.dev=true`. Older images may lack the label. Go build and module caches, frontend dependencies and data volumes are preserved.
- BuildKit cache is retained by default. Add `--prune-build-cache` to remove dangling build cache unused for seven days. This can affect other projects on the same engine. Check usage first with `docker buildx du`.
- Per-container limits default to `BACKEND_MEM_LIMIT=6g`, `WEB_MEM_LIMIT=4g` (Vite), `AGENT_MEM_LIMIT=2g`, `POSTGRES_MEM_LIMIT=2g` and `REDIS_MEM_LIMIT=1g`. The Go soft limit is `BACKEND_GOMEMLIMIT=2GiB`. Node old space limits are `WEB_NODE_MAX_OLD_SPACE_MB=3072` and `AGENT_NODE_MAX_OLD_SPACE_MB=1536`.
- Docker logs rotate at 50 MB per file with three files per container. Set `DOCKER_LOG_MAX_SIZE`, `DOCKER_LOG_MAX_FILE` and the memory settings above in `.env`, then rerun the start script. If heavy builds or video encoding hit the limit, check peak usage and increase the relevant cap.
- Expired event cleanup for deleted sessions is disabled by default. See the [production Agent settings](docker-production.md#agent-service).

### Testing real-time canvas collaboration

```bash
docker compose -f docker-compose.dev.yml up --wait
```

Real-time collaboration can be turned on by default. Sign in as the owner of a regular canvas, choose "Enable real-time collaboration" (「开启实时协作」) from the canvas menu in the top-left corner, then invite an editor and a view-only member. To test a site where collaboration is turned off, set `APP_CANVAS_COLLABORATION_ENABLED=false` in `.env`. If a development instance is already using the ports, reuse that instance's Compose project and port settings.

## Common commands

```bash
# Start in the background
docker compose -f docker-compose.dev.yml up -d

# Follow logs
docker compose -f docker-compose.dev.yml logs -f backend web

# Run backend tests
docker compose -f docker-compose.dev.yml exec backend go test ./...

# Run frontend checks
docker compose -f docker-compose.dev.yml exec web bun run typecheck

# The canvas Agent is a separate service (the agent container in Compose) and starts with everything else by default.
# It runs the TypeScript sources in agent/ directly, so run npm ci in agent/ on the host first. After changing agent/src, restart it:
docker compose -f docker-compose.dev.yml restart agent
# Without the Agent: APP_AGENT_ENABLED=false docker compose -f docker-compose.dev.yml up -d

# Stop containers, keeping the database, Redis and uploaded assets
docker compose -f docker-compose.dev.yml down

# Also delete the volumes (wipes local development data)
docker compose -f docker-compose.dev.yml down -v
```

## How development works

- `backend/` and `web/` are bind-mounted, so code changes reach the containers immediately.
- The frontend uses Vite HMR.
- The backend uses Air to watch Go and YAML files, rebuilding and restarting on changes.
- `agent/` is also bind-mounted. The `agent` container keeps running its TypeScript sources (Node 22.19+ type stripping, no build step), and the backend calls it over HTTP. Sessions, runs and approvals are stored in the named volume `agent_data`. The development service token has a fixed default, so nothing needs to be configured.
- Uploaded assets are stored in the named volume `backend_assets` and survive container restarts.
- The JWT and AI master keys in Compose are for local development only. In production, inject them through a secrets manager or your deployment platform.
