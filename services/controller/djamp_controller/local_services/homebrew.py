"""Installing a service with Homebrew, when the user presses Install.

Nothing here runs on its own, and what is installed is fixed in the service
definitions. A request can only name the service.
"""

from __future__ import annotations

import os
import re
import shutil
import signal
import stat
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from ..paths import _tail_file, paths, service_log_path
from ..subprocess_security import _run_blocking, _sanitize_subprocess_command
from .base import LocalService, ServiceProblem, last_lines
from .programs import brew_program, find_installations

HOMEBREW_URL = "https://brew.sh"

# Where the recipes go for services that Homebrew itself does not have: a collection
# ("tap") that only exists in the user's Homebrew. It is named after our GitHub account
# because Homebrew looks there for a collection that is missing on the computer.
OWN_TAP = "mohamedmohana/djamp"

# Install what was asked for and leave everything else on the Mac as it is. By
# default Homebrew would also upgrade other programs that share a library with the
# new one, which can be a running database, and remove old versions.
_BREW_SETTINGS = {
    "HOMEBREW_NO_INSTALL_UPGRADE": "1",
    "HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK": "1",
    "HOMEBREW_NO_INSTALL_CLEANUP": "1",
    "HOMEBREW_NO_ASK": "1",
    "HOMEBREW_NO_ENV_HINTS": "1",
    "HOMEBREW_NO_COLOR": "1",
    "HOMEBREW_NO_EMOJI": "1",
}

# Passed on so that an install works behind a proxy.
_PASSED_ON = re.compile(
    r"HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_\w+|HOMEBREW_\w+|(?:https?|all|no)_proxy", re.IGNORECASE
)


class _Job:
    def __init__(self, formulas: Tuple[str, ...], log: Path) -> None:
        self.formulas = formulas
        self.log = log
        self.running = True
        # Whether its turn has come.
        self.begun = False
        self.cancelled = False
        self.process: Optional["subprocess.Popen[bytes]"] = None
        # Where Homebrew puts what it downloads for this job.
        self.downloads: Optional[Path] = None
        self.problem: Optional[ServiceProblem] = None


def install_command(formulas: Tuple[str, ...]) -> str:
    """The command as the user would type it."""
    return " ".join(["brew", "install", *formulas]) if formulas else ""


class HomebrewInstaller:
    """Runs `brew install` in the background, one at a time."""

    def __init__(self) -> None:
        self._jobs: Dict[str, _Job] = {}
        self._jobs_lock = threading.Lock()
        self._turn = threading.Lock()

    def begin(self, service: LocalService, formulas: Tuple[str, ...]) -> None:
        """Returns at once. How it goes, and what stands in its way, is in status()."""
        with self._jobs_lock:
            current = self._jobs.get(service.id)
            if current is not None and current.running:
                return
            job = _Job(formulas, service_log_path(f"{service.id}-install"))
            self._jobs[service.id] = job
            try:
                brew = _homebrew_with_space_for(service, formulas)
            except ServiceProblem as problem:
                job.problem = problem
                job.running = False
                return
        threading.Thread(
            target=self._run, args=(brew, service, job), name=f"install-{service.id}", daemon=True
        ).start()

    def cancel(self, service_id: str) -> None:
        with self._jobs_lock:
            job = self._jobs.get(service_id)
            if job is None or not job.running:
                return
            job.cancelled = True
            if not job.begun:
                job.running = False
        _interrupt(job)

    def cancel_all(self) -> None:
        for service_id in list(self._jobs):
            self.cancel(service_id)

    def status(self, service_id: str) -> Dict[str, Any]:
        with self._jobs_lock:
            job = self._jobs.get(service_id)
        running = job is not None and job.running
        problem = job.problem if job is not None else None
        return {
            "running": running,
            "step": _step(job) if job is not None and running else "",
            "downloadedMegabytes": _megabytes_in(job.downloads) if job is not None and running else 0,
            "problem": problem.as_dict() if problem else None,
        }

    def _run(self, brew: Path, service: LocalService, job: _Job) -> None:
        try:
            with self._turn:
                with self._jobs_lock:
                    if job.cancelled:
                        return
                    job.begun = True
                self._install(brew, service, job)
        except ServiceProblem as problem:
            job.problem = problem
        except (OSError, RuntimeError) as exc:
            job.problem = _install_failed(job, str(exc))
        finally:
            job.running = False

    def _install(self, brew: Path, service: LocalService, job: _Job) -> None:
        home = paths()["home"]
        env = {key: value for key, value in os.environ.items() if _PASSED_ON.fullmatch(key)}
        env.update(_BREW_SETTINGS)
        env["PATH"] = os.pathsep.join([str(brew.parent), "/usr/bin", "/bin", "/usr/sbin", "/sbin"])
        command = _sanitize_subprocess_command(
            [str(brew), "install", "--formula", *job.formulas], home, env
        )
        if service.recipe:
            _write_recipe(brew, service, env)
        job.log.parent.mkdir(parents=True, exist_ok=True)
        # Homebrew keeps what it downloaded for months. Here it goes into a folder that is
        # deleted afterwards, because it can be as large as the program itself.
        with tempfile.TemporaryDirectory(prefix="djamp-homebrew-") as downloads:
            _share_package_list(brew, Path(downloads), env)
            env["HOMEBREW_CACHE"] = downloads
            job.downloads = Path(downloads)
            with open(job.log, "wb") as log:
                log.write(f"$ {install_command(job.formulas)}\n".encode("utf-8"))
                log.flush()
                job.process = subprocess.Popen(
                    command,
                    cwd=str(home),
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    # Its own group, so that cancelling reaches the downloads it starts.
                    start_new_session=True,
                )
            if job.cancelled:
                _interrupt(job)
            exit_code = job.process.wait()
        if job.cancelled:
            return
        if exit_code != 0:
            raise _install_failed(job, _errors(job.log))
        if service.missing_formulas(find_installations(service)):
            raise _install_failed(job, f"Homebrew finished, but {service.name} was not found.")


def _homebrew_with_space_for(service: LocalService, formulas: Tuple[str, ...]) -> Path:
    brew = brew_program()
    if brew is None:
        raise ServiceProblem(
            "homebrew_missing",
            f"Homebrew is not installed. Get it from {HOMEBREW_URL}.",
            url=HOMEBREW_URL,
        )
    free = shutil.disk_usage(brew.parent).free // 1_000_000
    # Both at the same time: a download is deleted after it was installed.
    needed = sum(service.missing_size(formulas))
    if free < needed:
        raise ServiceProblem(
            "disk_full",
            f"{service.name} needs about {needed} MB, but only {free} MB are free on this Mac.",
            needed=needed,
            free=free,
        )
    return brew


def _share_package_list(brew: Path, downloads: Path, env: Dict[str, str]) -> None:
    """Let Homebrew go on using its list of packages and its own compiled code, which it
    would download and build again in an empty folder."""
    usual = _run_blocking([str(brew), "--cache"], paths()["home"], env, timeout=60)
    for name in ("api", "bootsnap"):
        shared = Path(usual.output.strip()) / name
        if usual.success and shared.is_absolute() and shared.is_dir():
            (downloads / name).symlink_to(shared)


def _write_recipe(brew: Path, service: LocalService, env: Dict[str, str]) -> None:
    """Put our own recipe where `brew install` looks for it. Homebrew downloads the
    files it names, compares their checksums and installs them, like any other recipe."""
    tap = _run_blocking([str(brew), "--repository", OWN_TAP], paths()["home"], env, timeout=60)
    folder = Path(tap.output.strip())
    if not tap.success or not folder.is_absolute():
        raise RuntimeError(last_lines(tap.error) or "Homebrew did not say where its recipes are.")
    recipe = folder / "Formula" / f"{service.formulas[0].rpartition('/')[2]}.rb"
    recipe.parent.mkdir(parents=True, exist_ok=True)
    recipe.write_text(service.recipe, encoding="utf-8")


def _install_failed(job: _Job, detail: str) -> ServiceProblem:
    formulas = " ".join(job.formulas)
    return ServiceProblem(
        "install_failed",
        f"Homebrew could not install {formulas}: {detail}",
        formulas=formulas,
        detail=detail,
    )


def _interrupt(job: _Job) -> None:
    """What Ctrl+C does in a terminal. Homebrew cleans up after itself."""
    process = job.process
    if process is None or process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGINT)
    except (ProcessLookupError, PermissionError):
        pass


def _step(job: _Job) -> str:
    """How far a running install is: one of a few words that the interface translates."""
    if job.cancelled:
        return "cancelling"
    if job.process is None:
        return "preparing" if job.begun else "waiting"
    # Homebrew prints "==> Fetching downloads for: ..." and then "==> Pouring ...".
    text = _tail_file(job.log, 200_000)
    if re.search(r"^==> (?:Pouring|Installing) ", text, re.MULTILINE):
        return "installing"
    return "downloading" if re.search(r"^==> Fetching ", text, re.MULTILINE) else "preparing"


def _megabytes_in(folder: Optional[Path]) -> int:
    """What was downloaded so far, unfinished files included. Links are not followed: the
    package list that Homebrew shares with its usual folder is not part of it."""
    total = 0
    for directory, _, names in os.walk(folder or ""):
        for name in names:
            try:
                info = os.lstat(os.path.join(directory, name))
            except OSError:  # Renamed or deleted meanwhile.
                continue
            total += info.st_size if stat.S_ISREG(info.st_mode) else 0
    return total // 1_000_000


def _errors(log: Path) -> str:
    text = _tail_file(log, 8000)
    errors = [line for line in text.splitlines() if line.startswith("Error:")]
    return last_lines("\n".join(errors) if errors else text)
