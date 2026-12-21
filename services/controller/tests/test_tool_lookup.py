"""Finding tools when the desktop app is opened from Finder.

macOS starts such an app with a PATH that holds only the system directories,
not the one a shell profile builds, and the controller inherits it.
"""

import asyncio
import json
import os
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from djamp_controller import subprocess_security
from djamp_controller.main import create_venv, install_dependencies
from djamp_controller.models import (
    CreateVenvPayload,
    InstallDependenciesPayload,
    Project,
    Registry,
)
from djamp_controller.processes import (
    _base_env,
    _build_server_command,
    _ensure_server_package,
    _ensure_uv_runtime,
    _inherited_env,
)
from djamp_controller.registry import save_registry_sync
from djamp_controller.subprocess_security import (
    _ALLOWED_SUBPROCESS_EXECUTABLES,
    _allowed_executable_roots,
    _find_allowed_executable,
    _installer_dirs,
    _sanitize_subprocess_command,
)

FINDER_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

# Stands in for uv. Records each call with the PATH it got, creates a virtualenv
# whose Python can import uvicorn only once that was installed on its own.
FAKE_UV = """
echo "$1 $PATH" >> "$HOME/uv.log"
for last; do :; done
case "$1 $2" in
  venv*)
    mkdir -p "$last/bin"
    printf '#!/bin/sh\\ntest -f "$0.has-uvicorn"\\n' > "$last/bin/python"
    chmod +x "$last/bin/python" ;;
  "pip install")
    if [ "$(cat "$6")" = uvicorn ]; then touch "$4.has-uvicorn"; fi ;;
esac
"""


def _install(path: Path, script: str = "exit 0") -> Path:
    """Put an executable at `path`, as an installer would."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"#!/bin/sh\n{script}\n", encoding="utf-8")
    path.chmod(0o755)
    return path


def _link(path: Path, target: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.symlink_to(target)


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The home directory of a user who opened the app from Finder."""
    home = (tmp_path / "home").resolve()
    (home / "djamp-home").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("DJAMP_HOME", str(home / "djamp-home"))
    monkeypatch.setenv("PATH", FINDER_PATH)
    # Leave the system-wide roots out, or a uv installed for everyone on the
    # machine that runs the tests (Homebrew's, say) would be found instead.
    monkeypatch.setattr(
        subprocess_security, "_allowed_executable_roots", lambda cwd: [cwd.resolve(), home]
    )
    return home


@pytest.fixture
def project(home: Path) -> Project:
    path = home / "project"
    path.mkdir()
    (path / "requirements.txt").write_text("fastapi\n", encoding="utf-8")
    return Project(
        id="f14ce00d-3fd8-47ae-b76c-5ab5c4acb522",
        name="Demo",
        path=str(path),
        framework="fastapi",
        appModule="main:app",
        domain="demo.test",
        port=8010,
        createdAt="2026-03-15T00:00:00+00:00",
    )


# --- where tools are looked up ----------------------------------------------


def test_uv_from_its_own_installer_is_found(home: Path) -> None:
    uv = _install(home / ".local" / "bin" / "uv")

    assert _find_allowed_executable("uv", home / "project") == str(uv)


@pytest.mark.parametrize(
    "installed",
    [
        ".cargo/bin/uv",
        "miniconda3/condabin/conda",
        "anaconda3/condabin/conda",
        "miniforge3/condabin/conda",
        "opt/miniconda3/condabin/conda",
        "opt/anaconda3/condabin/conda",
    ],
)
def test_other_per_user_install_locations_are_found(home: Path, installed: str) -> None:
    tool = _install(home / installed)

    assert _find_allowed_executable(tool.name, home / "project") == str(tool)


def test_uv_left_behind_by_an_upgrade_is_not_preferred(home: Path) -> None:
    _install(home / ".cargo" / "bin" / "uv")
    current = _install(home / ".local" / "bin" / "uv")

    assert _find_allowed_executable("uv", home / "project") == str(current)


def test_a_tool_that_was_found_before_is_still_the_one_used(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _install(home / ".local" / "bin" / "uv")
    shared = home / "stands-in-for-usr-local-bin"
    in_a_root = _install(shared / "uv")
    monkeypatch.setattr(
        subprocess_security, "_allowed_executable_roots", lambda cwd: [shared, home]
    )
    assert _find_allowed_executable("uv", home / "project") == str(in_a_root)

    on_path = _install(home / "stands-in-for-a-profile-entry" / "uv")
    monkeypatch.setenv("PATH", f"{on_path.parent}:{FINDER_PATH}")
    assert _find_allowed_executable("uv", home / "project") == str(on_path)


# --- what may be run ----------------------------------------------------------


def test_every_install_location_is_inside_a_root_that_was_allowed_already(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    roots = _allowed_executable_roots(tmp_path / "project")

    for tool in _ALLOWED_SUBPROCESS_EXECUTABLES:
        for directory in _installer_dirs(tool):
            assert any(directory.resolve().is_relative_to(root) for root in roots), directory


def test_a_blocked_root_stays_blocked(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Inside the home directory, so that nothing but the block can refuse it.
    blocked_root = home / "Applications" / "MAMP"
    monkeypatch.setattr(subprocess_security, "_DISALLOWED_EXECUTABLE_ROOTS", (blocked_root,))
    _link(home / ".local" / "bin" / "uv", _install(blocked_root / "bin" / "uv"))

    assert _find_allowed_executable("uv", home / "project") is None
    with pytest.raises(RuntimeError):
        _sanitize_subprocess_command(["uv", "venv"], home / "project")


def test_a_program_outside_the_allowed_roots_is_refused(home: Path, tmp_path: Path) -> None:
    _link(home / ".local" / "bin" / "uv", _install(tmp_path / "elsewhere" / "uv"))

    assert _find_allowed_executable("uv", home / "project") is None
    with pytest.raises(RuntimeError):
        _sanitize_subprocess_command(["uv", "venv"], home / "project")


def test_a_program_that_is_not_on_the_allowlist_is_refused(home: Path) -> None:
    uvx = _install(home / ".local" / "bin" / "uvx")

    for command in ("uvx", str(uvx)):
        with pytest.raises(RuntimeError, match="not permitted"):
            _sanitize_subprocess_command([command, "something"], home / "project")


@pytest.mark.parametrize("name", ["python", "python3", "openssl", "osascript", "security"])
def test_other_tools_are_not_taken_from_the_install_locations(home: Path, name: str) -> None:
    for directory in (*_installer_dirs("uv"), *_installer_dirs("conda")):
        if directory.is_relative_to(home):
            _install(directory / name)

    assert _find_allowed_executable(name, home / "project") is None


# --- what projects get on their PATH ------------------------------------------


def test_projects_get_the_usual_directories_in_front_of_the_system_ones(home: Path) -> None:
    (home / ".local" / "bin").mkdir(parents=True)

    entries = _inherited_env()["PATH"].split(":")

    assert entries[0] == str(home / ".local" / "bin")
    assert ":".join(entries[-4:]) == FINDER_PATH
    assert all(Path(entry).is_dir() for entry in entries[:-4])
    assert str(home / ".cargo" / "bin") not in entries


@pytest.mark.parametrize(
    "path",
    [
        # What `npm run dev` passes on: npm puts its own directories in front.
        f"/repo/node_modules/.bin:{FINDER_PATH}",
        f"/usr/local/bin:{FINDER_PATH}",
        "/opt/homebrew/bin:/usr/bin:/bin",
        "",
    ],
)
def test_any_other_path_is_passed_on_unchanged(
    home: Path, project: Project, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    (home / ".local" / "bin").mkdir(parents=True)
    monkeypatch.setenv("PATH", path)

    assert _inherited_env() == dict(os.environ)
    assert _base_env(project)["PATH"] == path


def test_the_controllers_own_path_is_left_alone(home: Path) -> None:
    (home / ".local" / "bin").mkdir(parents=True)

    assert _inherited_env()["PATH"] != FINDER_PATH
    assert os.environ["PATH"] == FINDER_PATH


def test_a_path_set_on_the_project_wins(home: Path, project: Project) -> None:
    (home / ".local" / "bin").mkdir(parents=True)
    project.environmentVars["PATH"] = "/custom/bin"

    assert _base_env(project)["PATH"] == "/custom/bin"


# --- starting projects from Finder --------------------------------------------


def _uv_calls(home: Path) -> list:
    lines = (home / "uv.log").read_text(encoding="utf-8").splitlines()
    return [tuple(line.split(" ", 1)) for line in lines]


def test_a_uv_project_is_prepared_and_started(home: Path, project: Project) -> None:
    _install(home / ".local" / "bin" / "uv", FAKE_UV)
    path = _inherited_env()["PATH"]

    _ensure_server_package(project)

    # Choose a Python, create the virtualenv, install the requirements, add the missing server.
    assert _uv_calls(home) == [("pip", path), ("venv", path), ("pip", path), ("pip", path)]
    command, env = _build_server_command(project)
    assert command[:3] == [f"{home}/project/.venv/bin/python", "-m", "uvicorn"]
    assert env["PATH"] == f"{home}/project/.venv/bin:{path}"


def test_a_locked_uv_project_is_synced(home: Path, project: Project) -> None:
    _install(home / ".local" / "bin" / "uv", FAKE_UV)
    (home / "project" / "requirements.txt").unlink()
    (home / "project" / "uv.lock").touch()
    (home / "project" / "pyproject.toml").touch()

    assert _ensure_uv_runtime(project).success

    path = _inherited_env()["PATH"]
    assert _uv_calls(home) == [("venv", path), ("sync", path), ("pip", path)]


def test_a_conda_project_uses_its_environment(home: Path, project: Project) -> None:
    environment = home / "miniconda3" / "envs" / "web"
    python = _install(environment / "bin" / "python")
    envs = json.dumps({"root_prefix": str(home / "miniconda3"), "envs": [str(environment)]})
    _install(home / "miniconda3" / "condabin" / "conda", f"echo '{envs}'")
    project.runtimeMode = "conda"
    project.condaEnv = "web"

    command, env = _build_server_command(project)

    assert shutil.which(command[0], path=env["PATH"]) == str(python)


def test_a_system_project_runs_and_installs_with_the_same_python(
    home: Path, project: Project
) -> None:
    # Apple's python3 is on Finder's PATH as well, but a terminal finds this one.
    python = _install(home / ".local" / "bin" / "python3", 'echo "$0 $*"')
    project.runtimeMode = "system"
    save_registry_sync(Registry(projects=[project]))

    command, env = _build_server_command(project)
    assert shutil.which(command[0], path=env["PATH"]) == str(python)

    installed = asyncio.run(install_dependencies(InstallDependenciesPayload(projectId=project.id)))
    assert installed.output.startswith(f"{python} -m pip install")


def test_dependencies_of_a_uv_project_are_installed(home: Path, project: Project) -> None:
    _install(home / ".local" / "bin" / "uv", FAKE_UV)
    save_registry_sync(Registry(projects=[project]))

    result = asyncio.run(install_dependencies(InstallDependenciesPayload(projectId=project.id)))

    assert result.success
    assert {path for _, path in _uv_calls(home)} == {_inherited_env()["PATH"]}


def test_a_virtualenv_is_created_with_or_without_uv(home: Path, project: Project) -> None:
    payload = CreateVenvPayload(path=project.path)

    _install(home / ".local" / "bin" / "python3", 'echo "$PATH $*" > "$HOME/python.log"')
    asyncio.run(create_venv(payload))
    path = _inherited_env()["PATH"]
    assert (home / "python.log").read_text() == f"{path} -m venv {project.path}/.venv\n"

    _install(home / ".local" / "bin" / "uv", FAKE_UV)
    asyncio.run(create_venv(payload))
    assert _uv_calls(home) == [("venv", path)]
