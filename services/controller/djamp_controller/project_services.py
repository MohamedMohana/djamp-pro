"""The MySQL and the Redis of a project.

They start together with the project, as its PostgreSQL does. A project uses DJAMP PRO's
MySQL when it was added with MySQL, and DJAMP PRO's Redis when that is switched on for
it. It also uses them when its `.env` names their address.

The `.env` has the last word. When it names another server, such as the user's own MySQL
on port 3306, the project keeps using that one: DJAMP PRO starts nothing for it and does
not tell it about a server.
"""

from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Dict, Iterator, List, NamedTuple, Optional, Sequence, Tuple
from urllib.parse import quote, unquote

from .database import (
    _hydrate_project_db_from_dotenv,
    _read_dotenv,
    _service_tool,
    _start_service,
    _sync_managed_env_block,
)
from .local_services.base import HOST, service_env
from .local_services.catalog import MANAGER
from .models import CommandResult, Project, ProjectService
from .paths import paths
from .subprocess_security import _run_blocking

_THIS_MAC = frozenset({"", HOST, "localhost", "::1", "0.0.0.0"})

# What the parts of an address are called in a `.env`, behind a prefix such as DB_.
_PARTS: Dict[str, Tuple[str, ...]] = {
    "host": ("HOST",),
    "port": ("PORT",),
    "name": ("NAME", "DATABASE", "DB"),
    "user": ("USER", "USERNAME"),
    "password": ("PASSWORD", "PASS"),
}

_URL = re.compile(
    r"(?P<scheme>[\w.+-]+)://"
    # People forget to encode the special characters of a password.
    r"(?:(?P<user>[^:/]*)(?::(?P<password>[^?]*))?@)?"
    r"(?P<where>\[(?P<ipv6>[^]]*)\]|(?P<host>[^:/?#]*))(?::(?P<port>\d*))?"
    r"(?:/(?P<name>[^?#]*))?(?P<rest>.*)"
)


class Address(NamedTuple):
    """A server and the login for it, as a `.env` names them. Every part may be missing."""

    host: str = ""
    port: str = ""
    name: str = ""
    user: str = ""
    password: str = ""
    # Of a URL only: `mysql+pymysql`, and `?charset=utf8mb4`.
    scheme: str = ""
    rest: str = ""

    def __str__(self) -> str:
        if self.host.startswith("/"):
            return self.host  # a socket
        return f"[{self.host}]:{self.port}" if ":" in self.host else f"{self.host}:{self.port}"

    def is_elsewhere(self, port: str) -> bool:
        """Whether it cannot be the server on this port of this Mac."""
        return self.host.lower() not in _THIS_MAC or self.port not in ("", port)

    def is_here(self, port: str) -> bool:
        """Whether it names the server on this port of this Mac."""
        return self.port == port and not self.is_elsewhere(port)


class Server(NamedTuple):
    """The server that a project uses, with everything needed to log in."""

    address: Address
    # Whether it is DJAMP PRO's.
    managed: bool
    # Whether the project's `.env` names it. Otherwise its settings in DJAMP PRO do.
    named: bool


class _Kind(NamedTuple):
    """How projects name the servers of one service."""

    service: str
    schemes: Tuple[str, ...]
    prefixes: Tuple[str, ...]
    usual_port: str
    # What a project gets to know: these parts behind the first prefix, and a URL.
    told: Tuple[str, ...]
    url_name: str


_MYSQL = _Kind(
    "mysql",
    schemes=("mysql", "mariadb"),
    prefixes=("DB", "MYSQL", "DATABASE"),
    usual_port="3306",
    told=("host", "port", "name", "user", "password"),
    url_name="DATABASE_URL",
)
_REDIS = _Kind(
    "redis",
    schemes=("redis",),
    prefixes=("REDIS",),
    usual_port="6379",
    told=("host", "port"),
    url_name="REDIS_URL",
)


# Which servers a project uses


def mysql_server(project: Project) -> Optional[Server]:
    database = project.database
    if database.type == "postgres":
        return None
    addresses = _addresses(_MYSQL, _user_env(project))
    server = _choose(_MYSQL, addresses, wanted=database.type == "mysql")
    # Without MySQL in its settings, the variables may well name a PostgreSQL.
    if server is None or (database.type == "none" and not server.managed):
        return None

    known = _that_fit(server, addresses)
    name = next((address.name for address in known if address.name), "")
    account = next((address for address in known if address.user), None) or next(
        (address for address in known if address.password), Address()
    )
    user, password = account.user, account.password
    if server.managed and database.type == "mysql":
        name = name or database.name or f"{_short_name(project)}_db"
        user = user or database.username or f"{_short_name(project)}_user"
    if user == "root" and not server.named:
        # That is the password of another MySQL. In DJAMP PRO's, root has none.
        password = ""
    return server._replace(address=server.address._replace(name=name, user=user, password=password))


def redis_server(project: Project) -> Optional[Server]:
    addresses = _addresses(_REDIS, _user_env(project))
    server = _choose(_REDIS, addresses, wanted=project.cache.type == "redis")
    if server is None or not server.managed:
        return server
    number = next((address.name for address in _that_fit(server, addresses) if address.name), "0")
    # DJAMP PRO's has no login.
    return server._replace(address=server.address._replace(name=number, user="", password=""))


def services_of(project: Project) -> List[ProjectService]:
    """The same for the window."""
    servers = {"mysql": mysql_server(project), "redis": redis_server(project)}
    return [
        ProjectService(
            id=service, address=str(server.address), managed=server.managed, named=server.named
        )
        for service, server in servers.items()
        if server is not None
    ]


def hydrate_database(project: Project) -> Project:
    """Fill in the name and login of the project's database from its `.env`."""
    server = mysql_server(project) if project.database.type == "mysql" else None
    if server is None:
        return _hydrate_project_db_from_dotenv(project)
    project.database.name = server.address.name or project.database.name
    project.database.username = server.address.user or project.database.username
    project.database.password = server.address.password
    return project


def _user_env(project: Project) -> Dict[str, str]:
    """What the user wrote into the project's `.env`: without DJAMP PRO's own block."""
    env, _ = _read_dotenv(project)

    def value_of(reference: "re.Match[str]") -> str:
        return env.get(reference[1]) or reference[2] or ""

    return {
        key: re.sub(r"\$\{(\w+)(?::-([^}]*))?\}", value_of, value) for key, value in env.items()
    }


def _addresses(kind: _Kind, env: Dict[str, str]) -> List[Address]:
    found = [address for value in env.values() if (address := _from_url(kind, value))]
    return found + [address for _, _, address in _groups(kind, env) if any(address)]


def _groups(kind: _Kind, env: Dict[str, str]) -> Iterator[Tuple[str, Dict[str, str], Address]]:
    """The variables that belong together, such as DB_HOST and DB_PORT: their prefix, their
    names by the part that they hold, and the address that they give."""
    for prefix in kind.prefixes:
        names = _names_used(prefix, env)
        yield prefix, names, Address(**{part: env[name] for part, name in names.items()})


def _from_url(kind: _Kind, value: str) -> Optional[Address]:
    match = _URL.fullmatch(value)
    if match is None or not match["scheme"].lower().startswith(kind.schemes):
        return None
    return Address(
        host=match["ipv6"] or match["host"] or "",
        port=match["port"] or kind.usual_port,
        name=unquote(match["name"] or ""),
        user=unquote(match["user"] or ""),
        password=unquote(match["password"] or ""),
        scheme=match["scheme"],
        rest=match["rest"],
    )


def _names_used(prefix: str, env: Dict[str, str]) -> Dict[str, str]:
    """Which variables behind a prefix the `.env` has, by the part that they hold."""
    written = _written_names(env)
    return {
        part: written[name]
        for part, endings in _PARTS.items()
        for ending in reversed(endings)
        if (name := f"{prefix}_{ending}") in written
    }


def _written_names(env: Dict[str, str]) -> Dict[str, str]:
    """How the `.env` writes each name. A project that reads it with Pydantic can have
    `redis_url` there."""
    return {name.upper(): name for name in env}


def _choose(kind: _Kind, addresses: Sequence[Address], wanted: bool) -> Optional[Server]:
    port = str(MANAGER.port(kind.service))
    ours = next((a for a in addresses if a.is_here(port)), None)
    other = next((a for a in addresses if a.is_elsewhere(port)), None)
    if ours is None and other is not None:
        complete = other._replace(
            host=other.host or "localhost", port=other.port or kind.usual_port
        )
        return Server(complete, managed=False, named=True)
    if ours is None and not wanted:
        return None
    return Server(
        (ours or Address())._replace(host=HOST, port=port), managed=True, named=ours is not None
    )


def _that_fit(server: Server, addresses: Sequence[Address]) -> List[Address]:
    """Where the name and login for a server can come from. A `.env` can have them in another
    place than the address."""
    if server.managed:
        # Those of the user's other servers are no use here.
        port = server.address.port
        addresses = [address for address in addresses if not address.is_elsewhere(port)]
    return [server.address, *addresses]


def _short_name(project: Project) -> str:
    """The project's name as a part of a user name, which MySQL limits to 32 characters."""
    for text in (project.name, project.domain.partition(".")[0]):
        short = re.sub(r"[^a-z0-9_]", "", text.lower()).strip("_")[:24]
        if short:
            return short
    return "djamp"


# What the project gets to know


def service_environment(project: Project) -> Dict[str, str]:
    """The variables that lead a project to the servers that DJAMP PRO chose for it."""
    env = _user_env(project)
    values: Dict[str, str] = {}
    mysql = mysql_server(project)
    if mysql and mysql.managed:
        values.update(_without_localhost(_MYSQL, mysql.address.port, env))
        if project.database.type == "mysql":
            values.update(_variables(_MYSQL, mysql.address, env))
    redis = redis_server(project) if project.cache.type == "redis" else None
    if redis and redis.managed:
        values.update(_variables(_REDIS, redis.address, env))
    return values


def env_additions(project: Project) -> Dict[str, str]:
    """Those of them that the project's `.env` does not have yet, or has differently."""
    env = _user_env(project)
    return {
        name: _in_dotenv(value)
        for name, value in service_environment(project).items()
        if env.get(name) != value
    }


def _without_localhost(kind: _Kind, port: str, env: Dict[str, str]) -> Dict[str, str]:
    """The variables that name DJAMP PRO's MySQL, with 127.0.0.1 as its host.

    With `localhost` MySQL's own library ignores the port and connects to the usual server
    of the Mac, which is the user's own.
    """
    values: Dict[str, str] = {}
    for name, value in env.items():
        written = _from_url(kind, value)
        if written and written.is_here(port) and written.host != HOST:
            start, end = _URL.fullmatch(value).span("where")
            values[name] = f"{value[:start]}{HOST}{value[end:]}"
    for prefix, names, written in _groups(kind, env):
        if written.is_here(port) and written.host != HOST:
            values[names.get("host", f"{prefix}_HOST")] = HOST
    return values


def _variables(kind: _Kind, address: Address, env: Dict[str, str]) -> Dict[str, str]:
    """The address under DJAMP PRO's names, and under those that the project reads."""
    parts = address._asdict()
    values: Dict[str, str] = {}
    for prefix, used, written in _groups(kind, env):
        if written.is_elsewhere(address.port):
            continue  # Those are for something else.
        if prefix == kind.prefixes[0]:
            values.update({f"{prefix}_{_PARTS[part][0]}": parts[part] for part in kind.told})
        if used:
            names = {"host": f"{prefix}_HOST", "port": f"{prefix}_PORT", **used}
            values.update({name: parts[part] for part, name in names.items()})

    url_name = _written_names(env).get(kind.url_name, kind.url_name)
    written = _from_url(kind, env.get(url_name, "")) or Address()
    if not written.is_elsewhere(address.port):
        # A project can choose its driver here, as in `mysql+pymysql://`.
        values[url_name] = _url(
            address._replace(
                name=written.name or address.name,
                scheme=written.scheme or kind.service,
                rest=written.rest,
            )
        )
    return values


def _url(address: Address) -> str:
    login = quote(address.user, safe="")
    if address.password:
        login += ":" + quote(address.password, safe="")
    return (
        f"{address.scheme}://{login + '@' if login else ''}{address}"
        f"/{quote(address.name, safe='')}{address.rest}"
    )


def _in_dotenv(value: str) -> str:
    """The value as it is written in a `.env`, where a space or `#` can end it."""
    if not re.search(r"[\s#'\"]", value):
        return value
    if not re.search(r"['\\]", value):
        return f"'{value}'"
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def package_build_environment(project: Project) -> Dict[str, str]:
    """Where `mysqlclient`, the package that Django uses for MySQL, finds MySQL's library.

    It is compiled on the Mac. Without these variables it asks `pkg-config`, which is
    not on every Mac and does not know every MySQL.
    """
    client = MANAGER.program("mysql", "mysql") if mysql_server(project) else None
    if not client:
        return {}
    folder = Path(client).parent.parent
    include, library = folder / "include" / "mysql", folder / "lib"
    if not (include / "mysql.h").is_file():
        return {}
    return {
        "MYSQLCLIENT_CFLAGS": f"-I{include}",
        "MYSQLCLIENT_LDFLAGS": f"-L{library} -lmysqlclient",
    }


# Starting them


async def start_services(project: Project) -> CommandResult:
    """Start the servers of DJAMP PRO that the project uses, and prepare them for it."""
    mysql, redis = mysql_server(project), redis_server(project)
    if mysql and mysql.managed:
        ready = await _start_service("mysql")
        if ready.success and mysql.address.name and mysql.address.user:
            ready = await asyncio.to_thread(_ensure_mysql_database, mysql.address)
        if not ready.success:
            return ready
    if redis and redis.managed:
        ready = await _start_service("redis")
        if not ready.success:
            return ready
    if project.database.type != "postgres":
        # A project that does not start keeps its `.env` as it was. A failure to write it
        # is no reason to stop: the project gets the same values when DJAMP PRO runs it.
        _, block = _read_dotenv(project)
        if mysql or not block.get("DATABASE_URL", "").startswith("postgres"):
            block = {}
        # Otherwise the project had a PostgreSQL before, and still has the lines for it.
        kept = {name: value for name, value in block.items() if not name.startswith("REDIS_")}
        _sync_managed_env_block(project, {**kept, **env_additions(project)})
    return CommandResult(success=True)


def _ensure_mysql_database(login: Address) -> CommandResult:
    """Create the project's database and user, unless the project can already log in."""

    def failed(reason: str) -> CommandResult:
        return CommandResult(success=False, error=f"MySQL is not ready for this project: {reason}")

    client = _service_tool("mysql", "mysql")
    if not client:
        return failed("its client program `mysql` was not found.")
    for kind, name, longest in (("database", login.name, 64), ("user", login.user, 32)):
        if not re.fullmatch(rf"[\w$.@+-]{{1,{longest}}}", name):
            return failed(
                f"DJAMP PRO cannot create a {kind} with the name {name!r} from its .env. "
                f"Use up to {longest} letters, digits, '_' and '-'."
            )

    def run(sql: str, user: str = "root", password: str = "", database: str = "") -> CommandResult:
        command = [
            client,
            # Must come first. Without it the user's own my.cnf would apply.
            "--no-defaults",
            # The client has commands of its own, one of them runs programs. This leaves SQL.
            "--binary-mode",
            f"--host={login.host}",
            f"--port={login.port}",
            f"--user={user}",
        ]
        if database:
            command.append(f"--database={database}")
        env = {
            **service_env(Path(client).parent),
            # As an argument the password would be visible to every program on the Mac.
            "MYSQL_PWD": password,
            # The logins that `mysql_config_editor` keeps are for the user's own servers.
            "MYSQL_TEST_LOGIN_FILE": str(paths()["home"] / "no-login-file"),
        }
        return _run_blocking(command, paths()["home"], env, input_text=sql, timeout=30)

    def can_log_in() -> bool:
        return run("SELECT 1;", login.user, login.password, login.name).success

    if can_log_in():
        return CommandResult(success=True)

    account = f"{_sql_text(login.user)}@'localhost'"
    identified = f"{account} IDENTIFIED BY {_sql_text(login.password)}"
    create = [f"CREATE DATABASE IF NOT EXISTS `{login.name}`;"]
    if login.user != "root":
        create += [
            f"CREATE USER IF NOT EXISTS {identified};",
            f"GRANT ALL PRIVILEGES ON `{login.name}`.* TO {account};",
        ]
    done = run("\n".join(create))
    if done.success and not can_log_in():
        if login.user == "root":
            return failed("its .env has a password for `root`, who has none in DJAMP PRO's MySQL.")
        # The user has another password, from an earlier start or from another project with
        # the same user name. MySQL can keep two, so the other project still gets in.
        done = run(f"ALTER USER {identified} RETAIN CURRENT PASSWORD;")
        if not done.success:
            done = run(f"ALTER USER {identified};")
    return done if done.success else failed((done.error or done.output).strip())


def _sql_text(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace("'", "''")
    return f"'{escaped}'"
