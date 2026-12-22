"""Starting, stopping and watching the local services.

Works like the server list in MAMP PRO: every service has its own port, data
folder and log, and the user's own databases are never touched.

The methods block, some of them for seconds, so call them from a worker thread.
"""

from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

from ..models import AppSettings
from ..paths import service_log_path, utc_now
from ..subprocess_security import _sanitize_subprocess_command
from .base import Installation, LocalService, ServiceProblem, service_env, version_key
from .folders import Choice, choose, data_folders, data_root, ready_folder, runtime_dir
from .homebrew import HOMEBREW_URL, HomebrewInstaller, install_command
from .process_info import (
    Listener,
    ServerProcess,
    allow_many_open_files,
    listener_on,
    start_time,
    works_in,
)
from .programs import brew_program, find_installations

_MAX_LOG_BYTES = 10 * 1024 * 1024
_POLL_SECONDS = 0.1

# Problems that status() looks up each time, so that they go away with their cause.
# The others happened once and stay until the next start or stop.
_LOOKED_UP = frozenset(
    {"not_installed", "program_broken", "data_version", "data_unknown", "port_in_use"}
)


class _Record:
    """What the manager knows about one service while the controller runs."""

    def __init__(self, service: LocalService) -> None:
        self.service = service
        # Held for a whole start or stop, so that they never overlap.
        self.operation = threading.Lock()
        # Held only while reading or changing the fields below.
        self.guard = threading.RLock()
        self.transition = ""
        self.process: Optional[ServerProcess] = None
        self.ready = False
        self.told_to_stop = False
        self.installation: Optional[Installation] = None
        self.folder: Optional[Path] = None
        self.problem: Optional[ServiceProblem] = None
        self.log_start = 0


class ServiceManager:
    def __init__(self, services: Sequence[LocalService]) -> None:
        self._records = {service.id: _Record(service) for service in services}
        self._homebrew = HomebrewInstaller()
        self._closing = threading.Event()

    @property
    def service_ids(self) -> List[str]:
        return list(self._records)

    # What the interface shows

    def overview(self, settings: AppSettings) -> Dict[str, Any]:
        return {
            "services": [self.status(service_id, settings) for service_id in self._records],
            "homebrew": {"installed": brew_program() is not None, "url": HOMEBREW_URL},
        }

    def status(self, service_id: str, settings: AppSettings) -> Dict[str, Any]:
        record = self._records[service_id]
        service = record.service
        state = self._observe(record)
        installations = find_installations(service)
        choice: Optional[Choice] = None
        obstacle: Optional[ServiceProblem] = None
        try:
            choice = choose(
                service, installations, settings.serviceVersions.get(service.id, "")
            )
        except ServiceProblem as problem:
            obstacle = problem

        with record.guard:
            process = record.process
            active = record.installation if process else None
            folder = record.folder if process else None
            shown_problem = record.problem
        if shown_problem is not None and shown_problem.code in _LOOKED_UP:
            shown_problem = None
        formulas = service.missing_formulas(installations)
        size = service.missing_size(formulas)
        install = self._homebrew.status(service.id)
        if not formulas:
            install["problem"] = None

        if not state and not installations:
            state = "installing" if install["running"] else "not_installed"
            # The state says it already. Data that needs a certain version is news.
            if obstacle is not None and obstacle.code != "not_installed":
                shown_problem = obstacle
        elif not state:
            shown_problem = shown_problem or obstacle or self._port_problem(service)
            state = "error" if shown_problem else "stopped"

        shown = active or (choice.installation if choice else None)
        folder = folder or (choice.folder if choice else data_root() / service.id)
        return {
            "id": service.id,
            "name": service.name,
            "kind": service.kind,
            "state": state,
            "problem": shown_problem.as_dict() if shown_problem else None,
            "startOnLaunch": service.id in settings.servicesOnLaunch,
            "version": shown.version if shown else "",
            "versions": _versions(service, installations, shown),
            "features": service.features(shown) if shown else [],
            "port": service.port,
            "pid": process.pid if process else None,
            "dataFolder": str(folder),
            "dataFolderExists": folder.is_dir(),
            "logPath": str(service_log_path(service.id)),
            "connection": service.connection(),
            "consoleUrl": service.console_url(shown) if shown else None,
            "install": {
                **install,
                "formulas": list(formulas),
                # Empty when it only works after we wrote our recipe.
                "command": "" if service.recipe else install_command(formulas),
                "downloadMegabytes": size.download,
                "diskMegabytes": size.disk,
            },
        }

    # What the user asks for

    def start(self, service_id: str, series: str = "") -> bool:
        """Start a service and wait until it answers. False when it was running already.

        The problem that is raised when it fails also stays visible in status().
        """
        record = self._records[service_id]
        with record.operation:
            if self._observe(record) == "running":
                return False
            return self._operate(record, "starting", lambda: self._start(record, series))

    def stop(self, service_id: str) -> bool:
        """Stop a service and wait until it has ended. False when it was not running."""
        record = self._records[service_id]
        with record.operation:
            if record.process is None and not self._adopt(record):
                record.problem = None
                return False
            return self._operate(record, "stopping", lambda: self._stop(record))

    def start_all(self, service_ids: Sequence[str], versions: Dict[str, str]) -> None:
        """Start several services side by side. Problems stay visible in status()."""
        self._side_by_side(service_ids, lambda name: self.start(name, versions.get(name, "")))

    def stop_all(self) -> None:
        self._side_by_side(self.service_ids, self.stop)

    def is_running(self, service_id: str) -> bool:
        return self._observe(self._records[service_id]) in ("starting", "running", "stopping")

    def forget_problem(self, service_id: str) -> None:
        self._records[service_id].problem = None

    def install(self, service_id: str) -> None:
        service = self._records[service_id].service
        formulas = service.missing_formulas(find_installations(service))
        if formulas:
            self._homebrew.begin(service, formulas)

    def cancel_install(self, service_id: str) -> None:
        self._homebrew.cancel(service_id)

    # What projects need

    def port(self, service_id: str) -> int:
        return self._records[service_id].service.port

    def program(self, service_id: str, name: str) -> Optional[str]:
        """The path of a client program such as `psql`, from the installation that the
        server runs from. Their versions then match."""
        record = self._records.get(service_id)
        if record is None:
            return None
        with record.guard:
            installation = record.installation if record.process else None
        if installation is None:
            copies = find_installations(record.service)
            installation = next((item for item in copies if not item.broken), None)
        if installation is None:
            return None
        candidate = installation.bin_dir / name
        return str(candidate) if candidate.is_file() else None

    # The life of the controller

    def open(self) -> None:
        """Take over servers that an earlier controller left running, for example
        because it crashed."""
        self._closing.clear()
        allow_many_open_files()
        for record in self._records.values():
            with record.operation:
                if record.process is None:
                    self._adopt(record)

    def begin_shutdown(self) -> None:
        """Ask every server to stop. Returns at once: the desktop app ends the
        controller after three seconds, and what matters is that each server got
        its signal. They finish on their own."""
        self._closing.set()
        self._homebrew.cancel_all()
        for record in self._records.values():
            self._tell_to_stop(record)

    def finish_shutdown(self, timeout: float) -> None:
        """Wait for the servers to end. Those that need longer are left to finish: a
        database is never killed."""
        deadline = time.monotonic() + timeout
        for record in self._records.values():
            process = record.process
            while process is not None and process.alive() and time.monotonic() < deadline:
                time.sleep(_POLL_SECONDS)
            if process is not None and not process.alive():
                self._release(record)

    # Internals

    def _observe(self, record: _Record) -> str:
        """The state as far as a server process or a running operation decides it, or
        an empty string. Notices servers that ended on their own."""
        with record.guard:
            if record.transition:
                return record.transition
            process, ready, installation = record.process, record.ready, record.installation
            folder, told_to_stop = record.folder, record.told_to_stop
        if process is None or installation is None or folder is None:
            return ""
        if process.alive():
            if told_to_stop:
                return "stopping"
            if ready:
                return "running"
            if not record.service.is_ready(installation, folder):
                return "starting"
            with record.guard:
                if record.process is process:
                    record.ready = True
                    record.problem = None
            return "running"
        with record.guard:
            if record.process is process and not record.transition:
                self._release(record)
                record.problem = None
                if told_to_stop:
                    return ""
                detail = self._recent_log(record)
                record.problem = ServiceProblem(
                    "stopped_unexpectedly",
                    f"{record.service.name} stopped unexpectedly. {detail}".strip(),
                    detail=detail,
                )
        return ""

    def _operate(self, record: _Record, transition: str, action: Callable[[], bool]) -> bool:
        with record.guard:
            record.transition = transition
            record.problem = None
        try:
            return action()
        except ServiceProblem as problem:
            record.problem = problem
            raise
        except (OSError, RuntimeError) as exc:
            record.problem = ServiceProblem(
                "failed", f"{record.service.name}: {exc}", detail=str(exc)
            )
            raise record.problem from exc
        finally:
            with record.guard:
                record.transition = ""

    def _start(self, record: _Record, series: str) -> bool:
        service = record.service
        self._refuse_when_closing()
        if record.process is None:
            self._adopt(record)
        if record.told_to_stop:
            self._wait_until_ended(record)
        elif record.process is not None and self._wait_until_ready(record):
            # It was running already, or still starting. When it ended instead, it was
            # finishing the shutdown of an earlier controller, and starts again below.
            return False
        problem = self._port_problem(service)
        if problem is not None:
            raise problem

        choice = choose(service, find_installations(service), series)
        folder = ready_folder(service, choice)
        self._refuse_when_closing()
        self._launch(record, choice.installation, folder)
        if self._wait_until_ready(record):
            return True
        detail = self._recent_log(record)
        raise ServiceProblem(
            "start_failed", f"{service.name} stopped while it was starting. {detail}", detail=detail
        )

    def _launch(self, record: _Record, installation: Installation, folder: Path) -> None:
        service = record.service
        service.prepare(installation, folder)
        runtime_dir().mkdir(mode=0o700, parents=True, exist_ok=True)
        env = {**service_env(installation.bin_dir), **service.environment(folder)}
        command = _sanitize_subprocess_command(
            service.command(installation, folder, runtime_dir()), folder, env
        )
        log_path = service_log_path(service.id)
        _rotate(log_path)
        with open(log_path, "ab") as log:
            log.write(f"\n# DJAMP PRO start {utc_now()}\n# {' '.join(command)}\n".encode("utf-8"))
            log.flush()
            log_start = log.tell()
            # Not an asyncio process: asyncio kills a child that is still running when
            # the controller ends, and a database needs time to finish.
            child = subprocess.Popen(
                command,
                cwd=str(folder),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                # Ctrl+C in the controller's terminal is for the controller, which then
                # stops the servers in the right order.
                start_new_session=True,
            )
        with record.guard:
            record.process = ServerProcess.from_child(child)
            record.ready = False
            record.installation = installation
            record.folder = folder
            record.log_start = log_start
        self._write_note(record)

    def _wait_until_ready(self, record: _Record) -> bool:
        """False when the server ended instead."""
        service, process = record.service, record.process
        installation, folder = record.installation, record.folder
        if process is None or installation is None or folder is None:
            return False
        deadline = time.monotonic() + service.start_timeout
        while process.alive():
            # First, because begin_shutdown() may have run just before this server
            # existed. Nobody else would stop it then.
            if self._closing.is_set():
                self._tell_to_stop(record)
                self._refuse_when_closing()
            if service.is_ready(installation, folder):
                with record.guard:
                    record.ready = True
                return True
            if time.monotonic() > deadline:
                # Left running. After a crash a database can need minutes to check its
                # data, and status() notices when it is done.
                raise ServiceProblem(
                    "start_timeout",
                    f"{service.name} has not answered yet after {service.start_timeout:.0f} "
                    "seconds. It is still starting. Its log says more.",
                    seconds=int(service.start_timeout),
                )
            self._closing.wait(_POLL_SECONDS)
        self._release(record)
        return False

    def _stop(self, record: _Record) -> bool:
        self._tell_to_stop(record)
        self._wait_until_ended(record)
        return True

    def _tell_to_stop(self, record: _Record) -> None:
        with record.guard:
            process = record.process
            record.told_to_stop = process is not None
        if process is None:
            return
        process.send(record.service.stop_signal)
        try:
            # The app may be opened again before the server has ended. The next controller
            # then knows that this end is not a crash.
            self._write_note(record)
        except OSError:
            pass

    def _wait_until_ended(self, record: _Record) -> None:
        service, process = record.service, record.process
        deadline = time.monotonic() + service.stop_timeout
        while process is not None and process.alive():
            if time.monotonic() > deadline:
                raise ServiceProblem(
                    "stop_timeout",
                    f"{service.name} is still shutting down after {service.stop_timeout:.0f} "
                    "seconds. Its log says more.",
                    seconds=int(service.stop_timeout),
                )
            time.sleep(_POLL_SECONDS)
        self._release(record)

    def _adopt(self, record: _Record) -> bool:
        """Take over our own server from an earlier controller. The note it left behind
        identifies it. Older versions left none, but their servers work in our data
        folder as well."""
        service = record.service
        note = _read_json(self._note_path(service))
        process: Optional[ServerProcess] = None
        folder = data_root() / service.id
        installation: Optional[Installation] = None
        told_to_stop = False
        if note is not None:
            if start_time(note["pid"]) == note["started"]:
                process = ServerProcess(note["pid"], note["started"])
                told_to_stop = note["stopping"]
                folder = Path(note["folder"])
                installation = Installation(
                    Path(note["programs"]), note["version"], service.series(note["version"])
                )
        if process is None:
            listener = listener_on(service.port)
            if listener is None or listener.pid is None or not works_in(listener.pid, folder):
                return False
            started = start_time(listener.pid)
            copies = [item for item in find_installations(service) if not item.broken]
            if service.data_tied_to_series:
                series = service.data_series(folder)
                copies = [item for item in copies if item.series == series]
            if started is None or not copies:
                return False
            process = ServerProcess(listener.pid, started)
            installation = copies[0]
        with record.guard:
            record.process = process
            record.ready = False
            record.told_to_stop = told_to_stop
            record.installation = installation
            record.folder = folder
            record.log_start = _size(service_log_path(service.id))
        self._write_note(record)
        return True

    def _release(self, record: _Record) -> None:
        """Forget a server that has ended."""
        with record.guard:
            record.process = None
            record.ready = False
            record.told_to_stop = False
        self._note_path(record.service).unlink(missing_ok=True)

    def _side_by_side(self, service_ids: Sequence[str], action: Callable[[str], Any]) -> None:
        def quietly(service_id: str) -> None:
            try:
                action(service_id)
            except ServiceProblem:
                pass

        known = [service_id for service_id in service_ids if service_id in self._records]
        if known:
            with ThreadPoolExecutor(max_workers=len(known)) as pool:
                list(pool.map(quietly, known))

    def _port_problem(self, service: LocalService) -> Optional[ServiceProblem]:
        for port in (service.port, *service.other_ports):
            listener = listener_on(port)
            if listener is not None:
                return _port_in_use(service, port, listener)
        return None

    def _refuse_when_closing(self) -> None:
        if self._closing.is_set():
            raise ServiceProblem("closing", "DJAMP PRO is closing.")

    def _recent_log(self, record: _Record) -> str:
        """The last lines the server wrote in this run."""
        try:
            with open(service_log_path(record.service.id), "rb") as log:
                log.seek(max(record.log_start, os.fstat(log.fileno()).st_size - 8000))
                return record.service.explain(log.read().decode("utf-8", errors="replace"))
        except OSError:
            return ""

    @staticmethod
    def _note_path(service: LocalService) -> Path:
        return runtime_dir() / f"{service.id}.json"

    def _write_note(self, record: _Record) -> None:
        process, installation = record.process, record.installation
        if process is None or installation is None:
            return
        note = {
            "pid": process.pid,
            "started": process.started,
            "folder": str(record.folder),
            "programs": str(installation.bin_dir),
            "version": installation.version,
            "stopping": record.told_to_stop,
        }
        target = self._note_path(record.service)
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        unfinished = target.with_suffix(".tmp")
        unfinished.write_text(json.dumps(note), encoding="utf-8")
        unfinished.replace(target)


def _port_in_use(service: LocalService, port: int, listener: Listener) -> ServiceProblem:
    owner = f"{listener.name} (PID {listener.pid})" if listener.pid else "another program"
    return ServiceProblem(
        "port_in_use",
        f"{service.name} needs port {port}, which is used by {owner}.",
        port=port,
        process=listener.name,
        pid=listener.pid,
    )


def _versions(
    service: LocalService, installations: Sequence[Installation], shown: Optional[Installation]
) -> List[Dict[str, Any]]:
    """What the version menu offers: installed versions, and ones that only left data."""
    rows: Dict[str, Dict[str, Any]] = {}
    # Preferred copies come first in `installations`, and here the last one counts.
    for item in reversed([item for item in installations if not item.broken]):
        rows[item.series] = {
            "series": item.series,
            "version": item.version,
            "installed": True,
            "hasData": False,
            "selected": shown is not None and item.series == shown.series,
            "features": service.features(item),
        }
    if service.data_tied_to_series:
        for series in data_folders(service):
            row = rows.setdefault(
                series,
                {
                    "series": series,
                    "version": "",
                    "installed": False,
                    "hasData": True,
                    "selected": False,
                    "features": [],
                },
            )
            row["hasData"] = True
    return sorted(rows.values(), key=lambda row: version_key(row["series"]), reverse=True)


def _rotate(log_path: Path) -> None:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    if _size(log_path) > _MAX_LOG_BYTES:
        log_path.replace(log_path.with_suffix(".log.1"))


def _size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def _read_json(path: Path) -> Optional[Dict[str, Any]]:
    try:
        note = json.loads(path.read_text(encoding="utf-8"))
        return {
            "pid": int(note["pid"]),
            "started": str(note["started"]),
            "folder": str(note["folder"]),
            "programs": str(note["programs"]),
            "version": str(note["version"]),
            "stopping": note.get("stopping") is True,
        }
    except (OSError, ValueError, KeyError, TypeError):
        return None
