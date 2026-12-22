"""Identifying server processes: ours, and whoever else holds a port.

A process ID alone is not enough to stop a server that an earlier controller
started, because the system reuses IDs. Together with the time the process started
it is unique.
"""

from __future__ import annotations

import os
import signal
import socket
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Optional

try:
    import resource
except ImportError:  # Windows has no such limits.
    resource = None  # type: ignore[assignment]

from ..paths import paths
from ..subprocess_security import _run_blocking
from .base import HOST

# Fixed so that start times compare equal whatever the user's language and time
# zone are now.
_PS_ENV: Dict[str, str] = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C", "TZ": "UTC"}


# Enough for a database with many tables or collections.
_OPEN_FILES = 10240


def allow_many_open_files() -> None:
    """Raise the number of files that this process, and every program it starts, may
    have open. An app opened from Finder gets 256."""
    if resource is None:
        return
    soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    wanted = _OPEN_FILES if hard == resource.RLIM_INFINITY else min(_OPEN_FILES, hard)
    if soft != resource.RLIM_INFINITY and soft < wanted:
        resource.setrlimit(resource.RLIMIT_NOFILE, (wanted, hard))


@dataclass(frozen=True)
class Listener:
    """The program that accepts connections on a port. `pid` is None when it
    belongs to another user, which `lsof` does not reveal."""

    pid: Optional[int]
    name: str


def _is_port_open(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.25)
        return sock.connect_ex(("127.0.0.1", int(port))) == 0


def start_time(pid: int) -> Optional[str]:
    """When the process started, as text to compare. None when there is no such
    process, or when it already ended."""
    # One -o per column: how a list such as "stat=,lstart=" is read differs between
    # systems.
    result = _run_blocking(
        ["ps", "-o", "stat=", "-o", "lstart=", "-p", str(int(pid))],
        paths()["home"],
        _PS_ENV,
        timeout=5,
    )
    state, _, started = result.output.strip().partition(" ")
    if not result.success or state.startswith("Z"):
        return None
    return " ".join(started.split()) or None


def listener_on(port: int) -> Optional[Listener]:
    """Who accepts connections on 127.0.0.1:<port>, or None when nobody does."""
    if not _is_port_open(port):
        return None
    result = _run_blocking(
        ["lsof", "-nP", f"-iTCP:{int(port)}", "-sTCP:LISTEN", "-F", "pcn"],
        paths()["home"],
        _PS_ENV,
        timeout=10,
    )
    pid: Optional[int] = None
    name = ""
    for line in result.output.splitlines():
        kind, value = line[:1], line[1:]
        if kind == "p" and value.isdigit():
            pid = int(value)
        elif kind == "c":
            name = value
        elif kind == "n" and pid is not None and value in (f"{HOST}:{port}", f"*:{port}"):
            return Listener(pid=pid, name=_program_name(pid) or name)
    return Listener(pid=None, name="")


def works_in(pid: int, folder: Path) -> bool:
    """Whether the process has this folder as its working directory. Every service is
    started in its data folder, and stays there."""
    try:
        wanted = folder.stat()
    except OSError:
        return False
    result = _run_blocking(
        ["lsof", "-a", "-p", str(int(pid)), "-d", "cwd", "-F", "Di"],
        paths()["home"],
        _PS_ENV,
        timeout=10,
    )
    # By number, because lsof writes special characters in a path its own way.
    found = {line[:1]: line[1:] for line in result.output.splitlines()}
    return (found.get("D"), found.get("i")) == (hex(wanted.st_dev), str(wanted.st_ino))


def _program_name(pid: int) -> str:
    """The full program name. `lsof` cuts it short."""
    result = _run_blocking(
        ["ps", "-ww", "-o", "comm=", "-p", str(int(pid))], paths()["home"], _PS_ENV, timeout=5
    )
    return Path(result.output.strip()).name if result.success else ""


class ServerProcess:
    """A running server: one this controller started, or one it found running."""

    def __init__(
        self, pid: int, started: str, child: Optional["subprocess.Popen[bytes]"] = None
    ) -> None:
        self.pid = pid
        self.started = started
        self._child = child

    @classmethod
    def from_child(cls, child: "subprocess.Popen[bytes]") -> "ServerProcess":
        return cls(child.pid, start_time(child.pid) or "", child)

    @property
    def exit_code(self) -> Optional[int]:
        """Known only for servers this controller started."""
        return self._child.poll() if self._child is not None else None

    def alive(self) -> bool:
        if self._child is not None:
            return self._child.poll() is None
        return start_time(self.pid) == self.started

    def send(self, stop_signal: signal.Signals) -> None:
        # alive() right before signalling: the ID could belong to someone else by now.
        if not self.alive():
            return
        try:
            os.kill(self.pid, stop_signal)
        except ProcessLookupError:
            pass
