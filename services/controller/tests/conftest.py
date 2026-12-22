"""What several test files use."""

import sys
from pathlib import Path
from typing import Dict

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_services import FakeHomebrew, free_port

import djamp_controller.main as main
from djamp_controller import database, project_services
from djamp_controller.local_services import programs, routes
from djamp_controller.local_services.manager import ServiceManager
from djamp_controller.local_services.mysql import MySQLService
from djamp_controller.local_services.postgres import PostgresService
from djamp_controller.local_services.redis import RedisService
from djamp_controller.models import CommandResult
from djamp_controller.paths import ensure_dirs, paths


@pytest.fixture(autouse=True)
def _own_data_directory(tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep every test away from the data of a DJAMP PRO that is installed on this machine."""
    monkeypatch.setenv("DJAMP_HOME", str(tmp_path_factory.mktemp("djamp-home")))


@pytest.fixture
def homebrew(tmp_path, monkeypatch) -> FakeHomebrew:
    monkeypatch.setenv("DJAMP_HOME", str(tmp_path / "DJAMP PRO"))
    ensure_dirs()
    fake = FakeHomebrew(paths()["home"] / "homebrew")
    monkeypatch.setattr(programs, "HOMEBREW_PREFIXES", (fake.prefix,))
    monkeypatch.setattr(programs, "_find_allowed_executable", lambda *args: None)
    return fake


@pytest.fixture
def manager(homebrew, monkeypatch):
    created = ServiceManager(
        [PostgresService(free_port()), MySQLService(free_port()), RedisService(free_port())]
    )
    for module in (routes, database, project_services, main):
        monkeypatch.setattr(module, "MANAGER", created)
    yield created
    homebrew.release()
    created.begin_shutdown()
    created.finish_shutdown(10)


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
        env: Dict[str, str] = {}

    async def spawn(*command, **options):
        Port.open, Port.env = True, options["env"]
        return Process()

    async def nothing(*args, **kwargs) -> CommandResult:
        return CommandResult(success=True)

    Port.open = False
    monkeypatch.setattr(main, "_is_port_open", lambda port: Port.open)
    monkeypatch.setattr(main, "_kill_processes_on_port", lambda port: None)
    monkeypatch.setattr(main, "_kill_stray_project_processes", lambda pattern: None)
    monkeypatch.setattr(main, "_ensure_server_package", lambda project: None)
    monkeypatch.setattr(main, "_build_server_command", lambda project: (["python"], {}))
    monkeypatch.setattr(main, "_generate_certificate", lambda *args: (_ for _ in ()).throw(RuntimeError()))
    monkeypatch.setattr(main, "_check_root_ca_status", lambda: {"installed": True})
    monkeypatch.setattr(main, "_sync_domains_for_registry", nothing)
    monkeypatch.setattr(main, "_reload_caddy", nothing)
    monkeypatch.setattr(main.asyncio, "create_subprocess_exec", spawn)
    yield Port
    main.PROJECT_PROCESSES.clear()
    assert not main._STARTING
