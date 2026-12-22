"""OpenSearch, for full-text search. Homebrew builds it without plugins, so it cannot
search vectors unless the user adds the k-NN plugin."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Dict, List

from .base import HOST, Installation, LocalService, Size, last_lines, web_page_answers

# Everything goes to the output, which is the log that DJAMP PRO shows.
_LOGGING = """\
status = error
appender.console.type = Console
appender.console.name = console
appender.console.layout.type = PatternLayout
appender.console.layout.pattern = [%d{ISO8601}][%-5p][%-25c{1.}] %marker%m%n
rootLogger.level = info
rootLogger.appenderRef.console.ref = console
"""

# Java options that decide about memory, or write files into Homebrew's folders.
_REPLACED_OPTIONS = re.compile(r"-Xm[sx]|-Xlog|HeapDump|ErrorFile")


class OpenSearchService(LocalService):
    id = "opensearch"
    name = "OpenSearch"
    kind = "search"
    program = "opensearch"
    kegs = ("opensearch",)
    formulas = ("opensearch",)
    # Half of it is Java.
    size = Size(download=450, disk=840)
    version_from_folder = True
    start_timeout = 120.0
    stop_timeout = 60.0

    def __init__(self, port: int, transport_port: int) -> None:
        super().__init__(port)
        self.other_ports = (transport_port,)

    def environment(self, folder: Path) -> Dict[str, str]:
        # The only way to give it another settings folder than the one in Homebrew, which
        # belongs to a server that the user may run.
        return {"OPENSEARCH_PATH_CONF": str(self._config(folder))}

    def prepare(self, installation: Installation, folder: Path) -> None:
        settings = {
            "cluster.name": "djamp-pro",
            "node.name": "djamp-pro",
            "path.data": str(folder / "data"),
            "path.logs": str(folder / "logs"),
            "network.host": HOST,
            "http.port": self.port,
            "transport.port": self.other_ports[0],
            # Never look for other servers to work with.
            "discovery.type": "single-node",
            # By default it stops accepting data when 95% of the disk is in use. On a
            # laptop that is normal, and there is still plenty of room.
            "cluster.routing.allocation.disk.watermark.low": "2gb",
            "cluster.routing.allocation.disk.watermark.high": "1gb",
            "cluster.routing.allocation.disk.watermark.flood_stage": "500mb",
        }
        files = {
            # JSON is valid YAML.
            "opensearch.yml": json.dumps(settings, indent=2) + "\n",
            "jvm.options": _java_options(installation),
            "log4j2.properties": _LOGGING,
        }
        config = self._config(folder)
        config.mkdir(mode=0o700, exist_ok=True)
        for name, text in files.items():
            (config / name).write_text(text, encoding="utf-8")

    def command(self, installation: Installation, folder: Path, runtime_dir: Path) -> List[str]:
        return [str(installation.bin_dir / self.program)]

    def is_ready(self, installation: Installation, folder: Path) -> bool:
        # "Yellow" means that all data can be read and written. After a start it takes a
        # moment to open the existing data. The address answers before that.
        return web_page_answers(
            self.port, "/_cluster/health?wait_for_status=yellow&timeout=500ms"
        )

    def connection(self) -> Dict[str, Any]:
        url = f"http://{HOST}:{self.port}"
        return {
            "host": HOST,
            "port": self.port,
            "user": "",
            "password": "",
            "database": "",
            "url": url,
            "python": f'from opensearchpy import OpenSearch\n\nclient = OpenSearch("{url}")',
        }

    def features(self, installation: Installation) -> List[Dict[str, Any]]:
        plugin = installation.bin_dir.parent / "libexec" / "plugins" / "opensearch-knn"
        return [
            {"id": "knn", "name": "Vector search", "available": plugin.is_dir(), "version": ""}
        ]

    def explain(self, output: str) -> str:
        # The reason comes first, followed by pages of Java calls.
        reasons = [line for line in output.splitlines() if re.match(r"\S+(Exception|Error): ", line)]
        return last_lines(reasons[-1] if reasons else output)

    @staticmethod
    def _config(folder: Path) -> Path:
        return folder / "config"


def _java_options(installation: Installation) -> str:
    """The options that this version of OpenSearch was published with, except for memory
    and log files. They change from version to version, so they are not repeated here."""
    keg = installation.bin_dir.parent
    published = keg / ".bottle" / "etc" / "opensearch" / "jvm.options"
    if not published.is_file():
        # Homebrew built it on this Mac.
        published = keg / "libexec" / "config" / "jvm.options"
    options = [
        line
        for line in published.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#") and not _REPLACED_OPTIONS.search(line)
    ]
    # It starts small and takes up to 1 GB when it has work to do.
    options += ["-Xms256m", "-Xmx1g", "-XX:ErrorFile=${OPENSEARCH_TMPDIR}/java-error-%p.log"]
    return "\n".join(options) + "\n"
