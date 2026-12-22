"""Redis, with the search, JSON, time series and Bloom filter modules it ships with."""

from __future__ import annotations

import re
import socket
from pathlib import Path
from typing import Any, Dict, List

from .base import HOST, Installation, LocalService, Size

# Module file and what it adds. Vector sets need no module.
_MODULES = (
    ("redisearch.so", "search", "Search"),
    ("rejson.so", "json", "JSON"),
    ("redistimeseries.so", "timeseries", "Time series"),
    ("redisbloom.so", "bloom", "Bloom filters"),
)


class RedisService(LocalService):
    id = "redis"
    name = "Redis"
    kind = "cache"
    program = "redis-server"
    kegs = ("redis", "redis@*")
    formulas = ("redis",)
    size = Size(download=25, disk=60)

    def parse_version(self, output: str) -> str:
        match = re.search(r"Redis server v=(\d+(?:\.\d+)*)", output)
        return match.group(1) if match else ""

    def prepare(self, installation: Installation, folder: Path) -> None:
        lines = [
            "# Written by DJAMP PRO at every start. Changes are lost.",
            f"bind {HOST}",
            f"port {self.port}",
            f"dir {_quoted(folder)}",
        ]
        lines += [f"loadmodule {_quoted(path)}" for path, _, _ in _modules(installation)]
        self._config(folder).write_text("\n".join(lines) + "\n", encoding="utf-8")

    def command(self, installation: Installation, folder: Path, runtime_dir: Path) -> List[str]:
        return [str(installation.bin_dir / self.program), str(self._config(folder))]

    def is_ready(self, installation: Installation, folder: Path) -> bool:
        # While it loads its data it answers "-LOADING".
        try:
            with socket.create_connection((HOST, self.port), timeout=1) as client:
                client.sendall(b"PING\r\n")
                return client.recv(5) == b"+PONG"
        except OSError:
            return False

    def connection(self) -> Dict[str, Any]:
        url = f"redis://{HOST}:{self.port}/0"
        return {
            "host": HOST,
            "port": self.port,
            "user": "",
            "password": "",
            "database": "0",
            "url": url,
            "python": f'import redis\n\nclient = redis.Redis.from_url("{url}")',
        }

    def features(self, installation: Installation) -> List[Dict[str, Any]]:
        present = {feature_id for _, feature_id, _ in _modules(installation)}
        return [
            {"id": feature_id, "name": label, "available": feature_id in present, "version": ""}
            for _, feature_id, label in _MODULES
        ]

    @staticmethod
    def _config(folder: Path) -> Path:
        return folder / "redis.conf"


def _modules(installation: Installation) -> List[Any]:
    # `opt/redis/bin` and `opt/redis/lib/redis/modules` belong to the same version.
    directory = installation.bin_dir.parent / "lib" / "redis" / "modules"
    return [
        (directory / file_name, feature_id, label)
        for file_name, feature_id, label in _MODULES
        if (directory / file_name).is_file()
    ]


def _quoted(path: Path) -> str:
    """A path as one word in redis.conf. The default data path contains a space."""
    escaped = str(path).replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'
