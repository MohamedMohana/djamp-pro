"""What a local service is.

A definition only says what is particular to one service: which program to run,
with which arguments, on which port, how to tell that it answers, and how to stop
it. Finding the program, starting and stopping it, and reporting its state work
the same way for every service and live in manager.py.
"""

from __future__ import annotations

import http.client
import os
import platform
import re
import signal
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, FrozenSet, List, NamedTuple, Optional, Sequence, Tuple

HOST = "127.0.0.1"

# Database programs refuse to start, or create data that cannot hold Arabic text,
# when no UTF-8 locale is set. An app opened from Finder has none.
_LOCALE = "en_US.UTF-8" if platform.system() == "Darwin" else "C.UTF-8"


class ServiceProblem(Exception):
    """Something the user has to know, in a form the interface can translate.

    `code` and `params` are the contract with the interface. `message` is the
    English text for logs and for callers that only show text.
    """

    def __init__(self, code: str, message: str, **params: Any) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.params = params

    def as_dict(self) -> Dict[str, Any]:
        return {"code": self.code, "message": self.message, "params": self.params}


@dataclass(frozen=True)
class Installation:
    """One copy of a service's programs on this computer."""

    bin_dir: Path
    version: str
    # Versions that can share a data folder have the same series, such as "18"
    # for every PostgreSQL 18.x.
    series: str
    # The Homebrew formula it belongs to. Empty for a copy found on PATH.
    formula: str = ""
    # Why the program does not run. Empty when it does.
    broken: str = ""


class Size(NamedTuple):
    """Megabytes on a Mac that has nothing of it yet, with everything it depends on."""

    download: int
    disk: int


def version_key(version: str) -> Tuple[int, ...]:
    return tuple(int(part) for part in re.findall(r"\d+", version)[:4])


def service_env(bin_dir: Path) -> Dict[str, str]:
    """A small, fixed environment for database programs.

    Variables such as PGDATA, PGPORT or MYSQL_HOME from the user's shell would
    point these programs at the user's own databases.
    """
    env = {
        "PATH": os.pathsep.join([str(bin_dir), "/usr/bin", "/bin", "/usr/sbin", "/sbin"]),
        "LC_ALL": _LOCALE,
    }
    for key in ("HOME", "USER", "LOGNAME", "TMPDIR"):
        value = os.environ.get(key)
        if value:
            env[key] = value
    return env


def web_page_answers(port: int, path: str) -> bool:
    """Whether a server on this computer answers a web request without an error."""
    connection = http.client.HTTPConnection(HOST, port, timeout=1)
    try:
        connection.request("GET", path)
        return connection.getresponse().status == 200
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def last_lines(text: str, count: int = 3, limit: int = 500) -> str:
    """The end of a program's output, short enough to show in a message."""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return "\n".join(lines[-count:])[-limit:]


class LocalService:
    """Base class for service definitions. Subclasses set the attributes and
    override the methods where their service differs."""

    id: str
    name: str
    # Groups the services in the interface: "database", "cache", "vector", "search".
    kind: str
    # File name of the server program inside its bin directory.
    program: str
    # Names the service can have below Homebrew's `opt` directory (glob patterns).
    kegs: Tuple[str, ...]
    # What the Install button asks Homebrew for, and roughly how much space that takes.
    formulas: Tuple[str, ...]
    size: Size
    # Our own Homebrew recipe, for a service that Homebrew does not have.
    recipe: str = ""
    # Read the version from the name of Homebrew's folder, because the program needs
    # seconds to print it.
    version_from_folder: bool = False
    # Ports the server opens besides its main one.
    other_ports: Tuple[int, ...] = ()
    stop_signal: signal.Signals = signal.SIGTERM
    start_timeout: float = 30.0
    stop_timeout: float = 30.0
    # Whether a data folder only works with the series that created it.
    data_tied_to_series: bool = False
    # Files an earlier, failed start can leave in a folder that has no data yet.
    leftovers: FrozenSet[str] = frozenset()

    def __init__(self, port: int) -> None:
        self.port = port

    def parse_version(self, output: str) -> str:
        """The version in the output of `<program> --version`, or an empty string
        when the program is not this service."""
        raise NotImplementedError

    def series(self, version: str) -> str:
        return version.split(".", 1)[0]

    def data_series(self, folder: Path) -> Optional[str]:
        """The series that wrote a data folder: None when the folder has no data,
        an empty string when it has data but does not say from which version."""
        return None

    def create_data(self, installation: Installation, folder: Path) -> None:
        """Fill an empty folder with a new, empty database."""

    def prepare(self, installation: Installation, folder: Path) -> None:
        """Write the files the server reads at start. Called before every start."""

    def environment(self, folder: Path) -> Dict[str, str]:
        """Variables the server needs besides the usual ones."""
        return {}

    def command(self, installation: Installation, folder: Path, runtime_dir: Path) -> List[str]:
        raise NotImplementedError

    def is_ready(self, installation: Installation, folder: Path) -> bool:
        """Whether the server answers its clients. An open port is not enough. `folder` is
        its data folder."""
        raise NotImplementedError

    def connection(self) -> Dict[str, Any]:
        """What a client needs to connect, and how that looks in Python."""
        raise NotImplementedError

    def console_url(self, installation: Installation) -> Optional[str]:
        """The address of the web console the service brings along, if it has one."""
        return None

    def explain(self, output: str) -> str:
        """The part of a failed program's output that says why it failed."""
        return last_lines(output)

    def features(self, installation: Installation) -> List[Dict[str, Any]]:
        """Optional parts worth showing, such as pgvector, and whether they are there."""
        return []

    def preference(self, installation: Installation) -> Tuple[Any, ...]:
        """Sort key for choosing between several installed copies. The highest wins."""
        return version_key(installation.version)

    def missing_formulas(self, installations: Sequence[Installation]) -> Tuple[str, ...]:
        """What to ask Homebrew for to make this service complete."""
        return () if installations else self.formulas

    def missing_size(self, formulas: Sequence[str]) -> Size:
        """The space those need."""
        return self.size
