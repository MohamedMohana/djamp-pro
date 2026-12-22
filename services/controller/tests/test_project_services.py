"""The MySQL and Redis of a project: whose server it uses, what it gets to know, the start.
Uses stand-ins for Homebrew and the databases, see fake_services.py."""

import asyncio
import os
import stat
import sys
from pathlib import Path
from typing import Optional
from urllib.parse import quote

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_services import read_calls

import djamp_controller.main as main
from djamp_controller import database
from djamp_controller.models import CacheConfig, CommandResult, DatabaseConfig, Project, Registry
from djamp_controller.paths import paths
from djamp_controller.processes import _apply_djamp_project_env
from djamp_controller.project_services import (
    env_additions,
    hydrate_database,
    mysql_server,
    package_build_environment,
    redis_server,
    service_environment,
    services_of,
    start_services,
)
from djamp_controller.registry import load_registry_sync, save_registry_sync

PROJECT_ID = "f14ce00d-3fd8-47ae-b76c-5ab5c4acb522"


@pytest.fixture
def project(tmp_path: Path) -> Project:
    """A Django project that was added with MySQL."""
    root = tmp_path / "shop"
    root.mkdir()
    (root / "manage.py").touch()
    return Project(id=PROJECT_ID, name="My Shop", path=str(root), settingsModule="shop.settings",
                   domain="shop.test", port=8011, createdAt="now", runtimeMode="system",
                   database=DatabaseConfig(type="mysql"))  # fmt: skip


def dotenv(project: Project) -> Path:
    return Path(project.path) / ".env"


def write_env(project: Project, *lines: str) -> None:
    dotenv(project).write_text("\n".join(lines) + "\n", encoding="utf-8")


def start(project: Project) -> CommandResult:
    return asyncio.run(start_services(project))


# Whose server a project uses


@pytest.mark.parametrize(
    "lines",
    [
        [],
        ["DB_NAME=shop", "DB_USER=shop", "DB_PASSWORD=secret"],
        ["DB_HOST=localhost"],
        ["DB_HOST=localhost", "DB_PORT=33069"],
        ["DATABASE_URL=mysql://shop:secret@127.0.0.1:33069/shop"],
        ["DATABASE_URL=sqlite:///db.sqlite3"],
        # The address of DJAMP PRO's wins over another one, which may be for something else.
        ["OLD_SHOP=mysql://shop@old.example.com/shop", "DB_HOST=127.0.0.1", "DB_PORT=33069"],
    ],
)
def test_a_project_with_mysql_uses_the_one_of_djamp_pro(project, lines) -> None:
    write_env(project, *lines)
    server = mysql_server(project)
    assert (str(server.address), server.managed) == ("127.0.0.1:33069", True)
    assert server.named == any("33069" in line for line in lines)


@pytest.mark.parametrize(
    ("lines", "address"),
    [
        (["DB_PORT=3306"], "localhost:3306"),
        (["DB_HOST=127.0.0.1", "DB_PORT=3306  # my own"], "127.0.0.1:3306"),
        (["DB_HOST=db.example.com"], "db.example.com:3306"),
        (["DB_HOST='/Applications/MAMP/tmp/mysql/mysql.sock'"], "/Applications/MAMP/tmp/mysql/mysql.sock"),
        (["MYSQL_HOST=localhost", "MYSQL_PORT=8889"], "localhost:8889"),
        (["db_host=localhost", "db_port=3306"], "localhost:3306"),
        # A URL without a port means the usual one.
        (["DATABASE_URL=mysql://root@localhost/shop"], "localhost:3306"),
        (["DATABASE_URL=mysql+pymysql://root:p@ss#/1@localhost:3307/shop?charset=utf8mb4"], "localhost:3307"),
        (["SQLALCHEMY_DATABASE_URI=mysql://root@[::1]:3306/shop"], "[::1]:3306"),
        (["PORT=3306", "DB_URL=mysql://root@${HOST:-localhost}:${PORT}/shop"], "localhost:3306"),
    ],
)
def test_a_project_keeps_the_mysql_that_its_env_names(project, lines, address) -> None:
    write_env(project, *lines)
    server = mysql_server(project)
    assert (str(server.address), server.managed, server.named) == (address, False, True)
    # Nothing leads it to the other server.
    assert service_environment(project) == {}
    assert not [name for name in _apply_djamp_project_env(project, {}) if name.startswith(("DB_", "DATABASE"))]


@pytest.mark.parametrize(
    ("database_type", "lines", "address"),
    [
        ("none", ["DB_HOST=127.0.0.1", "DB_PORT=33069"], "127.0.0.1:33069"),
        ("none", ["DATABASE_URL=mysql://shop@127.0.0.1:33069/shop"], "127.0.0.1:33069"),
        # These may well name a PostgreSQL.
        ("none", ["DB_HOST=localhost", "DB_PORT=5432"], None),
        ("none", ["DB_HOST=localhost"], None),
        ("none", [], None),
        ("postgres", ["DB_HOST=127.0.0.1", "DB_PORT=33069"], None),
        ("postgres", ["DATABASE_URL=mysql://root@localhost/shop"], None),
    ],
)
def test_other_projects_use_mysql_only_when_they_name_the_one_of_djamp_pro(
    project, database_type, lines, address
) -> None:
    project.database.type = database_type
    write_env(project, *lines)
    server = mysql_server(project)
    assert (str(server.address) if server else None) == address
    # What they need is in their `.env` already.
    assert service_environment(project) == {}


@pytest.mark.parametrize("database_type", ["mysql", "postgres", "none"])
@pytest.mark.parametrize(
    ("switched_on", "lines", "address", "managed"),
    [
        (False, [], None, None),
        (True, [], "127.0.0.1:6389", True),
        (False, ["REDIS_URL=redis://localhost:6389/2"], "127.0.0.1:6389", True),
        (False, ["REDIS_PORT=6389"], "127.0.0.1:6389", True),
        (True, ["REDIS_URL=redis://localhost:6379/0"], "localhost:6379", False),
        (True, ["CELERY_BROKER_URL=redis://localhost"], "localhost:6379", False),
        (True, ["redis_url='redis://:secret@cache.example.com:6380'"], "cache.example.com:6380", False),
        (False, ["REDIS_HOST=redis"], "redis:6379", False),
    ],
)
def test_which_redis_a_project_uses(project, database_type, switched_on, lines, address, managed) -> None:
    project.database.type = database_type
    project.cache = CacheConfig(type="redis" if switched_on else "none")
    write_env(project, *lines)
    server = redis_server(project)
    if address is None:
        assert server is None
    else:
        assert (str(server.address), server.managed, server.named) == (address, managed, bool(lines))
    told = [name for name in service_environment(project) if name.startswith("REDIS_")]
    assert bool(told) == (switched_on and managed)


def test_what_djamp_pro_wrote_into_the_env_does_not_count(project) -> None:
    # Otherwise a project could never leave its server.
    write_env(project, database.MANAGED_ENV_BEGIN, "DB_HOST=127.0.0.1", "DB_PORT=33069",
              "REDIS_PORT=6389", database.MANAGED_ENV_END)  # fmt: skip
    project.database.type = "none"
    assert services_of(project) == []


# What a project gets to know


def test_a_project_without_an_env_gets_everything_it_needs(project) -> None:
    project.cache.type = "redis"
    assert service_environment(project) == {
        "DB_HOST": "127.0.0.1",
        "DB_PORT": "33069",
        "DB_NAME": "myshop_db",
        "DB_USER": "myshop_user",
        "DB_PASSWORD": "",
        "DATABASE_URL": "mysql://myshop_user@127.0.0.1:33069/myshop_db",
        "REDIS_HOST": "127.0.0.1",
        "REDIS_PORT": "6389",
        "REDIS_URL": "redis://127.0.0.1:6389/0",
    }


@pytest.mark.parametrize(
    ("name", "domain", "user"),
    [
        ("متجر", "shop.test", "shop_user"),
        ("متجر", "متجر.test", "djamp_user"),
        ("A very long name for a small shop", "shop.test", "averylongnameforasmallsh_user"),
    ],
)
def test_the_name_of_the_user_is_one_that_mysql_takes(project, name, domain, user) -> None:
    project.name, project.domain = name, domain
    assert service_environment(project)["DB_USER"] == user
    assert len(user) <= 32


def test_the_variables_that_a_project_reads_are_changed_too(project) -> None:
    project.cache.type = "redis"
    write_env(project, "MYSQL_DATABASE=shop", "MYSQL_USER=ali", "MYSQL_PASSWORD=secret", "REDIS_DB=3",
              "REDIS_PASSWORD=for another Redis")  # fmt: skip
    told = service_environment(project)
    for prefix in ("MYSQL", "DB"):
        assert [told[f"{prefix}_{part}"] for part in ("HOST", "PORT", "USER", "PASSWORD")] == [
            "127.0.0.1", "33069", "ali", "secret"
        ]  # fmt: skip
    assert told["MYSQL_DATABASE"] == told["DB_NAME"] == "shop"
    assert (told["REDIS_DB"], told["REDIS_URL"]) == ("3", "redis://127.0.0.1:6389/3")
    # DJAMP PRO's Redis has none, and refuses to be given one.
    assert told["REDIS_PASSWORD"] == ""


@pytest.mark.parametrize("name", ["DATABASE_URL", "database_url"])
def test_the_driver_and_the_options_of_a_url_stay(project, name) -> None:
    write_env(project, f"{name}=mysql+pymysql://ali:p%40ss@localhost:33069/shop?charset=utf8mb4")
    told = service_environment(project)
    # Never `localhost`, for which MySQL's own library ignores the port.
    assert told[name] == "mysql+pymysql://ali:p%40ss@127.0.0.1:33069/shop?charset=utf8mb4"
    assert (told["DB_HOST"], told["DB_PASSWORD"]) == ("127.0.0.1", "p@ss")
    assert len([key for key in told if key.upper() == "DATABASE_URL"]) == 1


@pytest.mark.parametrize("database_type", ["mysql", "none"])
@pytest.mark.parametrize(
    ("line", "name", "value"),
    [
        (
            "SQLALCHEMY_DATABASE_URI=mysql+pymysql://ali:p%40ss@localhost:33069/shop?charset=utf8mb4",
            "SQLALCHEMY_DATABASE_URI",
            "mysql+pymysql://ali:p%40ss@127.0.0.1:33069/shop?charset=utf8mb4",
        ),
        ("SHOP_DB=mysql://ali@[::1]:33069/shop", "SHOP_DB", "mysql://ali@127.0.0.1:33069/shop"),
        ("DB_HOST=localhost\nDB_PORT=33069", "DB_HOST", "127.0.0.1"),
        ("MYSQL_PORT=33069", "MYSQL_HOST", "127.0.0.1"),
    ],
)
def test_no_variable_calls_the_mysql_of_djamp_pro_localhost(project, database_type, line, name, value) -> None:
    # MySQL's own library would ignore the port and connect to the user's own server.
    project.database.type = database_type
    write_env(project, line)
    told = service_environment(project)
    assert told[name] == value
    assert database_type == "mysql" or len(told) == 1


def test_what_belongs_to_another_server_stays_out_of_it(project) -> None:
    project.cache.type = "redis"
    write_env(project, "DB_PORT=33069", "MYSQL_HOST=old.example.com", "MYSQL_USER=old", "MYSQL_PASSWORD=old",
              "OLD_SHOP=mysql://old:old@old.example.com/old", "REDIS_HOST=old.example.com", "REDIS_DB=5",
              "CACHE_URL=redis://127.0.0.1:6389/1")  # fmt: skip
    assert service_environment(project) == {
        "DB_HOST": "127.0.0.1",
        "DB_PORT": "33069",
        "DB_NAME": "myshop_db",
        "DB_USER": "myshop_user",
        "DB_PASSWORD": "",
        "DATABASE_URL": "mysql://myshop_user@127.0.0.1:33069/myshop_db",
        "REDIS_URL": "redis://127.0.0.1:6389/1",
    }


def test_the_password_of_another_root_is_not_used(project) -> None:
    write_env(project, "DB_USER=root", "DB_PASSWORD=root", "DB_NAME=shop")
    assert service_environment(project)["DB_PASSWORD"] == ""
    write_env(project, "DB_USER=root", "DB_PASSWORD=root", "DB_NAME=shop", "DB_PORT=33069")
    assert service_environment(project)["DB_PASSWORD"] == "root"


@pytest.mark.parametrize(
    ("line", "password"),
    [
        ("DB_PASSWORD=a#b  # a comment", "a#b"),
        ("DB_PASSWORD=  # none", ""),
        ("DB_PASSWORD='a # b'  # a comment", "a # b"),
        (r'DB_PASSWORD="say \"hi\" \\o/"', r'say "hi" \o/'),
        (r'DB_PASSWORD="\"#1\""  # a comment', '"#1"'),
        ('DB_PASSWORD="my "shop""', 'my "shop"'),
    ],
)
def test_the_env_is_read_as_the_project_reads_it(project, line, password) -> None:
    write_env(project, line)
    assert service_environment(project)["DB_PASSWORD"] == password


def test_postgres_projects_keep_the_database_that_they_have(project) -> None:
    # It was created under this name, so the name is still read like that.
    project.database.type = "postgres"
    write_env(project, "DB_NAME=shop  # a comment", "DB_USER='ali'")
    found = hydrate_database(project).database
    assert (found.name, found.username) == ("shop  # a comment", "ali")


@pytest.mark.parametrize("value", ["two words", "a #b", "it's", "100%", "\"it's\" a\\b"])
def test_values_with_special_characters_survive_the_env_file(project, value) -> None:
    write_env(project, f"DATABASE_URL=mysql://ali:{quote(value)}@localhost:33069/shop")
    assert database._sync_managed_env_block(project, env_additions(project)).success
    _, block = database._read_dotenv(project)
    assert database._dotenv_value(block["DB_PASSWORD"]) == value


def test_mysqlclient_is_compiled_against_the_same_mysql(project, homebrew, manager) -> None:
    folder = homebrew.add("mysql@8.4", "mysql", "8.4.13").parent
    assert package_build_environment(project) == {}
    header = folder / "include" / "mysql" / "mysql.h"
    header.parent.mkdir(parents=True)
    header.touch()
    flags = {
        "MYSQLCLIENT_CFLAGS": f"-I{header.parent}",
        "MYSQLCLIENT_LDFLAGS": f"-L{folder / 'lib'} -lmysqlclient",
    }
    assert package_build_environment(project) == flags
    project.database.type = "none"
    assert package_build_environment(project) == {}
    write_env(project, f"DB_PORT={manager.port('mysql')}")
    assert package_build_environment(project) == flags


# Starting


def test_mysql_starts_with_the_project_and_has_its_database(project, homebrew, manager) -> None:
    programs = homebrew.add("mysql@8.4", "mysql", "8.4.13")
    write_env(project, "SECRET_KEY=abc", "DB_NAME=my-shop", 'DB_PASSWORD="it\'s a \\secret"')
    assert start(project) == CommandResult(success=True)
    assert manager.is_running("mysql")
    calls = read_calls(programs / "mysql-calls")
    assert calls[1]["stdin"].splitlines() == [
        "CREATE DATABASE IF NOT EXISTS `my-shop`;",
        "CREATE USER IF NOT EXISTS 'myshop_user'@'localhost' IDENTIFIED BY 'it''s a \\\\secret';",
        "GRANT ALL PRIVILEGES ON `my-shop`.* TO 'myshop_user'@'localhost';",
    ]
    assert calls[1]["password"] == ""
    # What the project itself does.
    assert calls[-1]["password"] == "it's a \\secret"
    assert {"--user=myshop_user", "--database=my-shop"} < set(calls[-1]["args"])
    assert not any("secret" in argument for entry in calls for argument in entry["args"])

    # The next start sees that everything is there.
    assert start(project).success
    assert [entry["stdin"] for entry in read_calls(programs / "mysql-calls")[len(calls) :]] == ["SELECT 1;"]


def test_the_env_gets_only_what_it_lacks(project, homebrew, manager) -> None:
    homebrew.add("mysql@8.4", "mysql", "8.4.13")
    port = manager.port("mysql")
    own_lines = ["# Shop", "DB_HOST=127.0.0.1", f"DB_PORT={port}", "DB_NAME=shop", "DB_USER=ali", "DB_PASSWORD=x"]
    write_env(project, *own_lines)
    dotenv(project).chmod(0o600)
    assert start(project).success
    assert dotenv(project).read_text().splitlines() == [
        *own_lines,
        "",
        database.MANAGED_ENV_BEGIN,
        f"DATABASE_URL=mysql://ali:x@127.0.0.1:{port}/shop",
        database.MANAGED_ENV_END,
    ]
    assert stat.S_IMODE(dotenv(project).stat().st_mode) == 0o600
    assert [path.name for path in Path(project.path).iterdir() if path.name.startswith(".env")] == [".env"]

    # And loses it again when the project moves to another server.
    own_lines[2] = "DB_PORT=3306"
    write_env(project, *own_lines, *dotenv(project).read_text().splitlines()[len(own_lines) :])
    assert start(project).success
    assert dotenv(project).read_text().splitlines() == own_lines


def test_a_pipe_in_the_place_of_the_env_stays_one(project) -> None:
    # That is how 1Password passes secrets on without writing them to the disk.
    os.mkfifo(dotenv(project))
    assert not database._sync_managed_env_block(project, {"DB_HOST": "127.0.0.1"}).success
    assert dotenv(project).is_fifo()


def test_a_project_without_a_database_can_name_djamp_pros_mysql(project, homebrew, manager) -> None:
    programs = homebrew.add("mysql@8.4", "mysql", "8.4.13")
    project.database.type = "none"
    own_lines = ["DB_HOST=localhost", f"DB_PORT={manager.port('mysql')}", "DB_NAME=shop", "DB_USER=ali"]
    write_env(project, *own_lines)
    assert start(project).success
    assert "CREATE DATABASE IF NOT EXISTS `shop`;" in read_calls(programs / "mysql-calls")[1]["stdin"]
    lines = dotenv(project).read_text().splitlines()
    assert lines == [*own_lines, "", database.MANAGED_ENV_BEGIN, "DB_HOST=127.0.0.1", database.MANAGED_ENV_END]

    # That line would lead it back from another server.
    own_lines[:2] = ["DB_HOST=db.example.com", "DB_PORT=3306"]
    write_env(project, *own_lines, *lines[len(own_lines) :])
    assert start(project).success
    assert dotenv(project).read_text().splitlines() == own_lines

    # What it has from the time with a PostgreSQL is as before.
    block = ["", database.MANAGED_ENV_BEGIN, "DB_HOST=127.0.0.1", "DB_PORT=54329",
             "DATABASE_URL=postgres://ali:@127.0.0.1:54329/shop", database.MANAGED_ENV_END]  # fmt: skip
    write_env(project, "SECRET_KEY=abc", *block)
    assert start(project).success
    assert dotenv(project).read_text().splitlines() == ["SECRET_KEY=abc", *block]


def test_a_changed_password_works_and_the_earlier_one_too(project, homebrew, manager) -> None:
    programs = homebrew.add("mysql@8.4", "mysql", "8.4.13")
    for value in ("", "first", "second"):
        write_env(project, f"DB_PASSWORD={value}")
        assert start(project) == CommandResult(success=True)
        assert read_calls(programs / "mysql-calls")[-1]["stdin"].startswith(("SELECT 1", "ALTER USER"))
    # Two projects with the same user name do not lock each other out.
    asked = len(read_calls(programs / "mysql-calls"))
    write_env(project, "DB_PASSWORD=first")
    assert start(project).success
    assert len(read_calls(programs / "mysql-calls")) == asked + 1


def test_the_password_of_root_is_never_changed(project, homebrew, manager) -> None:
    programs = homebrew.add("mysql@8.4", "mysql", "8.4.13")
    write_env(project, "DB_USER=root", "DB_PASSWORD=root")
    assert start(project).success
    write_env(project, "DB_USER=root", "DB_PASSWORD=root", f"DB_PORT={manager.port('mysql')}")
    assert "has a password for `root`" in start(project).error
    statements = "".join(entry["stdin"] for entry in read_calls(programs / "mysql-calls"))
    assert "CREATE DATABASE" in statements
    assert "USER" not in statements


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        ("DB_NAME=shop`; DROP DATABASE other", "cannot create a database with the name"),
        ("DB_USER=a user name that is much too long", "cannot create a user with the name"),
    ],
)
def test_a_name_that_mysql_would_not_take_is_explained(project, homebrew, manager, line, expected) -> None:
    programs = homebrew.add("mysql@8.4", "mysql", "8.4.13")
    write_env(project, line)
    result = start(project)
    assert not result.success and expected in result.error
    assert read_calls(programs / "mysql-calls") == []


@pytest.mark.parametrize("database_type", ["mysql", "none"])
def test_nothing_starts_for_a_project_with_its_own_servers(project, homebrew, manager, database_type) -> None:
    homebrew.add("mysql@8.4", "mysql", "8.4.13")
    homebrew.add("redis", "redis", "8.12.2")
    project.database.type = database_type
    project.cache.type = "redis"
    write_env(project, "DB_PORT=3306", "REDIS_URL=redis://localhost:6379/0")
    before = dotenv(project).read_text()
    assert start(project).success
    assert not manager.is_running("mysql") and not manager.is_running("redis")
    assert dotenv(project).read_text() == before


def test_redis_starts_with_a_project_that_has_it_switched_on(project, homebrew, manager) -> None:
    homebrew.add("redis", "redis", "8.12.2")
    project.database.type = "none"
    assert start(project).success
    assert not manager.is_running("redis") and not dotenv(project).exists()

    project.cache.type = "redis"
    assert start(project).success
    assert manager.is_running("redis")
    port = manager.port("redis")
    assert dotenv(project).read_text().splitlines()[1:-1] == [
        "REDIS_HOST=127.0.0.1",
        f"REDIS_PORT={port}",
        f"REDIS_URL=redis://127.0.0.1:{port}/0",
    ]
    project.cache.type = "none"
    assert start(project).success
    assert dotenv(project).read_text().strip() == ""


# The start of a project as a whole


def launch(project: Project) -> dict:
    save_registry_sync(Registry(projects=[project]))
    return asyncio.run(main.start_project(PROJECT_ID))


def test_the_project_starts_after_its_servers_and_knows_them(project, homebrew, manager, started) -> None:
    homebrew.add("mysql@8.4", "mysql", "8.4.13")
    homebrew.add("redis", "redis", "8.12.2")
    project.cache.type = "redis"
    write_env(project, "DB_PASSWORD=secret")
    assert launch(project)["message"] == "Project started"
    assert manager.is_running("mysql") and manager.is_running("redis")
    assert (started.env["DB_PORT"], started.env["DB_PASSWORD"]) == (str(manager.port("mysql")), "secret")
    assert started.env["REDIS_PORT"] == str(manager.port("redis"))

    shown = asyncio.run(main.get_projects())[0]
    assert (shown.status, shown.database.name, shown.database.username) == ("running", "myshop_db", "myshop_user")
    assert [(service.id, service.managed, service.named) for service in shown.services] == [
        ("mysql", True, False), ("redis", True, False)
    ]  # fmt: skip
    # Neither the password nor what follows from the `.env` is stored.
    stored = load_registry_sync().projects[0]
    assert (stored.services, stored.database.password) == ([], "")
    assert "secret" not in paths()["registry"].read_text()


def test_a_project_learns_why_its_mysql_or_redis_did_not_start(project, homebrew, manager, started) -> None:
    def reason() -> str:
        with pytest.raises(HTTPException) as failure:
            launch(project)
        assert load_registry_sync().projects[0].status == "error"
        assert not started.open and not dotenv(project).exists()
        return failure.value.detail

    project.cache.type = "redis"
    assert reason() == "MySQL is not installed."
    homebrew.add("mysql@8.4", "mysql", "8.4.13")
    assert reason() == "Redis is not installed."


def test_a_project_can_be_stopped_and_changed_while_mysql_starts(project, homebrew, manager, started) -> None:
    programs = homebrew.add("mysql@8.4", "mysql", "8.4.13")

    async def meanwhile(action) -> Optional[BaseException]:
        (programs / "hold-start").touch()
        save_registry_sync(Registry(projects=[project]))
        starting = asyncio.create_task(main.start_project(PROJECT_ID))
        while manager.status("mysql", load_registry_sync().settings)["state"] != "starting":
            await asyncio.sleep(0.01)
        await action
        homebrew.release()
        outcome = (await asyncio.gather(starting, return_exceptions=True))[0]
        await asyncio.to_thread(manager.stop, "mysql")
        return outcome if isinstance(outcome, BaseException) else None

    async def scenario() -> None:
        stopped = await meanwhile(main.stop_project(PROJECT_ID))
        assert isinstance(stopped, HTTPException) and stopped.status_code == 409
        assert not started.open and load_registry_sync().projects[0].status == "stopped"

        assert await meanwhile(main.patch_project(PROJECT_ID, {"name": "New name"})) is None
        assert started.open and load_registry_sync().projects[0].name == "New name"

    asyncio.run(scenario())


def test_postgres_projects_start_as_before(project, homebrew, manager, started, monkeypatch) -> None:
    port = manager.port("postgres")
    monkeypatch.setattr(main, "MANAGED_POSTGRES_PORT", port)
    homebrew.add("postgresql@14", "postgres", "14.24")
    homebrew.add("redis", "redis", "8.12.2")
    project.database = DatabaseConfig(type="postgres")
    write_env(project, "DB_NAME=shop", "DB_USER=ali", "DB_PASSWORD=a b", "DB_PORT=5432")
    launch(project)
    lines = dotenv(project).read_text().splitlines()
    assert lines[5:] == [
        database.MANAGED_ENV_BEGIN,
        "DB_HOST=127.0.0.1",
        f"DB_PORT={port}",
        "DB_NAME=shop",
        "DB_USER=ali",
        "DB_PASSWORD=a b",
        f"DATABASE_URL=postgres://ali:a b@127.0.0.1:{port}/shop",
        database.MANAGED_ENV_END,
    ]
    assert manager.is_running("postgres") and not manager.is_running("redis")

    # With Redis, the same lines and a few more.
    started.open = False
    main.PROJECT_PROCESSES.clear()
    project.cache.type = "redis"
    launch(project)
    assert dotenv(project).read_text().splitlines()[:-1] == [
        *lines[:-1],
        "REDIS_HOST=127.0.0.1",
        f"REDIS_PORT={manager.port('redis')}",
        f"REDIS_URL=redis://127.0.0.1:{manager.port('redis')}/0",
    ]
    assert manager.is_running("redis")


@pytest.mark.parametrize(
    ("lines", "where"),
    [
        (["DB_NAME=shop"], "mysql --no-defaults -h 127.0.0.1 -P 33069 -u myshop_user -D shop"),
        (["DATABASE_URL=mysql://ali:secret@localhost:3306/shop"], "mysql -h 127.0.0.1 -P 3306 -u ali -D shop"),
        (["DB_HOST=/tmp/my own.sock", "DB_USER=ali"], "mysql -S '/tmp/my own.sock' -u ali -D mysql"),
    ],
)
def test_the_database_shell_opens_the_server_that_the_project_uses(project, lines, where) -> None:
    write_env(project, *lines)
    save_registry_sync(Registry(projects=[project]))
    command = asyncio.run(main.open_db_shell(PROJECT_ID))["message"]
    assert command.endswith(where)
    assert ("MYSQL_PWD=secret " in command) == ("secret" in lines[0])
