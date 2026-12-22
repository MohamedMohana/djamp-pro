"""MySQL."""

from __future__ import annotations

import json
import re
import socket
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..subprocess_security import _run_blocking
from .base import HOST, Installation, LocalService, ServiceProblem, Size, service_env

# The longest path macOS accepts for a Unix socket is 103 bytes.
_MAX_SOCKET_PATH = 103

# Local development needs neither a binary log, which stores every change a second
# time and keeps it for 30 days, nor 100 MB of redo log. An empty data folder takes
# 120 MB instead of 190 MB this way. "loose" makes versions without a setting ignore
# it instead of refusing to start.
_SMALLER_FILES = ("--skip-log-bin", "--loose-innodb-redo-log-capacity=33554432")


class MySQLService(LocalService):
    id = "mysql"
    name = "MySQL"
    kind = "database"
    program = "mysqld"
    kegs = ("mysql", "mysql@*")
    formulas = ("mysql@8.4",)
    size = Size(download=135, disk=460)
    # It writes cached changes to disk before it exits.
    stop_timeout = 60.0
    data_tied_to_series = True
    # What mysqld leaves behind when it is started on a folder without data, which is
    # what DJAMP PRO 1.2 did.
    leftovers = frozenset({"auto.cnf", "binlog.index"})

    def parse_version(self, output: str) -> str:
        # MariaDB installs a program of the same name, but its data is not compatible.
        if "mariadb" in output.lower():
            return ""
        match = re.search(r"\bVer\s+(\d+(?:\.\d+)+)", output)
        return match.group(1) if match else ""

    def series(self, version: str) -> str:
        # 5.7, 8.0 and 8.4 were separate lines. Since 9 the first number names the line.
        parts = version.split(".")
        return ".".join(parts[:2]) if int(parts[0]) < 9 else parts[0]

    def data_series(self, folder: Path) -> Optional[str]:
        if not any((folder / name).exists() for name in ("mysql.ibd", "ibdata1", "mysql")):
            return None
        version = _version_of_data(folder)
        return self.series(version) if version else ""

    def create_data(self, installation: Installation, folder: Path) -> None:
        result = _run_blocking(
            [
                str(installation.bin_dir / self.program),
                "--no-defaults",
                "--initialize-insecure",
                *_SMALLER_FILES,
                f"--datadir={folder}",
            ],
            folder,
            service_env(installation.bin_dir),
            timeout=180,
        )
        if not result.success:
            detail = self.explain(result.error or result.output)
            raise ServiceProblem(
                "create_failed",
                f"MySQL could not create its data folder: {detail}",
                detail=detail,
            )

    def command(self, installation: Installation, folder: Path, runtime_dir: Path) -> List[str]:
        return [
            str(installation.bin_dir / self.program),
            # Must come first. Without it the user's own my.cnf would apply.
            "--no-defaults",
            f"--datadir={folder}",
            f"--port={self.port}",
            f"--bind-address={HOST}",
            # The X protocol would open a second port on every network interface.
            "--loose-mysqlx=OFF",
            f"--socket={_socket_path(runtime_dir)}",
            f"--pid-file={runtime_dir / 'mysql.pid'}",
            *_SMALLER_FILES,
        ]

    def is_ready(self, installation: Installation, folder: Path) -> bool:
        # The server greets every client first. The fifth byte is the protocol version.
        try:
            with socket.create_connection((HOST, self.port), timeout=1) as client:
                greeting = client.recv(5)
        except OSError:
            return False
        return len(greeting) == 5 and greeting[4] == 10

    def explain(self, output: str) -> str:
        # The reason comes before the lines about shutting down.
        errors = [line for line in output.splitlines() if "[ERROR]" in line]
        return super().explain("\n".join(errors) if errors else output)

    def connection(self) -> Dict[str, Any]:
        return {
            "host": HOST,
            "port": self.port,
            "user": "root",
            "password": "",
            "database": "",
            "url": f"mysql://root@{HOST}:{self.port}/",
            "python": (
                "import MySQLdb\n\n"
                f'connection = MySQLdb.connect(host="{HOST}", port={self.port}, user="root")'
            ),
        }


def _socket_path(runtime_dir: Path) -> Path:
    preferred = runtime_dir / "mysql.sock"
    if len(str(preferred).encode("utf-8")) <= _MAX_SOCKET_PATH:
        return preferred
    # Clients use the port, so where the socket lives does not matter to them. This
    # directory belongs to the user alone on macOS.
    return Path(tempfile.gettempdir()) / "djamp-mysql.sock"


def _version_of_data(folder: Path) -> str:
    """MySQL records which version last wrote a data folder: as JSON since 8.4, before
    that as plain text."""
    try:
        history = json.loads((folder / "mysql_upgrade_history").read_text(encoding="utf-8"))
        return str(history["upgrade_history"][-1]["version"])
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        pass
    try:
        text = (folder / "mysql_upgrade_info").read_text(encoding="utf-8")
    except OSError:
        return ""
    match = re.match(r"\d+\.\d+(?:\.\d+)?", text.strip())
    return match.group(0) if match else ""
