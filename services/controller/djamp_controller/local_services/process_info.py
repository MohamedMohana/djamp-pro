"""Identifying server processes: ours, and whoever else holds a port.

A process ID alone is not enough to stop a server that an earlier controller
started, because the system reuses IDs. Together with the time the process started
it is unique.
"""

from __future__ import annotations

import os
import re
import signal
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Optional

from ..paths import paths
from ..processes import _is_port_open
from ..subprocess_security import _run_blocking
from .base import HOST

# Fixed so that start times compare equal whatever the user's language and time
# zone are now.
_PS_ENV: Dict[str, str] = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C", "TZ": "UTC"}

_PS_LINE = re.compile(r"^\s*(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s*(.*)$", re.DOTALL)


@dataclass(frozen=True)
class ProcessInfo:
    started: str
    command: str


@dataclass(frozen=True)
class Listener:
    """The program that accepts connections on a port. `pid` is None when it
    belongs to another user, which `lsof` does not reveal."""

    pid: Optional[int]
    name: str


def describe_process(pid: int) -> Optional[ProcessInfo]:
    """None when there is no such process, or when it already ended."""
    # One -o per column: how a list such as "stat=,command=" is read differs between
    # systems.
    columns = ["-o", "stat=", "-o", "lstart=", "-o", "command="]
    result = _run_blocking(
        ["ps", "-ww", *columns, "-p", str(int(pid))], paths()["home"], _PS_ENV, timeout=5
    )
    match = _PS_LINE.match(result.output) if result.success else None
    if match is None or match.group(1).startswith("Z"):
        return None
    return ProcessInfo(started=" ".join(match.group(2).split()), command=match.group(3).strip())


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
        info = describe_process(child.pid)
        return cls(child.pid, info.started if info else "", child)

    @property
    def exit_code(self) -> Optional[int]:
        """Known only for servers this controller started."""
        return self._child.poll() if self._child is not None else None

    def alive(self) -> bool:
        if self._child is not None:
            return self._child.poll() is None
        info = describe_process(self.pid)
        return info is not None and info.started == self.started

    def send(self, stop_signal: signal.Signals) -> None:
        # alive() right before signalling: the ID could belong to someone else by now.
        if not self.alive():
            return
        try:
            os.kill(self.pid, stop_signal)
        except ProcessLookupError:
            pass
