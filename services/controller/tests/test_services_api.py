"""The services API, and what projects and the controller's own life do with services.
Uses stand-ins for Homebrew and the databases, see fake_services.py."""

import asyncio
import json
import sys
import time
from pathlib import Path
from typing import Any, Optional, Tuple

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_services import FakeHomebrew, free_port, is_listening, read_calls

import djamp_controller.main as main
from djamp_controller import database
from djamp_controller.local_services import programs, routes
from djamp_controller.local_services.manager import ServiceManager
from djamp_controller.local_services.mysql import MySQLService
from djamp_controller.local_services.postgres import PostgresService
from djamp_controller.local_services.redis import RedisService
from djamp_controller.models import DatabaseConfig, Project, Registry
from djamp_controller.paths import ensure_dirs, paths, service_log_path
from djamp_controller.registry import load_registry_sync, save_registry_sync

PROJECT_ID = "f14ce00d-3fd8-47ae-b76c-5ab5c4acb522"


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
    for module in (routes, database, main):
        monkeypatch.setattr(module, "MANAGER", created)
    yield created
    homebrew.release()
    created.begin_shutdown()
    created.finish_shutdown(10)


async def request(
    method: str, path: str, body: Any = None, origin: Optional[str] = None
) -> Tuple[int, Any]:
    """One request through the whole application, without a server."""
    path, _, query = path.partition("?")
    headers = [(b"host", b"127.0.0.1:8765"), (b"content-type", b"application/json")]
    if origin is not None:
        headers.append((b"origin", origin.encode()))
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": query.encode(),
        "root_path": "",
        "headers": headers,
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 8765),
    }
    sent = []

    async def receive():
        return {"type": "http.request", "body": json.dumps(body).encode() if body else b""}

    async def send(message):
        sent.append(message)

    await main.app(scope, receive, send)
    content = b"".join(message.get("body", b"") for message in sent[1:])
    return sent[0]["status"], json.loads(content) if content else None


def call(method: str, path: str, body: Any = None, origin: Optional[str] = None) -> Tuple[int, Any]:
    return asyncio.run(request(method, path, body, origin))


def states(overview: Any) -> dict:
    return {item["id"]: item["state"] for item in overview["services"]}


# The Services screen


def test_the_list_has_what_the_screen_shows(homebrew, manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    status, overview = call("GET", "/api/services")
    assert status == 200
    assert states(overview) == {
        "postgres": "not_installed",
        "mysql": "not_installed",
        "redis": "stopped",
    }
    assert overview["homebrew"]["installed"] is True
    assert set(overview["services"][0]) == {
        "id",
        "name",
        "kind",
        "state",
        "problem",
        "startOnLaunch",
        "version",
        "versions",
        "features",
        "port",
        "pid",
        "dataFolder",
        "dataFolderExists",
        "logPath",
        "connection",
        "consoleUrl",
        "install",
    }


def test_start_and_stop_answer_with_the_new_state(homebrew, manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    assert call("GET", "/api/services/redis")[1]["dataFolderExists"] is False
    status, redis = call("POST", "/api/services/redis/start")
    assert (status, redis["state"], redis["dataFolderExists"]) == (200, "running", True)
    assert call("GET", "/api/services/redis")[1]["pid"] == redis["pid"]
    log = call("GET", "/api/services/redis/logs")[1]
    assert "# DJAMP PRO start" in log
    status, redis = call("POST", "/api/services/redis/stop")
    assert (status, redis["state"]) == (200, "stopped")


def test_a_failed_start_answers_with_the_problem(homebrew, manager) -> None:
    folder = homebrew.add("redis", "redis", "8.12.2")
    (folder / "crash").write_text("Fatal error loading the DB")
    status, redis = call("POST", "/api/services/redis/start")
    assert (status, redis["state"]) == (200, "error")
    assert redis["problem"]["code"] == "start_failed"
    assert "Fatal error loading the DB" in redis["problem"]["params"]["detail"]


def test_a_long_start_goes_on_after_the_answer(homebrew, manager, monkeypatch) -> None:
    folder = homebrew.add("redis", "redis", "8.12.2")
    (folder / "hold-start").touch()
    monkeypatch.setattr(routes, "_ANSWER_WITHIN", 0.1)

    async def scenario() -> None:
        asked = time.monotonic()
        _, redis = await request("POST", "/api/services/redis/start")
        assert redis["state"] == "starting"
        assert time.monotonic() - asked < 5
        homebrew.release()
        deadline = time.monotonic() + 10
        while redis["state"] == "starting" and time.monotonic() < deadline:
            await asyncio.sleep(0.02)
            _, redis = await request("GET", "/api/services/redis")
        assert redis["state"] == "running"

    asyncio.run(scenario())


def test_start_all_and_stop_all_mean_every_installed_service(homebrew, manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    folder = homebrew.add("mysql@8.4", "mysql", "8.4.13")
    (folder / "crash").write_text("[ERROR] the disk is full")
    _, overview = call("POST", "/api/services/start")
    # One that fails does not keep the others from starting, and says why.
    assert states(overview) == {"postgres": "not_installed", "mysql": "error", "redis": "running"}
    assert overview["services"][1]["problem"]["code"] == "start_failed"
    (folder / "crash").unlink()
    _, overview = call("POST", "/api/services/start")
    assert (states(overview)["mysql"], states(overview)["redis"]) == ("running", "running")
    _, overview = call("POST", "/api/services/stop")
    assert (states(overview)["mysql"], states(overview)["redis"]) == ("stopped", "stopped")


def test_the_version_changes_only_while_the_service_is_stopped(homebrew, manager) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    homebrew.add("postgresql@18", "postgres", "18.7")
    assert call("PATCH", "/api/services/postgres", {"version": "17"})[0] == 400
    status, postgres = call("PATCH", "/api/services/postgres", {"version": "14"})
    assert (status, postgres["version"]) == (200, "14.24")
    assert call("POST", "/api/services/postgres/start")[1]["version"] == "14.24"
    assert call("PATCH", "/api/services/postgres", {"version": "18"})[0] == 409
    call("POST", "/api/services/postgres/stop")
    assert call("PATCH", "/api/services/postgres", {"version": "18"})[1]["version"] == "18.7"


def test_the_settings_screen_cannot_undo_a_change_made_here(homebrew, manager) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    before = call("GET", "/api/settings")[1]
    call("PATCH", "/api/services/postgres", {"startOnLaunch": True, "version": "14"})
    # It sends everything it loaded, with one change.
    status, after = call("PATCH", "/api/settings", {**before, "restoreOnQuit": False})
    assert status == 200
    assert after["restoreOnQuit"] is False
    assert after["servicesOnLaunch"] == ["postgres"]
    assert after["serviceVersions"] == {"postgres": "14"}


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/services/start"),
        ("POST", "/api/services/stop"),
        ("POST", "/api/services/redis/start"),
        ("POST", "/api/services/redis/stop"),
        ("POST", "/api/services/redis/install"),
        ("DELETE", "/api/services/redis/install"),
        ("PATCH", "/api/services/redis"),
    ],
)
def test_only_the_app_can_change_something(homebrew, manager, method, path) -> None:
    for origin in ("https://example.com", "null", "http://localhost:1420.example.com"):
        assert call(method, path, {"startOnLaunch": True}, origin=origin)[0] == 403
    assert homebrew.calls == []
    assert load_registry_sync().settings.servicesOnLaunch == []
    # The interface in development mode.
    allowed = call(
        "PATCH", "/api/services/redis", {"startOnLaunch": True}, "http://localhost:1420"
    )
    assert allowed[0] == 200


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/services/oracle"),
        ("PATCH", "/api/services/oracle"),
        ("POST", "/api/services/oracle/start"),
        ("POST", "/api/services/oracle/stop"),
        ("POST", "/api/services/oracle/install"),
        ("DELETE", "/api/services/oracle/install"),
        ("GET", "/api/services/oracle/logs"),
        ("GET", "/api/services/..%2F..%2Fregistry/logs"),
    ],
)
def test_unknown_services_are_refused(homebrew, manager, method, path) -> None:
    assert call(method, path, {"startOnLaunch": True})[0] == 404


def test_install_and_its_log(homebrew, manager) -> None:
    homebrew.add("redis", "redis", "8.12.2", where="available")
    status, redis = call("POST", "/api/services/redis/install")
    assert status == 200
    deadline = time.monotonic() + 10
    while redis["install"]["running"] and time.monotonic() < deadline:
        time.sleep(0.02)
        _, redis = call("GET", "/api/services/redis")
    assert (redis["state"], redis["install"]["problem"]) == ("stopped", None)
    assert "Pouring redis" in call("GET", "/api/services/redis/logs?source=install")[1]
    assert call("GET", "/api/services/redis/logs?source=other")[0] == 422

    (homebrew.prefix / "bin" / "brew").unlink()
    status, mysql = call("POST", "/api/services/mysql/install")
    assert (status, mysql["install"]["problem"]["code"]) == (200, "homebrew_missing")


# When the app opens and quits


def test_only_the_chosen_services_start_with_the_app(homebrew, manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    homebrew.add("mysql@8.4", "mysql", "8.4.13")
    redis = call("PATCH", "/api/services/redis", {"startOnLaunch": True})[1]
    assert (redis["startOnLaunch"], redis["state"]) == (True, "stopped")
    asyncio.run(routes.open_services())
    assert manager.is_running("redis") is True
    assert manager.is_running("mysql") is False

    call("POST", "/api/services/stop")
    assert call("PATCH", "/api/services/redis", {"startOnLaunch": False})[1]["startOnLaunch"] is False
    assert load_registry_sync().settings.servicesOnLaunch == []
    asyncio.run(routes.open_services())
    assert manager.is_running("redis") is False


def test_quitting_stops_projects_before_the_databases_they_use(homebrew, monkeypatch) -> None:
    events = []

    class Recorder:
        def begin_shutdown(self) -> None:
            events.append("databases asked to stop")

        def finish_shutdown(self, timeout: float) -> None:
            events.append("databases ended")

    class Process:
        returncode = None

        def __init__(self, name: str) -> None:
            self.name = name

        def terminate(self) -> None:
            events.append(self.name)

        async def wait(self) -> int:
            return 0

    class Handle:
        def close(self) -> None:
            pass

    async def terminate(process: Process) -> None:
        await asyncio.sleep(0.01)
        events.append(process.name)

    monkeypatch.setattr(main, "MANAGER", Recorder())
    monkeypatch.setattr(main, "_terminate_process", terminate)
    monkeypatch.setattr(main, "_caddy_binary", lambda: None)
    monkeypatch.setattr(main, "MACOS_HELPER_SOCKET", Path("/nonexistent"))
    monkeypatch.setitem(main.PROJECT_PROCESSES, "one", (Process("project"), Handle()))
    monkeypatch.setitem(main.PROJECT_PROCESSES, "two", (Process("project"), Handle()))
    monkeypatch.setitem(main.SERVICE_PROCESSES, "caddy", (Process("proxy"), Handle()))
    asyncio.run(main._shutdown_controller())
    assert events == ["project", "project", "databases asked to stop", "proxy", "databases ended"]
    assert main.PROJECT_PROCESSES == {} and main.SERVICE_PROCESSES == {}


# What projects do with services


def save_project(database_type: str, port: int, password: str = "") -> Project:
    project = Project(
        id=PROJECT_ID,
        name="Demo",
        path=str(paths()["home"]),
        settingsModule="config.settings",
        domain="demo.test",
        createdAt="2026-03-15T00:00:00+00:00",
        database=DatabaseConfig(
            type=database_type, port=port, name="demo", username="demo_user", password=password
        ),
    )
    save_registry_sync(Registry(projects=[project]))
    return project


def test_the_buttons_of_a_project_use_the_same_server(homebrew, manager) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    port = manager.status("postgres", load_registry_sync().settings)["port"]
    save_project("postgres", port)
    url = f"/api/databases/{PROJECT_ID}"
    assert call("POST", f"{url}/start") == (200, {"message": "postgres started"})
    assert call("POST", f"{url}/start") == (200, {"message": "postgres already running"})
    # `pg_isready` of that server, which Homebrew does not put on the PATH.
    assert call("POST", f"{url}/test")[1]["success"] is True
    assert call("GET", "/api/services/postgres")[1]["state"] == "running"
    assert call("POST", f"{url}/stop") == (200, {"message": "postgres stopped"})
    assert call("POST", f"{url}/stop") == (200, {"message": "postgres already stopped"})
    assert not is_listening(port)


@pytest.mark.parametrize("database_type", ["postgres", "mysql"])
def test_the_logs_of_a_project_show_its_own_kind_of_database(
    homebrew, manager, database_type
) -> None:
    for service_id in ("postgres", "mysql"):
        service_log_path(service_id).write_text(f"{service_id} is ready\n")
    save_project(database_type, 1)
    answer = call("GET", f"/api/logs/{PROJECT_ID}/database")
    assert answer == (200, f"{database_type} is ready\n")


def test_a_project_learns_why_its_database_did_not_start(homebrew, manager) -> None:
    save_project("mysql", 33069)
    status, answer = call("POST", f"/api/databases/{PROJECT_ID}/start")
    assert (status, answer["detail"]) == (500, "MySQL is not installed.")
    assert asyncio.run(database._start_service("oracle")).success is False
    assert asyncio.run(database._stop_service("oracle")).success is False


def test_the_password_of_a_project_is_not_visible_to_other_programs(homebrew, manager) -> None:
    folder = homebrew.add("postgresql@14", "postgres", "14.24")
    asyncio.run(database._start_service("postgres"))
    port = manager.status("postgres", load_registry_sync().settings)["port"]
    project = save_project("postgres", port, password="it's secret")
    assert database._ensure_postgres_db_and_role(project).success is True
    calls = read_calls(folder / "psql-calls")
    assert not any("secret" in argument for entry in calls for argument in entry["args"])
    statements = [entry["stdin"] for entry in calls if entry["stdin"]]
    assert statements == ["CREATE ROLE \"demo_user\" LOGIN PASSWORD 'it''s secret';"]
    assert any('CREATE DATABASE "demo" OWNER "demo_user";' in entry["args"] for entry in calls)
