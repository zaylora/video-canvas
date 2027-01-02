"""仅渲染配置，不连接 Docker 引擎或读取部署密钥。"""

import json
import os
import subprocess
import tempfile
from pathlib import Path


def config(dev, overrides):
    root = Path(__file__).resolve().parents[1]
    file = "docker-compose.dev.yml" if dev else "docker-compose.yml"
    args = ["docker", "compose", "-f", file, "--profile", "*"]
    env = {key: os.environ[key] for key in ("PATH", "HOME", "DOCKER_CONFIG") if key in os.environ}
    env.update(POSTGRES_PASSWORD="test", APP_JWT_SECRET="test", APP_AI_SECRET_KEY="test")
    with tempfile.TemporaryDirectory() as tmp:
        empty = Path(tmp) / "empty.env"
        empty.touch()
        result = subprocess.check_output(
            [*args, "--env-file", str(empty), "config", "--format", "json"],
            cwd=root, env={**env, **overrides},
        )
    return json.loads(result)["services"]


for dev in (False, True):
    services = config(dev, {})
    assert len(services) == (5 if dev else 7), services.keys()
    if not dev:
        assert set(name for name, svc in services.items() if not svc.get("profiles")) == {
            "backend", "plugin-runner", "agent", "postgres", "redis",
        }
        roles = ("backend", "agent", "plugin-runner", "updater")
        assert {services[name]["image"] for name in roles} == {"ghcr.io/zaylora/video-canvas:latest"}
        assert services["backend"]["ports"][0]["target"] == 8080
        assert services["backend"]["ports"][0]["published"] == "38080"
        assert services["agent"]["entrypoint"] == ["node", "dist/serve.js"]
        assert services["plugin-runner"]["network_mode"] == "none"
        assert services["plugin-runner"]["entrypoint"][:2] == ["/app/server", "plugin-runner"]
        assert services["updater"]["entrypoint"] == ["/app/updater"]
        assert services["updater"]["profiles"] == ["updater"]
        assert services["updater"]["user"] == "0:0"
        for role in ("backend", "plugin-runner", "agent"):
            assert "user" not in services[role]  # 继承生产镜像的非 root 用户
        for role, volume, target in (
            ("agent", "agent_data", "/data"),
            ("backend", "backend_assets", "/app/data/assets"),
            ("backend", "backend_logs", "/app/logs"),
            ("backend", "plugin_runner_sock", "/run/plugin-runner"),
            ("plugin-runner", "plugin_runner_sock", "/run/plugin-runner"),
        ):
            assert any(v["source"] == volume and v["target"] == target for v in services[role]["volumes"])
        for name, svc in services.items():
            assert bool(svc.get("ports")) == (name == "backend"), name
            assert any(v["target"] == "/var/run/docker.sock" for v in svc.get("volumes", [])) == (name == "updater")
        custom_image = config(False, {
            "IMAGE_REGISTRY": "mirror.example", "IMAGE_OWNER": "team", "IMAGE_TAG": "1.2.3", "WEB_PORT": "18080",
        })
        assert {custom_image[name]["image"] for name in roles} == {"mirror.example/team/video-canvas:1.2.3"}
        assert custom_image["backend"]["ports"][0]["published"] == "18080"
    for name, service in services.items():
        assert int(service.get("mem_limit", 0)) > 0, name
        assert service["logging"] == {
            "driver": "json-file", "options": {"max-size": "50m", "max-file": "3"}
        }, name
    assert services["backend"]["environment"]["GOMEMLIMIT"] == "2GiB"
    agent = services["agent"]["environment"]
    assert agent["AGENT_DELETED_EVENT_RETENTION_DAYS"] == "0"
    assert agent["NODE_OPTIONS"] == "--max-old-space-size=1536"
    if dev:
        for name in ("web", "backend"):
            assert services[name]["build"]["labels"]["io.video-canvas.dev"] == "true"

    custom = config(dev, {
        "BACKEND_MEM_LIMIT": "3g", "DOCKER_LOG_MAX_SIZE": "12m", "DOCKER_LOG_MAX_FILE": "2",
        "AGENT_NODE_MAX_OLD_SPACE_MB": "768", "AGENT_DELETED_EVENT_RETENTION_DAYS": "90",
    })
    assert int(custom["backend"]["mem_limit"]) == 3 * 1024**3
    assert custom["agent"]["environment"]["NODE_OPTIONS"] == "--max-old-space-size=768"
    assert custom["agent"]["environment"]["AGENT_DELETED_EVENT_RETENTION_DAYS"] == "90"
    for service in custom.values():
        assert service["logging"]["options"] == {"max-size": "12m", "max-file": "2"}

# Vite 编译时读取 API 地址。合并镜像后仍需保留旧 web 构建参数及同源默认值。
dockerfile = (Path(__file__).resolve().parents[1] / "Dockerfile").read_text(encoding="utf-8")
web_stage = dockerfile.split(" AS web\n", 1)[1].split("\nFROM ", 1)[0]
before_build, build, _ = web_stage.partition("RUN bun run vite build")
assert build
assert "ARG VITE_API_BASE_URL=/api/v1" in before_build.splitlines()
assert "ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}" in before_build.splitlines()
print("Docker 开发、生产 Compose 和前端构建参数测试通过")
