"""Projects on the uv runtime, from the controller's side: starting them, their tasks, their status."""

import asyncio
import sys
import time
from pathlib import Path

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import djamp_controller.main as controller  # noqa: E402
from djamp_controller import processes  # noqa: E402
from djamp_controller.frameworks import detect_project  # noqa: E402
from djamp_controller.models import (  # noqa: E402
    CommandResult,
    InstallDependenciesPayload,
    Project,
    ProjectEnvironment,
    Registry,
)
from djamp_controller.registry import load_registry_sync, save_registry_sync  # noqa: E402

PROJECT_ID = "f14ce00d-3fd8-47ae-b76c-5ab5c4acb522"
READY = ProjectEnvironment(created=True, python="3.10", source="requirements.txt", packages=3)


@pytest.fixture
def project(tmp_path: Path) -> Project:
    """A Django project whose environment's python is a link, as uv makes it."""
    root = (tmp_path / "shop").resolve()
    (root / ".venv" / "bin").mkdir(parents=True)
    (root / ".venv" / "bin" / "python").symlink_to(sys.executable)
    (root / "manage.py").write_text("")
    project = Project(id=PROJECT_ID, name="Shop", path=str(root), settingsModule="shop.settings",
                      domain="shop.test", port=8011, createdAt="now", runtimeMode="uv")  # fmt: skip
    save_registry_sync(Registry(projects=[project]))
    return project


@pytest.fixture
def ready(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(processes, "_prepare_uv_environment", lambda project: READY)


# --- commands run inside the environment --------------------------------------


def test_tasks_run_with_the_python_of_the_environment(project: Project, ready: None) -> None:
    manage_py = processes._find_manage_py(project)
    command, env = processes._build_manage_command(project, manage_py, ["migrate"])
    # Migrate, Collectstatic, Create superuser and Tests all pass through this. It
    # used to follow the link to the interpreter the environment was made from,
    # which does not have the project's packages.
    checked = processes._run_blocking.__globals__["_sanitize_subprocess_command"](command, Path(project.path), env)
    assert checked == [f"{project.path}/.venv/bin/python", str(manage_py), "migrate"]


def test_the_server_runs_with_the_python_of_the_environment(project: Project, ready: None) -> None:
    command, env = processes._build_server_command(project)
    assert command[0] == f"{project.path}/.venv/bin/python"
    assert env["PATH"].startswith(f"{project.path}/.venv/bin:")


def test_an_environment_that_cannot_be_built_stops_the_command(project: Project, monkeypatch) -> None:
    def fail(project: Project) -> ProjectEnvironment:
        raise RuntimeError("DJAMP PRO could not install mysqlclient")

    monkeypatch.setattr(processes, "_prepare_uv_environment", fail)
    with pytest.raises(RuntimeError, match="could not install mysqlclient"):
        processes._build_server_command(project)


def test_a_missing_uv_says_how_to_get_it(project: Project, monkeypatch) -> None:
    monkeypatch.setattr(processes, "_find_allowed_executable", lambda name, cwd, env=None: None)
    result = processes._ensure_uv_runtime(project)
    assert not result.success
    assert "brew install uv" in result.error


def test_a_shell_opens_inside_the_environment(project: Project) -> None:
    activate = Path(project.path) / ".venv" / "bin" / "activate"
    assert "activate" not in asyncio.run(controller.open_shell(PROJECT_ID))["message"]
    activate.touch()
    assert asyncio.run(controller.open_shell(PROJECT_ID))["message"].endswith(f"source {activate}")


# --- loading the app ----------------------------------------------------------


@pytest.mark.parametrize(
    ("changes", "expected"),
    [
        ({}, ["{root}/manage.py", "check"]),
        ({"framework": "fastapi", "appModule": "api.main:app"}, ["-c", "import os, api.main; os._exit(0)"]),
    ],
)
def test_the_app_is_loaded_the_way_its_server_does(project: Project, monkeypatch, changes: dict, expected: list) -> None:
    seen = {}

    def run(command, cwd, env=None, input_text=None, timeout=None):
        seen.update(command=command, cwd=cwd, env=env, timeout=timeout)
        return CommandResult(success=True)

    monkeypatch.setattr(processes, "_run_blocking", run)
    processes._load_app(project.model_copy(update=changes))
    assert seen["command"] == [f"{project.path}/.venv/bin/python", *(e.format(root=project.path) for e in expected)]
    assert seen["cwd"] == Path(project.path)
    assert seen["timeout"], "an app that never finishes loading must not block a start for good"


def test_an_app_that_starts_threads_does_not_hold_up_the_start(project: Project) -> None:
    source = "import threading, time\nthreading.Thread(target=time.sleep, args=(30,)).start()\nimport {}\n"
    app = project.model_copy(update={"framework": "fastapi", "appModule": "main:app"})
    began = time.monotonic()
    (Path(project.path) / "main.py").write_text(source.format("json"))
    assert processes._load_app(app).success
    assert time.monotonic() - began < 15

    (Path(project.path) / "main.py").write_text("import not_there\n")
    assert "No module named 'not_there'" in processes._load_app(app).error


@pytest.mark.parametrize("app_module", ["", "import os; os.remove('x')", "main:app; x"])
def test_only_a_valid_module_is_ever_loaded(project: Project, monkeypatch, app_module: str) -> None:
    monkeypatch.setattr(processes, "_run_blocking", lambda *a, **k: pytest.fail("something was run"))
    assert processes._load_app(project.model_copy(update={"framework": "flask", "appModule": app_module})).success


def test_a_command_with_a_time_limit_is_stopped(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(processes._run_blocking.__globals__["subprocess"], "run", _never_finishes)
    result = processes._run_blocking(["python3", "-c", "pass"], tmp_path, {"PATH": "/usr/bin"}, timeout=5)
    assert not result.success and "Timed out after 5 seconds" in result.error


def _never_finishes(command, timeout=None, **options):
    import subprocess

    raise subprocess.TimeoutExpired(command, timeout)


# --- starting ------------------------------------------------------------------


@pytest.fixture
def started(monkeypatch: pytest.MonkeyPatch):
    """Everything a start does outside the environment, without doing it."""

    class Process:
        returncode = None
        pid = 0

        async def wait(self) -> int:
            return 0

    class Port:
        """Closed until the server was spawned."""

        open = False

    async def spawn(*command, **options):
        Port.open = True
        return Process()

    async def nothing(*args, **kwargs) -> CommandResult:
        return CommandResult(success=True)

    Port.open = False
    monkeypatch.setattr(controller, "_is_port_open", lambda port: Port.open)
    monkeypatch.setattr(controller, "_kill_processes_on_port", lambda port: None)
    monkeypatch.setattr(controller, "_kill_stray_project_processes", lambda pattern: None)
    monkeypatch.setattr(controller, "_ensure_server_package", lambda project: None)
    monkeypatch.setattr(controller, "_build_server_command", lambda project: (["python"], {}))
    monkeypatch.setattr(controller, "_generate_certificate", lambda *args: (_ for _ in ()).throw(RuntimeError()))
    monkeypatch.setattr(controller, "_check_root_ca_status", lambda: {"installed": True})
    monkeypatch.setattr(controller, "_sync_domains_for_registry", nothing)
    monkeypatch.setattr(controller, "_reload_caddy", nothing)
    monkeypatch.setattr(controller.asyncio, "create_subprocess_exec", spawn)
    yield Port
    controller.PROJECT_PROCESSES.clear()
    assert not controller._STARTING


def test_a_start_reports_the_environment(project: Project, started, monkeypatch) -> None:
    monkeypatch.setattr(controller, "_prepare_uv_environment", lambda project: READY)
    response = asyncio.run(controller.start_project(PROJECT_ID))
    assert response["environment"] == READY.model_dump()
    assert response["message"].startswith("Environment ready: Python 3.10")
    assert load_registry_sync().projects[0].pythonVersion == "3.10", "the app shows the real version"


def test_a_start_that_changed_nothing_says_only_that_it_started(project: Project, started, monkeypatch) -> None:
    unchanged = READY.model_copy(update={"created": False})
    monkeypatch.setattr(controller, "_prepare_uv_environment", lambda project: unchanged)
    assert asyncio.run(controller.start_project(PROJECT_ID))["message"] == "Project started"


def test_other_runtimes_have_no_uv_environment(project: Project, started, monkeypatch) -> None:
    save_registry_sync(Registry(projects=[project.model_copy(update={"runtimeMode": "system"})]))
    monkeypatch.setattr(controller, "_prepare_uv_environment", lambda project: pytest.fail("not a uv project"))
    assert "environment" not in asyncio.run(controller.start_project(PROJECT_ID))


def _while_preparing(monkeypatch, meanwhile):
    """Start the project, run `meanwhile` during the building of its environment, and return both results."""

    async def scenario():
        building, release = asyncio.Event(), asyncio.Event()
        loop = asyncio.get_running_loop()

        def prepare(project: Project) -> ProjectEnvironment:
            loop.call_soon_threadsafe(building.set)
            asyncio.run_coroutine_threadsafe(release.wait(), loop).result(10)
            return READY

        monkeypatch.setattr(controller, "_prepare_uv_environment", prepare)
        start = asyncio.create_task(controller.start_project(PROJECT_ID))
        await building.wait()
        result = await meanwhile(release)
        release.set()
        return result, (await asyncio.gather(start, return_exceptions=True))[0]

    return asyncio.run(scenario())


def test_a_project_shows_as_starting_while_its_environment_is_built(project: Project, started, monkeypatch) -> None:
    async def look(release):
        return (await controller.get_projects())[0].status, await controller.start_project(PROJECT_ID)

    (status, second), _ = _while_preparing(monkeypatch, look)
    assert status == "starting"
    assert second == {"message": "Project is already starting"}
    assert asyncio.run(controller.get_projects())[0].status == "running"


def test_stopping_a_project_ends_a_start_that_is_still_preparing(project: Project, started, monkeypatch) -> None:
    _, outcome = _while_preparing(monkeypatch, lambda release: controller.stop_project(PROJECT_ID))
    assert isinstance(outcome, HTTPException) and outcome.status_code == 409
    assert not started.open, "no server was spawned"
    assert load_registry_sync().projects[0].status == "stopped"


def test_a_stopped_start_is_not_revived_by_the_next_one(project: Project, started, monkeypatch) -> None:
    spawned = []
    monkeypatch.setattr(controller, "_build_server_command", lambda project: (spawned.append(1) or ["python"], {}))

    async def stop_and_start_again(release):
        await controller.stop_project(PROJECT_ID)
        again = asyncio.create_task(controller.start_project(PROJECT_ID))
        await asyncio.sleep(0.05)
        release.set()
        return await again

    second, first = _while_preparing(monkeypatch, stop_and_start_again)
    assert isinstance(first, HTTPException) and first.status_code == 409
    assert second["environment"]["python"] == "3.10"
    assert len(spawned) == 1


def test_changes_made_while_the_environment_is_built_are_kept(project: Project, started, monkeypatch) -> None:
    commands = []
    monkeypatch.setattr(controller, "_build_server_command", lambda p: (commands.append(p.port) or ["python"], {}))
    edits = {"domain": "store.test", "port": 8022}
    _, response = _while_preparing(monkeypatch, lambda release: controller.patch_project(PROJECT_ID, edits))
    assert response["message"].startswith("Environment ready")
    stored = load_registry_sync().projects[0]
    assert (stored.domain, stored.port, stored.pythonVersion) == ("store.test", 8022, "3.10")
    assert commands == [8022], "the server starts with the change"


def test_a_project_deleted_while_its_environment_is_built_does_not_start(project: Project, started, monkeypatch) -> None:
    _, outcome = _while_preparing(monkeypatch, lambda release: controller.delete_project(PROJECT_ID))
    assert isinstance(outcome, HTTPException) and outcome.status_code == 404
    assert not started.open
    assert load_registry_sync().projects == []


def test_a_failed_start_leaves_the_reason(project: Project, started, monkeypatch) -> None:
    def fail(project: Project) -> ProjectEnvironment:
        raise RuntimeError("DJAMP PRO could not install mysqlclient, which the app needs.")

    monkeypatch.setattr(controller, "_prepare_uv_environment", fail)
    with pytest.raises(HTTPException) as failed:
        asyncio.run(controller.start_project(PROJECT_ID))
    assert "could not install mysqlclient" in failed.value.detail
    assert load_registry_sync().projects[0].status == "error"


def test_installing_dependencies_prepares_the_environment(project: Project, monkeypatch) -> None:
    payload = InstallDependenciesPayload(projectId=PROJECT_ID)
    monkeypatch.setattr(processes, "_prepare_uv_environment", lambda project: READY)
    assert "Environment ready" in asyncio.run(controller.install_dependencies(payload)).output
    unchanged = READY.model_copy(update={"created": False})
    monkeypatch.setattr(processes, "_prepare_uv_environment", lambda project: unchanged)
    assert "already has everything" in asyncio.run(controller.install_dependencies(payload)).output


# --- finding the app -------------------------------------------------------------


def test_settings_are_named_from_the_folder_of_manage_py(tmp_path: Path) -> None:
    backend = tmp_path / "backend"
    (backend / "config").mkdir(parents=True)
    (backend / "manage.py").touch()
    (backend / "config" / "settings.py").touch()
    found = detect_project(str(tmp_path))
    assert found.managePyPath == str(backend.resolve() / "manage.py")
    assert found.settingsModules == ["config.settings"], "what `python backend/manage.py` can import"

    project = Project(id=PROJECT_ID, name="x", path=str(tmp_path), domain="x.test", createdAt="now")
    assert processes._project_directories(project) == [tmp_path, backend]


def test_a_project_may_live_in_a_folder_called_test(tmp_path: Path) -> None:
    root = tmp_path / "test" / "build" / "shop"
    (root / "config").mkdir(parents=True)
    (root / "manage.py").touch()
    (root / "config" / "settings.py").touch()
    assert detect_project(str(root)).settingsModules == ["config.settings"]


def test_folders_on_the_way_to_a_fastapi_app(tmp_path: Path) -> None:
    (tmp_path / "backend" / "app").mkdir(parents=True)
    project = Project(id=PROJECT_ID, name="x", path=str(tmp_path), domain="x.test", createdAt="now",
                      framework="fastapi", appModule="backend.app.main:app")  # fmt: skip
    assert processes._project_directories(project) == [tmp_path, tmp_path / "backend", tmp_path / "backend" / "app"]
