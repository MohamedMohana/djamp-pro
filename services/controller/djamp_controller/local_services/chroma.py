"""Chroma, run by its own command line program."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, List

from .base import HOST, Installation, LocalService, Size, web_page_answers
from .homebrew import OWN_TAP

_RECIPE = """\
# Written by DJAMP PRO when Install was pressed, because Homebrew itself does not have
# Chroma. The files are the ones the Chroma project publishes.
class Chromadb < Formula
  desc "Vector database for AI applications"
  homepage "https://www.trychroma.com/"
  version "1.4.4"
  license "Apache-2.0"

  on_arm do
    url "https://github.com/chroma-core/chroma/releases/download/cli-1.4.4/chroma-macos-arm64"
    sha256 "3daa51a58f3792092e53b1a2ab574478665d07868fbd6cd6730a60a1794663e5"
  end

  on_intel do
    url "https://github.com/chroma-core/chroma/releases/download/cli-1.4.4/chroma-macos-intel"
    sha256 "cdd321ef684e6b86226faae4023c7b07a68ec1363460cecf9ac3ce5a843cff57"
  end

  keg_only "Homebrew has another program called chroma, which colors source code"

  depends_on :macos

  def install
    bin.install Dir["chroma-macos-*"].first => "chroma"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/chroma --version")
  end
end
"""


class ChromaService(LocalService):
    id = "chroma"
    name = "Chroma"
    kind = "vector"
    program = "chroma"
    # Not "chroma": in Homebrew that is a program that colors source code.
    kegs = ("chromadb",)
    formulas = (f"{OWN_TAP}/chromadb",)
    recipe = _RECIPE
    size = Size(download=60, disk=60)

    def parse_version(self, output: str) -> str:
        match = re.match(r"chroma (\d+(?:\.\d+)+)\s*$", output)
        return match.group(1) if match else ""

    def command(self, installation: Installation, folder: Path, runtime_dir: Path) -> List[str]:
        program = str(installation.bin_dir / self.program)
        return [program, "run", "--path", str(folder), "--host", HOST, "--port", str(self.port)]

    def is_ready(self, installation: Installation, folder: Path) -> bool:
        return web_page_answers(self.port, "/api/v2/heartbeat")

    def connection(self) -> Dict[str, Any]:
        return {
            "host": HOST,
            "port": self.port,
            "user": "",
            "password": "",
            "database": "",
            "url": f"http://{HOST}:{self.port}",
            "python": "import chromadb\n\n"
            f'client = chromadb.HttpClient(host="{HOST}", port={self.port})',
        }
