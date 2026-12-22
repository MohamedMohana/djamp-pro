"""PostgreSQL, with pgvector where the installed version has it."""

from __future__ import annotations

import getpass
import re
import signal
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple
from urllib.parse import quote

from ..subprocess_security import _run_blocking
from .base import (
    HOST,
    Installation,
    LocalService,
    ServiceProblem,
    Size,
    service_env,
    version_key,
)
from .programs import installed_formulas, program_output


class PostgresService(LocalService):
    id = "postgres"
    name = "PostgreSQL"
    kind = "database"
    program = "postgres"
    kegs = ("postgresql", "postgresql@*")
    # Homebrew builds pgvector for the newest PostgreSQL versions only.
    formulas = ("postgresql@18", "pgvector")
    size = Size(download=80, disk=250)
    # A "fast shutdown". SIGTERM would wait until every project has disconnected.
    stop_signal = signal.SIGINT
    data_tied_to_series = True

    def parse_version(self, output: str) -> str:
        match = re.search(r"\(PostgreSQL\)\s+(\d+(?:\.\d+)*)", output)
        return match.group(1) if match else ""

    def series(self, version: str) -> str:
        parts = version.split(".")
        return parts[0] if int(parts[0]) >= 10 else ".".join(parts[:2])

    def data_series(self, folder: Path) -> Optional[str]:
        try:
            return (folder / "PG_VERSION").read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            return None

    def create_data(self, installation: Installation, folder: Path) -> None:
        result = _run_blocking(
            [
                str(installation.bin_dir / "initdb"),
                "-D",
                str(folder),
                "--encoding=UTF8",
                "--auth-local=trust",
                "--auth-host=trust",
            ],
            folder,
            service_env(installation.bin_dir),
            timeout=120,
        )
        if not result.success:
            detail = self.explain(result.error or result.output)
            raise ServiceProblem(
                "create_failed",
                f"PostgreSQL could not create its data folder: {detail}",
                detail=detail,
            )

    def command(self, installation: Installation, folder: Path, runtime_dir: Path) -> List[str]:
        program = installation.bin_dir / self.program
        return [str(program), "-D", str(folder), "-p", str(self.port), "-h", HOST]

    def is_ready(self, installation: Installation, folder: Path) -> bool:
        # A client that asks too early leaves "FATAL: the database system is starting up" in
        # the log, which looks like a failure. So this looks at the server's own note first,
        # as `pg_ctl` does. Versions before 10 do not write it.
        noted = version_key(installation.version) >= (10,)
        if noted and _noted_state(folder) not in ("ready", "standby"):
            return False
        return _run_blocking(
            [
                str(installation.bin_dir / "pg_isready"),
                "-q",
                "-h",
                HOST,
                "-p",
                str(self.port),
                "-d",
                "postgres",
                "-t",
                "2",
            ],
            installation.bin_dir,
            service_env(installation.bin_dir),
            timeout=5,
        ).success

    def connection(self) -> Dict[str, Any]:
        # initdb names the administrator after the user who runs it.
        user = getpass.getuser()
        url = f"postgresql://{quote(user)}@{HOST}:{self.port}/postgres"
        return {
            "host": HOST,
            "port": self.port,
            "user": user,
            "password": "",
            "database": "postgres",
            "url": url,
            "python": f'import psycopg\n\nconnection = psycopg.connect("{url}")',
        }

    def features(self, installation: Installation) -> List[Dict[str, Any]]:
        version = self._vector_version(installation)
        return [
            {"id": "pgvector", "name": "pgvector", "available": bool(version), "version": version}
        ]

    def preference(self, installation: Installation) -> Tuple[Any, ...]:
        return (bool(self._vector_version(installation)), version_key(installation.version))

    def missing_formulas(self, installations: Sequence[Installation]) -> Tuple[str, ...]:
        if any(self._vector_version(item) for item in installations):
            return ()
        present = installed_formulas()
        return tuple(name for name in self.formulas if name not in present)

    def missing_size(self, formulas: Sequence[str]) -> Size:
        return self.size if self.formulas[0] in formulas else Size(download=1, disk=1)

    def _vector_version(self, installation: Installation) -> str:
        """The pgvector version this copy can load, or an empty string."""
        if installation.broken:
            return ""
        shared = program_output(installation.bin_dir / "pg_config", "--sharedir")
        if not shared.success:
            return ""
        control = Path(shared.output.strip()) / "extension" / "vector.control"
        try:
            text = control.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""
        match = re.search(r"default_version\s*=\s*'([^']+)'", text)
        return match.group(1) if match else "?"


def _noted_state(folder: Path) -> str:
    """How far a server is: the eighth line of the file it keeps while it runs."""
    try:
        text = (folder / "postmaster.pid").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    lines = text.splitlines()
    return lines[7].strip() if len(lines) > 7 else ""
