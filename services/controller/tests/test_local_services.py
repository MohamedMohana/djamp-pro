"""The local services: finding, starting and stopping databases, and what happens to
their data. Uses stand-ins for Homebrew and the databases, see fake_services.py."""

import json
import os
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_services import FakeHomebrew, free_port, is_listening, read_calls

from djamp_controller.local_services import homebrew as homebrew_module
from djamp_controller.local_services import process_info, programs
from djamp_controller.local_services.base import Installation, ServiceProblem, service_env
from djamp_controller.local_services.catalog import MANAGER
from djamp_controller.local_services.chroma import ChromaService
from djamp_controller.local_services.folders import choose
from djamp_controller.local_services.manager import ServiceManager
from djamp_controller.local_services.mysql import MySQLService
from djamp_controller.local_services.opensearch import OpenSearchService
from djamp_controller.local_services.postgres import PostgresService
from djamp_controller.local_services.programs import find_installations
from djamp_controller.local_services.qdrant import QdrantService
from djamp_controller.local_services.redis import RedisService
from djamp_controller.models import AppSettings, CommandResult
from djamp_controller.paths import ensure_dirs, paths, service_log_path

SETTINGS = AppSettings()
needs_lsof = pytest.mark.skipif(shutil.which("lsof") is None, reason="lsof is not installed")


@pytest.fixture
def homebrew(tmp_path, monkeypatch) -> FakeHomebrew:
    # With a space, like "Application Support/DJAMP PRO".
    monkeypatch.setenv("DJAMP_HOME", str(tmp_path / "DJAMP PRO"))
    ensure_dirs()
    fake = FakeHomebrew(paths()["home"] / "homebrew")
    monkeypatch.setattr(programs, "HOMEBREW_PREFIXES", (fake.prefix,))
    # The computer that runs the tests may have databases of its own.
    monkeypatch.setattr(programs, "_find_allowed_executable", lambda *args: None)
    return fake


@pytest.fixture
def new_manager(homebrew):
    """Creates managers, and stops whatever they started when the test is over."""
    managers = []
    # The web server handles Ctrl+C in the running controller, and programs it starts
    # react to it. A test run in the background of a shell would pass on "ignored".
    before = signal.signal(signal.SIGINT, signal.default_int_handler)

    def create(*services) -> ServiceManager:
        managers.append(ServiceManager(services))
        return managers[-1]

    yield create
    homebrew.release()
    for manager in managers:
        manager.begin_shutdown()
        manager.finish_shutdown(10)
    signal.signal(signal.SIGINT, before)


def postgres(port: int = 0) -> PostgresService:
    return PostgresService(port or free_port())


def mysql() -> MySQLService:
    return MySQLService(free_port())


def redis() -> RedisService:
    return RedisService(free_port())


def qdrant() -> QdrantService:
    return QdrantService(free_port(), grpc_port=free_port())


def chroma() -> ChromaService:
    return ChromaService(free_port())


def opensearch() -> OpenSearchService:
    return OpenSearchService(free_port(), transport_port=free_port())


def data_folder(name: str) -> Path:
    return paths()["service_data"] / name


def log_of(service_id: str) -> str:
    return service_log_path(service_id).read_text(encoding="utf-8")


def problem_of(call) -> ServiceProblem:
    with pytest.raises(ServiceProblem) as caught:
        call()
    return caught.value


def wait_until(condition, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


# Finding what is installed


def test_nothing_installed_is_a_state_and_not_an_error(new_manager) -> None:
    service = postgres()
    status = new_manager(service).status("postgres", SETTINGS)
    assert status["state"] == "not_installed"
    assert status["problem"] is None
    assert status["install"]["command"] == "brew install postgresql@18 pgvector"


def test_finds_versioned_formulas_that_homebrew_does_not_put_on_the_path(homebrew) -> None:
    homebrew.add("mysql@8.4", "mysql", "8.4.13")
    (found,) = find_installations(mysql())
    assert (found.version, found.series, found.formula) == ("8.4.13", "8.4", "mysql@8.4")


def test_an_alias_is_not_a_second_copy(homebrew) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    (homebrew.prefix / "opt" / "redis@8.12").symlink_to(homebrew.prefix / "opt" / "redis")
    assert len(find_installations(redis())) == 1


def test_prefers_the_version_with_pgvector_then_the_newest(homebrew) -> None:
    homebrew.add("postgresql@17", "postgres", "17.9")
    with_vectors = homebrew.add("postgresql@18", "postgres", "18.7")
    homebrew.add("postgresql@19", "postgres", "19.1")
    assert [item.series for item in find_installations(postgres())] == ["19", "18", "17"]
    homebrew.add_pgvector(with_vectors)
    assert [item.series for item in find_installations(postgres())] == ["18", "19", "17"]


def test_a_program_that_does_not_run_says_why(homebrew, new_manager) -> None:
    folder = homebrew.add("redis", "redis", "8.12.2")
    (folder / "broken").write_text("dyld: Library not loaded: libssl.3.dylib")
    manager = new_manager(redis())
    status = manager.status("redis", SETTINGS)
    assert status["state"] == "error"
    assert status["problem"]["code"] == "program_broken"
    assert "libssl.3.dylib" in status["problem"]["message"]
    assert problem_of(lambda: manager.start("redis")).code == "program_broken"

    # Reinstalling the missing library does not change the program's own file.
    (folder / "broken").unlink()
    assert manager.status("redis", SETTINGS)["state"] == "stopped"


@pytest.mark.parametrize(
    ("service", "output", "version", "series"),
    [
        (postgres(), "postgres (PostgreSQL) 14.24 (Homebrew)", "14.24", "14"),
        (postgres(), "postgres (PostgreSQL) 9.6.24", "9.6.24", "9.6"),
        (postgres(), "postgres (PostgreSQL) 18beta1", "18", "18"),
        (mysql(), "/x/mysqld  Ver 8.4.13 for macos26.7 on arm64 (Homebrew)", "8.4.13", "8.4"),
        (mysql(), "/x/mysqld  Ver 26.10.0 for macos26.7 on arm64 (Homebrew)", "26.10.0", "26"),
        (redis(), "Redis server v=8.12.2 sha=0:0 malloc=libc bits=64", "8.12.2", "8"),
        (qdrant(), "qdrant 1.21.0\n", "1.21.0", "1"),
        (chroma(), "chroma 1.4.4\n", "1.4.4", "1"),
    ],
)
def test_versions_are_read_from_what_the_programs_print(service, output, version, series) -> None:
    assert service.parse_version(output) == version
    assert service.series(version) == series


@pytest.mark.parametrize(
    ("service", "output"),
    [
        # MariaDB, which cannot read the data of MySQL.
        (mysql(), "mysqld  Ver 12.3.1-MariaDB for osx10.21 on arm64 (Homebrew)"),
        # A program that colors source code.
        (chroma(), "2.21.1\n"),
        (chroma(), "chroma version 2.21.1\n"),
    ],
)
def test_another_program_with_the_same_name_is_not_taken(service, output) -> None:
    assert service.parse_version(output) == ""


def test_the_users_own_database_settings_are_not_passed_on(monkeypatch) -> None:
    monkeypatch.setenv("PGDATA", "/their/data")
    monkeypatch.setenv("MYSQL_HOME", "/their/config")
    env = service_env(Path("/opt/homebrew/opt/postgresql@18/bin"))
    assert not {"PGDATA", "MYSQL_HOME"} & set(env)
    assert env["LC_ALL"].endswith("UTF-8")


# Starting and stopping


@pytest.mark.parametrize(
    ("keg", "service", "version", "stopped_by"),
    [
        # A "fast shutdown": it does not wait for projects to disconnect.
        ("postgresql@14", postgres(), "14.24", "SIGINT"),
        ("mysql@8.4", mysql(), "8.4.13", "SIGTERM"),
        ("redis", redis(), "8.12.2", "SIGTERM"),
        ("qdrant", qdrant(), "1.21.0", "SIGTERM"),
        ("chromadb", chroma(), "1.4.4", "SIGTERM"),
        ("opensearch", opensearch(), "3.10.1", "SIGTERM"),
    ],
)
def test_start_and_stop(homebrew, new_manager, keg, service, version, stopped_by) -> None:
    homebrew.add(keg, service.id, version)
    manager = new_manager(service)
    before = manager.status(service.id, SETTINGS)
    assert (before["state"], before["version"], before["pid"]) == ("stopped", version, None)

    assert manager.start(service.id) is True
    running = manager.status(service.id, SETTINGS)
    assert (running["state"], running["problem"]) == ("running", None)
    assert running["port"] == service.port
    assert running["dataFolder"] == str(data_folder(service.id))
    assert stat.S_IMODE(data_folder(service.id).stat().st_mode) == 0o700
    assert str(service.port) in running["connection"]["url"]
    assert running["connection"]["host"] == "127.0.0.1"
    assert is_listening(service.port)
    assert manager.start(service.id) is False, "it was running already"

    assert manager.stop(service.id) is True
    assert not is_listening(service.port)
    after = manager.status(service.id, SETTINGS)
    assert (after["state"], after["problem"], after["pid"]) == ("stopped", None, None)
    assert manager.stop(service.id) is False, "it was not running any more"
    assert f"stopped by {stopped_by}" in log_of(service.id)

    # The second start uses the same data and does not set it up again.
    marker = data_folder(service.id) / "databases of the user"
    marker.touch()
    manager.start(service.id)
    assert marker.exists()


def test_a_server_that_ends_while_starting_says_why(homebrew, new_manager) -> None:
    folder = homebrew.add("mysql@8.4", "mysql", "8.4.13")
    (folder / "crash").write_text(
        "[ERROR] [MY-012592] [InnoDB] Operating system error number 28\n"
        "[System] [MY-010910] [Server] mysqld: Shutdown complete\n"
    )
    manager = new_manager(mysql())
    problem = problem_of(lambda: manager.start("mysql"))
    assert problem.code == "start_failed"
    assert "error number 28" in problem.message
    assert "Shutdown complete" not in problem.message
    status = manager.status("mysql", SETTINGS)
    assert (status["state"], status["problem"]["code"]) == ("error", "start_failed")

    (folder / "crash").unlink()
    manager.start("mysql")
    assert manager.status("mysql", SETTINGS)["problem"] is None


def test_the_reason_is_found_in_the_output_of_a_java_program(homebrew, new_manager) -> None:
    folder = homebrew.add("opensearch", "opensearch", "3.10.1")
    reason = "java.lang.IllegalStateException: cannot downgrade a node from 3.11.0 to 3.10.1"
    (folder / "crash").write_text(
        f"[2026-12-22][ERROR] uncaught exception\n{reason}\n\tat org.opensearch.a(A.java:1)\n"
        "\tat org.opensearch.b(B.java:2)\nFor complete error details, refer to the log\n"
    )
    problem = problem_of(lambda: new_manager(opensearch()).start("opensearch"))
    assert (problem.code, problem.params["detail"]) == ("start_failed", reason)


def test_a_server_that_ends_on_its_own_is_noticed(homebrew, new_manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    manager = new_manager(redis())
    manager.start("redis")
    os.kill(manager.status("redis", SETTINGS)["pid"], 9)
    wait_until(lambda: manager.status("redis", SETTINGS)["state"] != "running")
    status = manager.status("redis", SETTINGS)
    assert (status["state"], status["problem"]["code"]) == ("error", "stopped_unexpectedly")


def test_postgres_is_not_asked_before_it_says_that_it_is_ready(homebrew) -> None:
    """Its log would say "FATAL: the database system is starting up" otherwise."""
    homebrew.add("postgresql@14", "postgres", "14.24")
    service = postgres()
    [installation] = find_installations(service)
    folder = data_folder("postgres")
    folder.mkdir()

    def is_ready(state: str, version: str = "14.24") -> bool:
        lines = ["4711", str(folder), "0", str(service.port), "/tmp", "127.0.0.1", "", state]
        (folder / "postmaster.pid").write_text("\n".join(lines))
        copy = Installation(installation.bin_dir, version, service.series(version))
        return service.is_ready(copy, folder)

    # A crash leaves the file behind, so what it says is not enough either.
    assert not is_ready("ready   ")
    with socket.create_server(("127.0.0.1", service.port)):
        assert not is_ready("starting")
        assert not is_ready("")
        assert is_ready("ready   ")
        assert is_ready("", version="9.6.24"), "this version does not say it"


def test_a_slow_start_goes_on_after_the_wait_is_over(homebrew, new_manager) -> None:
    folder = homebrew.add("redis", "redis", "8.12.2")
    (folder / "hold-start").touch()
    service = redis()
    service.start_timeout = 0.2
    manager = new_manager(service)
    assert problem_of(lambda: manager.start("redis")).code == "start_timeout"
    status = manager.status("redis", SETTINGS)
    assert (status["state"], status["problem"]["code"]) == ("starting", "start_timeout")

    homebrew.release()
    wait_until(lambda: manager.status("redis", SETTINGS)["state"] == "running")
    status = manager.status("redis", SETTINGS)
    assert (status["pid"] is not None, status["problem"]) == (True, None)


def test_a_slow_stop_is_waited_for_and_never_forced(homebrew, new_manager) -> None:
    folder = homebrew.add("redis", "redis", "8.12.2")
    service = redis()
    manager = new_manager(service)
    manager.start("redis")
    (folder / "hold-stop").touch()
    service.stop_timeout = 0.2
    assert problem_of(lambda: manager.stop("redis")).code == "stop_timeout"
    status = manager.status("redis", SETTINGS)
    assert (status["state"], status["problem"]["code"]) == ("stopping", "stop_timeout")

    # Start waits for the old server to end instead of putting a second one on its data.
    old_pid = status["pid"]
    assert problem_of(lambda: manager.start("redis")).code == "stop_timeout"
    service.stop_timeout = 10
    homebrew.release()
    assert manager.start("redis") is True
    assert manager.status("redis", SETTINGS)["pid"] != old_pid
    assert "stopped by SIGTERM" in log_of("redis")


@needs_lsof
def test_a_taken_port_names_the_program_and_leaves_it_alone(homebrew, new_manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    service = redis()
    other = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import socket, time; s = socket.socket();"
            "s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1);"
            f"s.bind(('127.0.0.1', {service.port})); s.listen(); time.sleep(60)",
        ]
    )
    try:
        wait_until(lambda: is_listening(service.port))
        manager = new_manager(service)
        problem = problem_of(lambda: manager.start("redis"))
        assert problem.code == "port_in_use"
        assert problem.params["pid"] == other.pid
        assert problem.params["process"] in problem.message != ""
        assert manager.status("redis", SETTINGS)["state"] == "error"
        assert manager.stop("redis") is False
        assert other.poll() is None
    finally:
        other.kill()
        other.wait()
    # The message goes away with its cause.
    assert manager.status("redis", SETTINGS)["state"] == "stopped"


def test_a_port_owner_that_cannot_be_named_is_still_reported(homebrew, monkeypatch) -> None:
    monkeypatch.setattr(process_info, "_is_port_open", lambda port: True)
    monkeypatch.setattr(
        process_info, "_run_blocking", lambda *args, **kwargs: CommandResult(success=False)
    )
    assert process_info.listener_on(6389) == process_info.Listener(pid=None, name="")


def test_the_second_port_of_a_service_is_checked_too(homebrew, new_manager) -> None:
    homebrew.add("qdrant", "qdrant", "1.21.0")
    service = qdrant()
    manager = new_manager(service)
    with socket.create_server(("127.0.0.1", service.grpc_port)):
        problem = problem_of(lambda: manager.start("qdrant"))
        assert (problem.code, problem.params["port"]) == ("port_in_use", service.grpc_port)
    assert manager.start("qdrant") is True


def test_servers_may_open_more_files_than_an_app_from_finder(monkeypatch) -> None:
    unlimited = 2**63 - 1
    changed = []

    def limits(soft: int, hard: int) -> SimpleNamespace:
        return SimpleNamespace(
            RLIMIT_NOFILE=8,
            RLIM_INFINITY=unlimited,
            getrlimit=lambda kind: (soft, hard),
            setrlimit=lambda kind, pair: changed.append(pair),
        )

    for soft, hard in [(256, unlimited), (256, 4096), (65536, unlimited), (unlimited, unlimited)]:
        monkeypatch.setattr(process_info, "resource", limits(soft, hard))
        process_info.allow_many_open_files()
    assert changed == [(10240, unlimited), (4096, 4096)], "only ever raised"


def test_several_services_start_side_by_side(homebrew, new_manager) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    homebrew.add("redis", "redis", "8.12.2")
    manager = new_manager(postgres(), mysql(), redis())
    manager.start_all(["postgres", "mysql", "redis", "unknown"], {})
    states = {item["id"]: item["state"] for item in manager.overview(SETTINGS)["services"]}
    assert states == {"postgres": "running", "mysql": "not_installed", "redis": "running"}
    manager.stop_all()
    assert not manager.is_running("postgres") and not manager.is_running("redis")


def test_a_full_log_is_set_aside(homebrew, new_manager, monkeypatch) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    monkeypatch.setattr("djamp_controller.local_services.manager._MAX_LOG_BYTES", 10)
    service_log_path("redis").write_text("a long history")
    new_manager(redis()).start("redis")
    assert "a long history" not in log_of("redis")
    assert service_log_path("redis").with_suffix(".log.1").read_text() == "a long history"


# What the servers are told


def test_every_server_listens_on_this_computer_only() -> None:
    copy = Installation(Path("/x/bin"), "1.0", "1")
    folder, runtime = Path("/data folder"), Path("/run folder")
    arguments = postgres(54329).command(copy, folder, runtime)
    assert arguments[-2:] == ["-h", "127.0.0.1"]
    arguments = MySQLService(33069).command(copy, folder, runtime)
    assert arguments[1] == "--no-defaults", "only works as the first argument"
    assert "--bind-address=127.0.0.1" in arguments
    assert "--loose-mysqlx=OFF" in arguments, "a second port on every network interface"
    arguments = ChromaService(18000).command(copy, folder, runtime)
    assert arguments[arguments.index("--host") + 1] == "127.0.0.1"


def test_qdrant_is_closed_to_websites_and_the_internet(homebrew) -> None:
    programs_folder = homebrew.add("qdrant", "qdrant", "1.21.0")
    service = QdrantService(6343, grpc_port=6344)
    (copy,) = find_installations(service)
    folder = data_folder('with "quotes"')
    folder.mkdir()

    def settings() -> dict:
        service.prepare(copy, folder)
        return json.loads((folder / "config.yaml").read_text(encoding="utf-8"))

    written = settings()
    assert written["service"]["host"] == "127.0.0.1"
    assert written["service"]["enable_cors"] is False, "any website could read the data"
    assert written["telemetry_disabled"] is True
    assert written["storage"]["storage_path"] == str(folder / "storage")
    assert written["service"]["enable_static_content"] is False
    assert service.console_url(copy) is None, "this copy came without the dashboard"

    dashboard = programs_folder.parent / "share" / "qdrant" / "static"
    dashboard.mkdir(parents=True)
    (dashboard / "index.html").touch()
    assert settings()["service"]["static_content_dir"] == str(dashboard)
    assert service.console_url(copy) == "http://127.0.0.1:6343/dashboard"


def test_opensearch_leaves_the_settings_and_logs_in_homebrew_alone(homebrew) -> None:
    keg = homebrew.add("opensearch", "opensearch", "3.10.1_2").parent
    service = OpenSearchService(9210, transport_port=9310)
    (copy,) = find_installations(service)
    assert copy.version == "3.10.1", "from the folder name, because Java starts slowly"
    folder = data_folder("opensearch")
    folder.mkdir()
    config = folder / "config"
    assert service.environment(folder) == {"OPENSEARCH_PATH_CONF": str(config)}

    service.prepare(copy, folder)
    settings = json.loads((config / "opensearch.yml").read_text(encoding="utf-8"))
    assert settings["network.host"] == "127.0.0.1"
    assert settings["discovery.type"] == "single-node", "it would look for other servers"
    assert (settings["http.port"], settings["transport.port"]) == (9210, 9310)
    assert settings["path.data"] == str(folder / "data")

    expected = """\
11-:-XX:+UseG1GC
-Djava.io.tmpdir=${OPENSEARCH_TMPDIR}
21-:-javaagent:agent/opensearch-agent.jar
-Xms256m
-Xmx1g
-XX:ErrorFile=${OPENSEARCH_TMPDIR}/java-error-%p.log
"""
    assert (config / "jvm.options").read_text(encoding="utf-8") == expected

    # A copy that Homebrew built on this Mac keeps the file in another place.
    (keg / "libexec" / "config").mkdir(parents=True)
    (keg / ".bottle" / "etc" / "opensearch" / "jvm.options").replace(
        keg / "libexec" / "config" / "jvm.options"
    )
    service.prepare(copy, folder)
    assert (config / "jvm.options").read_text(encoding="utf-8") == expected


def test_opensearch_says_whether_it_can_search_vectors(homebrew) -> None:
    keg = homebrew.add("opensearch", "opensearch", "3.10.1").parent
    (copy,) = find_installations(opensearch())
    assert opensearch().features(copy)[0]["available"] is False
    (keg / "libexec" / "plugins" / "opensearch-knn").mkdir(parents=True)
    assert opensearch().features(copy)[0]["available"] is True


def test_redis_gets_its_modules_and_a_quoted_folder(homebrew) -> None:
    programs_folder = homebrew.add("redis", "redis", "8.12.2")
    module = programs_folder.parent / "lib" / "redis" / "modules" / "redisearch.so"
    module.parent.mkdir(parents=True)
    module.touch()
    service = redis()
    (copy,) = find_installations(service)
    folder = data_folder("redis")
    folder.mkdir()
    service.prepare(copy, folder)
    lines = (folder / "redis.conf").read_text().splitlines()
    assert "bind 127.0.0.1" in lines
    assert f'dir "{folder}"' in lines
    assert f'loadmodule "{module}"' in lines
    available = {item["id"] for item in service.features(copy) if item["available"]}
    assert available == {"search"}


def test_the_mysql_socket_fits_the_limit_of_macos(tmp_path) -> None:
    copy = Installation(Path("/x/bin"), "8.4.13", "8.4")

    def socket_of(runtime: Path) -> str:
        arguments = mysql().command(copy, tmp_path, runtime)
        return next(item for item in arguments if item.startswith("--socket="))[9:]

    assert socket_of(Path("/short")) == "/short/mysql.sock"
    long_folder = Path("/" + "x" * 120)
    assert not socket_of(long_folder).startswith(str(long_folder))


# Data folders


def test_a_newer_version_does_not_take_over_existing_data(homebrew, new_manager) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    manager = new_manager(postgres())
    manager.start("postgres")
    manager.stop("postgres")
    homebrew.add_pgvector(homebrew.add("postgresql@18", "postgres", "18.7"))

    manager.start("postgres")
    assert manager.status("postgres", SETTINGS)["version"] == "14.24"
    manager.stop("postgres")

    # Only the user changes the version. It gets a folder of its own, and going back
    # finds the old databases again.
    manager.start("postgres", "18")
    switched = AppSettings(serviceVersions={"postgres": "18"})
    status = manager.status("postgres", switched)
    assert status["version"] == "18.7"
    assert status["dataFolder"] == str(data_folder("postgres-18"))
    assert [item["id"] for item in status["features"] if item["available"]] == ["pgvector"]
    rows = [(row["series"], row["hasData"], row["selected"]) for row in status["versions"]]
    assert rows == [("18", True, True), ("14", True, False)]
    manager.stop("postgres")
    assert manager.status("postgres", SETTINGS)["dataFolder"] == str(data_folder("postgres"))


def test_data_of_a_version_that_is_gone_is_not_opened_with_another(homebrew, new_manager) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    manager = new_manager(postgres())
    manager.start("postgres")
    manager.stop("postgres")
    (homebrew.prefix / "opt" / "postgresql@14").unlink()
    homebrew.add("postgresql@18", "postgres", "18.7")

    problem = problem_of(lambda: manager.start("postgres"))
    assert problem.code == "data_version"
    assert (problem.params["version"], problem.params["installed"]) == ("14", ["18"])
    assert manager.status("postgres", SETTINGS)["problem"]["code"] == "data_version"
    assert (data_folder("postgres") / "PG_VERSION").read_text().strip() == "14"
    # Starting the other version is a choice the user can make.
    assert manager.start("postgres", "18") is True


def test_data_without_any_program_is_mentioned(homebrew, new_manager) -> None:
    data_folder("postgres").mkdir()
    (data_folder("postgres") / "PG_VERSION").write_text("14\n")
    status = new_manager(postgres()).status("postgres", SETTINGS)
    assert (status["state"], status["problem"]["code"]) == ("not_installed", "data_version")


@pytest.mark.parametrize(
    ("file_name", "content", "series"),
    [
        ("mysql_upgrade_history", '{"upgrade_history": [{"version": "8.4.13"}]}', "8.4"),
        ("mysql_upgrade_history", '{"upgrade_history": [{"version": "26.10.0"}]}', "26"),
        ("mysql_upgrade_info", "8.0.36\n", "8.0"),
        ("unrelated", "", ""),
    ],
)
def test_mysql_data_says_which_version_wrote_it(tmp_path, file_name, content, series) -> None:
    assert mysql().data_series(tmp_path) is None
    (tmp_path / "mysql.ibd").touch()
    (tmp_path / file_name).write_text(content)
    assert mysql().data_series(tmp_path) == series


def test_data_of_an_unknown_version_is_left_alone(homebrew) -> None:
    homebrew.add("mysql@8.4", "mysql", "8.4.13")
    data_folder("mysql").mkdir()
    (data_folder("mysql") / "ibdata1").touch()
    service = mysql()
    problem = problem_of(lambda: choose(service, find_installations(service), ""))
    assert problem.code == "data_unknown"


def test_a_folder_with_other_files_is_not_touched(homebrew, new_manager) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    data_folder("postgres").mkdir()
    (data_folder("postgres") / "notes.txt").write_text("mine")
    manager = new_manager(postgres())
    assert problem_of(lambda: manager.start("postgres")).code == "folder_not_empty"
    assert manager.status("postgres", SETTINGS)["state"] == "error"
    assert [item.name for item in data_folder("postgres").iterdir()] == ["notes.txt"]


def test_what_a_failed_start_of_version_1_2_left_behind_is_no_obstacle(
    homebrew, new_manager
) -> None:
    homebrew.add("mysql@8.4", "mysql", "8.4.13")
    data_folder("mysql").mkdir()
    for name in ("auto.cnf", "binlog.index", ".DS_Store"):
        (data_folder("mysql") / name).touch()
    assert new_manager(mysql()).start("mysql") is True
    assert not (data_folder("mysql") / "auto.cnf").exists()


def test_postgres_databases_can_hold_any_language_when_the_app_was_opened_from_finder(
    homebrew, new_manager, monkeypatch
) -> None:
    # Finder sets none of these. PostgreSQL would take that for plain English: an Arabic
    # letter would count as two, and upper() would leave "é" as it is.
    for name in ("LANG", "LC_ALL", "LC_CTYPE"):
        monkeypatch.delenv(name, raising=False)
    programs_folder = homebrew.add("postgresql@14", "postgres", "14.24")
    new_manager(postgres()).start("postgres")
    (call,) = read_calls(programs_folder / "initdb-calls")
    assert "--encoding=UTF8" in call["args"]
    assert call["language"].endswith("UTF-8")


def test_a_failed_first_start_leaves_no_half_database(homebrew, new_manager) -> None:
    programs_folder = homebrew.add("postgresql@14", "postgres", "14.24")
    (programs_folder / "initdb-fails").write_text("initdb: error: no space left on device")
    manager = new_manager(postgres())
    problem = problem_of(lambda: manager.start("postgres"))
    assert problem.code == "create_failed"
    assert "no space left on device" in problem.message
    assert list(paths()["service_data"].glob("*postgres*")) == []

    # The same for one that was interrupted, for example by switching the Mac off.
    (programs_folder / "initdb-fails").unlink()
    interrupted = data_folder(".postgres.new")
    interrupted.mkdir()
    (interrupted / "half").touch()
    assert manager.start("postgres") is True
    assert not (data_folder("postgres") / "half").exists()


def test_a_data_folder_on_another_disk_stays_there(homebrew, new_manager, tmp_path) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    elsewhere = tmp_path / "other disk" / "databases"
    elsewhere.mkdir(parents=True)
    data_folder("postgres").symlink_to(elsewhere)
    new_manager(postgres()).start("postgres")
    assert data_folder("postgres").is_symlink()
    assert (elsewhere / "PG_VERSION").exists()


# From one controller to the next


def test_the_next_controller_takes_over_running_servers(homebrew, new_manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    service = redis()
    new_manager(service).start("redis")
    pid = json.loads((data_folder(".run") / "redis.json").read_text())["pid"]

    second = new_manager(service)
    second.open()
    status = second.status("redis", SETTINGS)
    assert (status["state"], status["pid"], status["version"]) == ("running", pid, "8.12.2")
    assert second.start("redis") is False
    assert second.stop("redis") is True
    assert not is_listening(service.port)


def test_a_server_that_was_taken_over_and_then_crashes_is_noticed(homebrew, new_manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    service = redis()
    new_manager(service).start("redis")
    second = new_manager(service)
    second.open()
    status = second.status("redis", SETTINGS)
    assert status["state"] == "running"
    os.kill(status["pid"], 9)
    wait_until(lambda: second.status("redis", SETTINGS)["state"] != "running")
    assert second.status("redis", SETTINGS)["problem"]["code"] == "stopped_unexpectedly"


@pytest.mark.parametrize("stopped_by", ["quitting", "the user"])
def test_reopening_while_a_server_still_closes_is_no_crash(homebrew, new_manager, stopped_by) -> None:
    folder = homebrew.add("redis", "redis", "8.12.2")
    service = redis()
    service.stop_timeout = 0.1
    first = new_manager(service)
    first.start("redis")
    (folder / "hold-stop").touch()
    if stopped_by == "quitting":
        first.begin_shutdown()
    else:
        assert problem_of(lambda: first.stop("redis")).code == "stop_timeout"

    second = new_manager(service)
    second.open()
    assert second.status("redis", SETTINGS)["state"] == "stopping"
    homebrew.release()
    wait_until(lambda: second.status("redis", SETTINGS)["state"] != "stopping")
    status = second.status("redis", SETTINGS)
    assert (status["state"], status["problem"]) == ("stopped", None)


def test_a_start_after_reopening_waits_for_the_server_that_still_closes(homebrew, new_manager) -> None:
    folder = homebrew.add("redis", "redis", "8.12.2")
    service = redis()
    first = new_manager(service)
    first.start("redis")
    old_pid = first.status("redis", SETTINGS)["pid"]
    (folder / "hold-stop").touch()
    first.begin_shutdown()

    second = new_manager(service)
    second.open()
    results = []
    starting = threading.Thread(target=lambda: results.append(second.start("redis")))
    starting.start()
    wait_until(lambda: second.status("redis", SETTINGS)["state"] == "starting")
    os.kill(old_pid, 0)  # Raises when the process is gone.
    assert second.status("redis", SETTINGS)["pid"] == old_pid
    homebrew.release()
    starting.join(10)
    status = second.status("redis", SETTINGS)
    assert (results, status["state"], status["problem"]) == ([True], "running", None)
    assert status["pid"] != old_pid


def test_a_reused_process_id_is_not_taken_for_a_server(homebrew, new_manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    service = redis()
    new_manager(service).start("redis")
    note = data_folder(".run") / "redis.json"
    changed = json.loads(note.read_text())
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        # The server in the note ended long ago, and something else has its ID now.
        changed.update(pid=other.pid, started="Mon Jan 5 10:00:00 2026")
        note.write_text(json.dumps(changed))
        second = new_manager(redis())
        second.open()
        status = second.status("redis", SETTINGS)
        assert (status["state"], status["problem"]) == ("stopped", None)
        assert second.stop("redis") is False
        assert other.poll() is None
    finally:
        other.kill()
        other.wait()


@needs_lsof
@pytest.mark.parametrize("make, keg, version", [(postgres, "postgresql@14", "14.24"), (redis, "redis", "8.12.2")])
def test_a_server_of_version_1_2_is_recognized_by_its_folder(
    homebrew, new_manager, make, keg, version
) -> None:
    service = make()
    homebrew.add(keg, service.id, version)
    note = data_folder(".run") / f"{service.id}.json"
    new_manager(service).start(service.id)
    # Version 1.2 left no note. Its servers work in our data folder all the same.
    note.unlink()
    second = new_manager(service)
    second.open()
    status = second.status(service.id, SETTINGS)
    assert (status["state"], status["version"]) == ("running", version)
    assert second.stop(service.id) is True
    assert not is_listening(service.port)

    second.start(service.id)
    note.unlink()
    data_folder(service.id).rename(data_folder("moved"))
    data_folder(service.id).mkdir()
    third = new_manager(service)
    assert third.stop(service.id) is False, "not our folder, so not our server"
    assert third.status(service.id, SETTINGS)["problem"]["code"] == "port_in_use"


def test_quitting_stops_everything_and_nothing_starts_after_it(homebrew, new_manager) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    folder = homebrew.add("redis", "redis", "8.12.2")
    manager = new_manager(postgres(), redis())
    manager.start("postgres")
    # Redis is in the middle of starting when the app quits.
    (folder / "hold-start").touch()
    results = []
    starting = threading.Thread(
        target=lambda: results.append(problem_of(lambda: manager.start("redis")).code)
    )
    starting.start()
    wait_until(lambda: manager.status("redis", SETTINGS)["pid"] is not None)

    manager.begin_shutdown()
    starting.join(10)
    manager.finish_shutdown(10)
    assert results == ["closing"]
    assert not manager.is_running("postgres") and not manager.is_running("redis")
    assert "stopped by SIGINT" in log_of("postgres")
    assert problem_of(lambda: manager.start("postgres")).code == "closing"


def test_quitting_does_not_wait_longer_than_told_and_does_not_kill(homebrew, new_manager) -> None:
    folder = homebrew.add("redis", "redis", "8.12.2")
    manager = new_manager(redis())
    manager.start("redis")
    pid = manager.status("redis", SETTINGS)["pid"]
    (folder / "hold-stop").touch()
    manager.begin_shutdown()
    manager.finish_shutdown(0.1)
    os.kill(pid, 0)  # Raises when the process is gone.


# Installing with Homebrew


def install_done(manager: ServiceManager, service_id: str) -> dict:
    wait_until(lambda: not manager.status(service_id, SETTINGS)["install"]["running"])
    return manager.status(service_id, SETTINGS)


def wait_until_downloading(manager: ServiceManager, service_id: str) -> dict:
    wait_until(
        lambda: manager.status(service_id, SETTINGS)["install"]["step"] == "downloading"
    )
    return manager.status(service_id, SETTINGS)


def test_install_asks_homebrew_for_what_is_missing(homebrew, new_manager) -> None:
    homebrew.add_pgvector(homebrew.add("postgresql@18", "postgres", "18.7", where="available"))
    (homebrew.prefix / "available" / "pgvector").mkdir()
    (homebrew.prefix / "bin" / "hold-install").touch()
    manager = new_manager(postgres())
    assert homebrew.calls == [], "nothing is installed before the user asks for it"

    manager.install("postgres")
    status = wait_until_downloading(manager, "postgres")
    assert status["state"] == "installing"
    # Without the 30 MB of the package list, which Homebrew had already.
    assert status["install"]["downloadedMegabytes"] == 7
    manager.install("postgres")  # A second press while it runs.

    homebrew.release()
    status = install_done(manager, "postgres")
    assert (status["state"], status["version"]) == ("stopped", "18.7")
    assert status["install"]["command"] == "", "nothing left to install"
    (call,) = homebrew.calls
    assert call["args"] == ["install", "--formula", "postgresql@18", "pgvector"]
    # Upgrading other software could replace a database the user is working with.
    assert call["settings"]["HOMEBREW_NO_INSTALL_UPGRADE"] == "1"
    assert call["settings"]["HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK"] == "1"
    assert call["settings"]["HOMEBREW_NO_INSTALL_CLEANUP"] == "1"


def test_an_install_needs_enough_space_and_leaves_no_downloads(
    homebrew, new_manager, monkeypatch
) -> None:
    homebrew.add("redis", "redis", "8.12.2", where="available")
    manager = new_manager(redis())
    size = manager.status("redis", SETTINGS)["install"]
    needed = size["downloadMegabytes"] + size["diskMegabytes"]
    free = [needed - 1]
    monkeypatch.setattr(
        homebrew_module.shutil, "disk_usage", lambda path: SimpleNamespace(free=free[0] * 1_000_000)
    )
    manager.install("redis")
    problem = manager.status("redis", SETTINGS)["install"]["problem"]
    assert problem["code"] == "disk_full"
    assert problem["params"] == {"needed": needed, "free": needed - 1}
    assert homebrew.calls == []

    free[0] = needed
    manager.install("redis")
    assert install_done(manager, "redis")["state"] == "stopped"
    downloads = Path(homebrew.calls[0]["settings"]["HOMEBREW_CACHE"])
    usual = homebrew.prefix / "cache"
    assert downloads != usual and not downloads.exists()
    assert [entry.name for entry in usual.iterdir()] == ["api"], "nothing was added"
    assert (usual / "api" / "packages").exists(), "nothing was removed"


def test_homebrew_gets_our_own_recipe_for_what_it_does_not_have(homebrew, new_manager) -> None:
    homebrew.add("qdrant", "qdrant", "1.21.0", where="available")
    manager = new_manager(qdrant())
    recipe = homebrew.prefix / "Library/Taps/mohamedmohana/homebrew-djamp/Formula/qdrant.rb"
    status = manager.status("qdrant", SETTINGS)
    assert status["state"] == "not_installed"
    assert status["install"]["command"] == "", "Homebrew would look for the recipe on GitHub"
    assert not recipe.exists(), "nothing is written before the user asks for it"

    manager.install("qdrant")
    status = install_done(manager, "qdrant")
    assert (status["state"], status["version"]) == ("stopped", "1.21.0")
    assert recipe.read_text(encoding="utf-8") == QdrantService.recipe
    (call,) = homebrew.calls
    assert call["args"] == ["install", "--formula", "mohamedmohana/djamp/qdrant"]


@pytest.mark.parametrize(
    ("service", "project"),
    [(QdrantService, "https://github.com/qdrant/"), (ChromaService, "https://github.com/chroma-core/")],
)
def test_a_recipe_takes_checked_files_from_the_project_itself(service, project) -> None:
    lines = [line.strip() for line in service.recipe.splitlines()]
    downloads = [number for number, line in enumerate(lines) if line.startswith("url ")]
    assert len(downloads) >= 2, "one for each kind of Mac"
    for number in downloads:
        assert lines[number].startswith(f'url "{project}')
        assert re.fullmatch(r'sha256 "[0-9a-f]{64}"', lines[number + 1])
    # Homebrew finds a recipe by this rule.
    file_name = service.formulas[0].rpartition("/")[2]
    assert f"class {file_name.capitalize()} < Formula" in lines


def test_pgvector_is_offered_next_to_a_version_without_it(homebrew, new_manager) -> None:
    homebrew.add("postgresql@14", "postgres", "14.24")
    status = new_manager(postgres()).status("postgres", SETTINGS)
    assert status["state"] == "stopped"
    assert status["install"]["command"] == "brew install postgresql@18 pgvector"
    assert status["install"]["diskMegabytes"] == PostgresService.size.disk
    homebrew.add("postgresql@18", "postgres", "18.7")
    status = new_manager(postgres()).status("postgres", SETTINGS)
    assert status["install"]["command"] == "brew install pgvector"
    assert status["install"]["diskMegabytes"] == 1


def test_a_failed_install_shows_the_error_of_homebrew(homebrew, new_manager) -> None:
    manager = new_manager(redis())
    manager.install("redis")
    status = install_done(manager, "redis")
    assert status["state"] == "not_installed"
    assert status["install"]["problem"]["code"] == "install_failed"
    assert "No available formula" in status["install"]["problem"]["message"]
    assert "Some advice" not in status["install"]["problem"]["message"]
    assert "$ brew install redis" in log_of("redis-install")

    # Installed by hand meanwhile: the old message would be wrong.
    homebrew.add("redis", "redis", "8.12.2")
    assert manager.status("redis", SETTINGS)["install"]["problem"] is None


def test_an_install_can_be_cancelled_and_ends_when_the_app_quits(homebrew, new_manager) -> None:
    (homebrew.prefix / "bin" / "hold-install").touch()
    homebrew.add("redis", "redis", "8.12.2", where="available")
    manager = new_manager(redis())
    manager.install("redis")
    wait_until_downloading(manager, "redis")
    manager.cancel_install("redis")
    status = install_done(manager, "redis")
    assert (status["state"], status["install"]["problem"]) == ("not_installed", None)

    manager.install("redis")
    wait_until_downloading(manager, "redis")
    manager.begin_shutdown()
    assert install_done(manager, "redis")["state"] == "not_installed"


def test_installs_wait_for_each_other(homebrew, new_manager) -> None:
    (homebrew.prefix / "bin" / "hold-install").touch()
    homebrew.add("redis", "redis", "8.12.2", where="available")
    homebrew.add("mysql@8.4", "mysql", "8.4.13", where="available")
    manager = new_manager(mysql(), redis())
    manager.install("redis")
    wait_until_downloading(manager, "redis")
    manager.install("mysql")
    status = manager.status("mysql", SETTINGS)
    assert (status["state"], status["install"]["step"]) == ("installing", "waiting")
    # One that has not begun can be cancelled at once, and asked for again.
    manager.cancel_install("mysql")
    assert manager.status("mysql", SETTINGS)["state"] == "not_installed"
    manager.install("mysql")
    assert len(homebrew.calls) == 1
    homebrew.release()
    assert install_done(manager, "mysql")["state"] == "stopped"
    assert install_done(manager, "redis")["state"] == "stopped"
    assert len(homebrew.calls) == 2


def test_the_steps_of_an_install_come_from_what_homebrew_prints(homebrew) -> None:
    job = homebrew_module._Job(("redis",), service_log_path("redis-install"))
    job.log.parent.mkdir(parents=True, exist_ok=True)
    assert homebrew_module._step(job) == "waiting"
    job.begun = True
    # The log of an earlier install is still there until Homebrew starts.
    job.log.write_text("==> Pouring redis--8.10.0.arm64_tahoe.bottle.tar.gz\n")
    assert homebrew_module._step(job) == "preparing"
    job.process = SimpleNamespace()
    printed = "$ brew install redis\n"
    for line, step in (
        ("==> Auto-updating Homebrew...", "preparing"),
        ("==> Fetching downloads for: redis", "downloading"),
        ("==> Pouring redis--8.12.2.arm64_tahoe.bottle.tar.gz", "installing"),
        ("==> Caveats", "installing"),
    ):
        printed += line + "\n"
        job.log.write_text(printed)
        assert homebrew_module._step(job) == step
    job.cancelled = True
    assert homebrew_module._step(job) == "cancelling"


def test_without_homebrew_the_user_learns_where_to_get_it(homebrew, new_manager) -> None:
    (homebrew.prefix / "bin" / "brew").unlink()
    manager = new_manager(redis())
    assert manager.overview(SETTINGS)["homebrew"]["installed"] is False
    manager.install("redis")
    status = manager.status("redis", SETTINGS)
    assert (status["state"], status["install"]["running"]) == ("not_installed", False)
    problem = status["install"]["problem"]
    assert problem["code"] == "homebrew_missing"
    assert problem["params"]["url"] == homebrew_module.HOMEBREW_URL


def test_the_catalog_keeps_the_ports_that_projects_use(homebrew) -> None:
    ports = {
        item["id"]: item["port"]
        for item in (MANAGER.status(name, SETTINGS) for name in MANAGER.service_ids)
    }
    assert ports == {
        "postgres": 54329,
        "mysql": 33069,
        "redis": 6389,
        "qdrant": 6343,
        "chroma": 18000,
        "opensearch": 9210,
    }


def test_client_programs_come_from_the_running_version(homebrew, new_manager) -> None:
    old = homebrew.add("postgresql@14", "postgres", "14.24")
    new = homebrew.add("postgresql@18", "postgres", "18.7")
    manager = new_manager(postgres())
    assert manager.program("postgres", "psql") == str(new / "psql")
    manager.start("postgres", "14")
    assert manager.program("postgres", "psql") == str(old / "psql")
    assert manager.program("postgres", "missing") is None
    assert read_calls(old / "psql-calls") == []
