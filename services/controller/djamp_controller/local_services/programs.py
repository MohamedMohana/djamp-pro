"""Finding the programs of a service that are already on this computer.

DJAMP PRO does not bring its own copies of databases. It runs what Homebrew
installed, with its own port and data folder, so the user's own databases are not
involved.
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from ..models import CommandResult
from ..paths import paths
from ..subprocess_security import _find_allowed_executable, _run_blocking
from .base import Installation, LocalService, last_lines, service_env

# Apple silicon first, then Intel. A fixed list, because an app opened from Finder
# does not have Homebrew on its PATH.
HOMEBREW_PREFIXES: Tuple[Path, ...] = (Path("/opt/homebrew"), Path("/usr/local"))

_OUTPUT_CACHE: Dict[Tuple[str, int, int, Tuple[str, ...]], CommandResult] = {}
_OUTPUT_CACHE_LOCK = threading.Lock()


def program_output(program: Path, *args: str) -> CommandResult:
    """What a program prints for fixed arguments such as `--version`.

    Remembered until the program file changes, because the interface asks for the
    state of every service every few seconds. Failures are not remembered: a missing
    library can come back without a change to the program itself.
    """
    try:
        real = program.resolve(strict=True)
        stat = real.stat()
    except OSError as exc:
        return CommandResult(success=False, error=str(exc))
    key = (str(real), stat.st_mtime_ns, stat.st_size, args)
    with _OUTPUT_CACHE_LOCK:
        cached = _OUTPUT_CACHE.get(key)
    if cached is not None:
        return cached
    result = _run_blocking([str(program), *args], paths()["home"], service_env(program.parent), timeout=15)
    if result.success:
        with _OUTPUT_CACHE_LOCK:
            _OUTPUT_CACHE[key] = result
    return result


def brew_program() -> Optional[Path]:
    for prefix in HOMEBREW_PREFIXES:
        candidate = prefix / "bin" / "brew"
        if candidate.is_file():
            return candidate
    return None


def installed_formulas() -> List[str]:
    """Names below Homebrew's `opt` directory: every installed formula and its aliases."""
    names: List[str] = []
    for prefix in HOMEBREW_PREFIXES:
        try:
            names.extend(entry.name for entry in (prefix / "opt").iterdir())
        except OSError:
            continue
    return names


def _formula_of(keg: Path) -> str:
    """`opt/postgresql` can be another name for `Cellar/postgresql@18/18.7`."""
    real = keg.resolve()
    return real.parent.name if real.parent.parent.name == "Cellar" else keg.name


def _folder_version(bin_dir: Path) -> str:
    """The version in a path such as `Cellar/opensearch/3.10.1_1/bin`, where "_1" counts
    Homebrew's own changes."""
    keg = bin_dir.resolve().parent
    return keg.name.partition("_")[0] if keg.parent.parent.name == "Cellar" else ""


def _inspect(service: LocalService, bin_dir: Path, formula: str) -> Optional[Installation]:
    if service.version_from_folder:
        version = _folder_version(bin_dir)
        return Installation(bin_dir, version, service.series(version), formula) if version else None
    result = program_output(bin_dir / service.program, "--version")
    if not result.success:
        # Homebrew programs break when a library they use was upgraded or removed.
        # Saying "not installed" would send the user in the wrong direction.
        series = formula.partition("@")[2]
        reason = last_lines(result.error or result.output) or "it ends without a message"
        return Installation(bin_dir, series, series, formula, broken=reason)
    version = service.parse_version(result.output)
    if not version:
        return None
    return Installation(bin_dir, version, service.series(version), formula)


def find_installations(service: LocalService) -> List[Installation]:
    """Every copy of a service on this computer, the preferred one first."""
    candidates: List[Tuple[Path, str]] = []
    for prefix in HOMEBREW_PREFIXES:
        for pattern in service.kegs:
            for keg in sorted((prefix / "opt").glob(pattern)):
                candidates.append((keg / "bin", _formula_of(keg)))
    on_path = _find_allowed_executable(service.program, paths()["home"])
    if on_path:
        candidates.append((Path(on_path).parent, ""))

    found: Dict[Path, Installation] = {}
    for bin_dir, formula in candidates:
        program = bin_dir / service.program
        if not program.is_file():
            continue
        real = program.resolve()
        if real in found:
            continue
        installation = _inspect(service, bin_dir, formula)
        if installation is not None:
            found[real] = installation
    # A copy that does not run is only useful to explain why nothing else is there.
    return sorted(
        found.values(),
        key=lambda item: (not item.broken, service.preference(item)),
        reverse=True,
    )
