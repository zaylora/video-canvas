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
    assert len(services) == (5 if dev else 8)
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

print("Docker 开发和生产 Compose 资源配置测试通过")
