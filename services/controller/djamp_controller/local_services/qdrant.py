"""Qdrant, with its dashboard."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from .base import HOST, Installation, LocalService, Size, web_page_answers
from .homebrew import OWN_TAP

_RECIPE = """\
# Written by DJAMP PRO when Install was pressed, because Homebrew itself does not have
# Qdrant. The files are the ones the Qdrant project publishes.
class Qdrant < Formula
  desc "Vector database and vector search engine"
  homepage "https://qdrant.tech/"
  version "1.21.0"
  license "Apache-2.0"

  on_arm do
    url "https://github.com/qdrant/qdrant/releases/download/v1.21.0/qdrant-aarch64-apple-darwin.tar.gz"
    sha256 "42fa18e85665494fa2df53581f7ef109a3a80b09ff3442e635ca7968cf1ee7b7"
  end

  on_intel do
    url "https://github.com/qdrant/qdrant/releases/download/v1.21.0/qdrant-x86_64-apple-darwin.tar.gz"
    sha256 "d76176e76870bcaac26305c618dcd5fa8949e88f0961c518127f75337be8dd46"
  end

  depends_on :macos

  resource "web-ui" do
    url "https://github.com/qdrant/qdrant-web-ui/releases/download/v0.2.22/dist-qdrant.zip"
    sha256 "03065a1117372609a0c12784c863138267721a74979eb69271627b7053b969eb"
  end

  def install
    bin.install "qdrant"
    (pkgshare/"static").install resource("web-ui")
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/qdrant --version")
  end
end
"""


class QdrantService(LocalService):
    id = "qdrant"
    name = "Qdrant"
    kind = "vector"
    program = "qdrant"
    kegs = ("qdrant",)
    formulas = (f"{OWN_TAP}/qdrant",)
    recipe = _RECIPE
    size = Size(download=40, disk=95)
    # It waits up to 30 seconds for clients that are still connected.
    stop_timeout = 40.0

    def __init__(self, port: int, grpc_port: int) -> None:
        super().__init__(port)
        self.grpc_port = grpc_port
        self.other_ports = (grpc_port,)

    def parse_version(self, output: str) -> str:
        match = re.match(r"qdrant (\d+(?:\.\d+)+)", output)
        return match.group(1) if match else ""

    def prepare(self, installation: Installation, folder: Path) -> None:
        dashboard = _dashboard(installation)
        settings = {
            "telemetry_disabled": True,
            "storage": {
                "storage_path": str(folder / "storage"),
                "snapshots_path": str(folder / "snapshots"),
            },
            "service": {
                "host": HOST,
                "http_port": self.port,
                "grpc_port": self.grpc_port,
                # On by default, and then any website could read the data through the
                # user's browser.
                "enable_cors": False,
                "enable_static_content": dashboard is not None,
                **({"static_content_dir": str(dashboard)} if dashboard else {}),
            },
        }
        # JSON is valid YAML, and it settles how special characters in a path are written.
        self._config(folder).write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")

    def command(self, installation: Installation, folder: Path, runtime_dir: Path) -> List[str]:
        program = str(installation.bin_dir / self.program)
        return [program, "--config-path", str(self._config(folder))]

    def is_ready(self, installation: Installation, folder: Path) -> bool:
        return web_page_answers(self.port, "/readyz")

    def connection(self) -> Dict[str, Any]:
        url = f"http://{HOST}:{self.port}"
        return {
            "host": HOST,
            "port": self.port,
            "user": "",
            "password": "",
            "database": "",
            "url": url,
            "python": "from qdrant_client import QdrantClient\n\n"
            f'client = QdrantClient(url="{url}", grpc_port={self.grpc_port})',
        }

    def console_url(self, installation: Installation) -> Optional[str]:
        return f"http://{HOST}:{self.port}/dashboard" if _dashboard(installation) else None

    @staticmethod
    def _config(folder: Path) -> Path:
        return folder / "config.yaml"


def _dashboard(installation: Installation) -> Optional[Path]:
    """The dashboard's files. Only our own recipe installs them."""
    static = installation.bin_dir.parent / "share" / "qdrant" / "static"
    return static if (static / "index.html").is_file() else None
