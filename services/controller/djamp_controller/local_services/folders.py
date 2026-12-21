"""Which program runs on which data folder.

Every service has a data folder of its own below `services/` in DJAMP PRO's data
directory. PostgreSQL and MySQL data can only be used by the version line that
created it, so each line gets its own folder, and changing between them is
something only the user does. Nothing in here deletes or converts data.
"""

from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Sequence

from ..paths import paths
from .base import Installation, LocalService, ServiceProblem

# Finder writes this into every folder it shows.
_IGNORED = frozenset({".DS_Store"})


@dataclass(frozen=True)
class Choice:
    installation: Installation
    folder: Path


def data_root() -> Path:
    return paths()["service_data"]


def runtime_dir() -> Path:
    """Sockets and notes about running servers. Holds nothing worth keeping."""
    return data_root() / ".run"


def data_folders(service: LocalService) -> Dict[str, Path]:
    """The folders that hold data, by series. The first series used gets the plain
    name, `services/postgres`; another one gets `services/postgres-18`."""
    base = data_root() / service.id
    folders: Dict[str, Path] = {}
    for folder in sorted(data_root().glob(f"{service.id}-*")):
        series = service.data_series(folder)
        if series and folder.name == f"{service.id}-{series}":
            folders[series] = folder
    series = service.data_series(base)
    if series:
        folders[series] = base
    return folders


def choose(service: LocalService, installations: Sequence[Installation], wanted: str) -> Choice:
    """The program and the data folder to use, or a ServiceProblem saying why not.

    `wanted` is the series the user picked, if any. Otherwise the existing data
    decides, so that installing a newer version never makes databases disappear.
    """
    base = data_root() / service.id
    if not service.data_tied_to_series:
        if not installations:
            raise _not_installed(service)
        picked = next((item for item in installations if item.series == wanted), installations[0])
        return Choice(_usable(service, picked), base)

    base_series = service.data_series(base)
    if base_series == "":
        raise ServiceProblem(
            "data_unknown",
            f"The folder {base} holds {service.name} data, but not which version created it.",
            folder=str(base),
        )
    folders = data_folders(service)
    installed: List[str] = [item.series for item in installations if item.series]
    if wanted not in installed and wanted not in folders:
        wanted = ""
    series = wanted or base_series or (installed[0] if installed else "")
    if not series:
        if installations:
            _usable(service, installations[0])
        raise _not_installed(service)
    match = next((item for item in installations if item.series == series), None)
    if match is None:
        raise ServiceProblem(
            "data_version",
            f"The data folder was created by {service.name} {series}, which is not installed."
            + (f" Installed: {', '.join(installed)}." if installed else ""),
            version=series,
            installed=installed,
            folder=str(folders[series]),
        )
    unused_base = base if base_series is None else base.with_name(f"{service.id}-{series}")
    return Choice(_usable(service, match), folders.get(series, unused_base))


def ready_folder(service: LocalService, choice: Choice) -> Path:
    """The data folder, created and filled on first use."""
    folder = choice.folder
    if not service.data_tied_to_series:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        return folder
    if service.data_series(folder) is not None:
        return folder

    # Follows a link, for users who keep their databases on another disk.
    target = folder.resolve()
    contents = {entry.name for entry in target.iterdir()} if target.exists() else set()
    if contents - service.leftovers - _IGNORED:
        raise ServiceProblem(
            "folder_not_empty",
            f"The folder {folder} is not empty, but it holds no {service.name} data. "
            "Move its contents somewhere else and start again.",
            folder=str(folder),
        )
    # Filled next to its final place and then renamed, so that an interrupted first
    # start cannot leave half a database that looks like a whole one.
    unfinished = target.with_name(f".{target.name}.new")
    if unfinished.exists():
        shutil.rmtree(unfinished)
    unfinished.mkdir(mode=0o700, parents=True)
    try:
        service.create_data(choice.installation, unfinished)
    except BaseException:
        shutil.rmtree(unfinished, ignore_errors=True)
        raise
    for name in contents:
        (target / name).unlink()
    if target.exists():
        target.rmdir()
    unfinished.rename(target)
    return folder


def _usable(service: LocalService, installation: Installation) -> Installation:
    if installation.broken:
        label = f"{service.name} {installation.version}".strip()
        raise ServiceProblem(
            "program_broken",
            f"{label} is installed but does not run: {installation.broken}",
            formula=installation.formula,
            detail=installation.broken,
        )
    return installation


def _not_installed(service: LocalService) -> ServiceProblem:
    return ServiceProblem("not_installed", f"{service.name} is not installed.")
