#!/usr/bin/env python3
"""Run the local services for real and talk to them. macOS only.

    services/controller/.venv/bin/python scripts/check-local-services.py --install [service ...]

The tests of the controller use stand-ins for Homebrew and the databases. This script
uses the real ones, through the controller's own API: it installs each service with
Homebrew, starts it, stores something, asks for it, and asks again after a restart. A
Django project that keeps its data in MySQL and Redis has to start them by itself. Then
the script kills the controller, lets the next one take over the servers, and quits it.

It installs software, so without --install it only checks services that are installed, and
the project gets packages that uv downloaded before.
With --controller it runs a packed controller, like the one inside the app, instead of the
source code. The "Local services" workflow does both on GitHub's Macs. All data goes to
temporary folders, and the user's own databases are not touched.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import resource
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any, NamedTuple

ROOT = Path(__file__).resolve().parents[1]
FROM_SOURCE = [sys.executable, str(ROOT / "services" / "controller" / "run_service.py")]
CONTROLLER_PORT = 8765
HOMEBREW = Path("/opt/homebrew" if platform.machine() == "arm64" else "/usr/local")
# Arabic, because a database with the wrong encoding fails on it.
TEXT = "قهوة عربية"


class Failure(Exception):
    pass


# What can go wrong with one service, without a reason to give up on the others.
PROBLEMS = (Failure, OSError, KeyError, IndexError, TypeError, subprocess.TimeoutExpired)


def run(*command: str, stdin: str = "") -> str:
    result = subprocess.run(
        command, input=stdin, capture_output=True, text=True, timeout=60, check=False
    )
    if result.returncode != 0:
        raise Failure(f"{command[0]}: {(result.stderr or result.stdout).strip()[-500:]}")
    return result.stdout.strip()


def web(method: str, url: str, body: Any = None, timeout: float = 60) -> Any:
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data, {"Content-Type": "application/json"}, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as answer:
            content = answer.read().decode()
    except urllib.error.HTTPError as error:
        raise Failure(f"{method} {url}: {error.code} {error.read().decode()[:500]}") from error
    try:
        return json.loads(content)
    except ValueError:
        return content


# What each service is asked. `store` runs once, `ask` must return TEXT every time.


class Questions(NamedTuple):
    store: Callable[[dict[str, Any]], Any]
    ask: Callable[[dict[str, Any]], str]


def psql(status: dict[str, Any], sql: str) -> str:
    program = HOMEBREW / "opt" / f"postgresql@{status['version'].split('.')[0]}" / "bin" / "psql"
    return run(str(program), "-XAtq", "-v", "ON_ERROR_STOP=1", "-f", "-", "-h", "127.0.0.1",
               "-p", str(status["port"]), "-d", "postgres", stdin=sql)


def mysql(status: dict[str, Any], sql: str) -> str:
    program = HOMEBREW / "opt" / f"mysql@{'.'.join(status['version'].split('.')[:2])}" / "bin" / "mysql"
    return run(str(program), "--no-defaults", "--default-character-set=utf8mb4", "-N", "-h", "127.0.0.1",
               "-P", str(status["port"]), "-u", "root", stdin=sql)


def redis(status: dict[str, Any], *command: str) -> str:
    program = HOMEBREW / "opt" / "redis" / "bin" / "redis-cli"
    return run(str(program), "--raw", "-e", "-p", str(status["port"]), *command)


def store_in_redis(status: dict[str, Any]) -> None:
    redis(status, "VADD", "notes", "VALUES", "3", "1", "0", "0", TEXT)
    redis(status, "VADD", "notes", "VALUES", "3", "0", "1", "0", "tea")


def store_in_qdrant(status: dict[str, Any]) -> None:
    notes = f"{status['connection']['url']}/collections/notes"
    web("PUT", notes, {"vectors": {"size": 3, "distance": "Cosine"}})
    points = [
        {"id": 1, "vector": [1, 0, 0], "payload": {"text": TEXT}},
        {"id": 2, "vector": [0, 1, 0], "payload": {"text": "tea"}},
    ]
    web("PUT", f"{notes}/points?wait=true", {"points": points})


def ask_qdrant(status: dict[str, Any]) -> str:
    query = {"query": [0.9, 0.1, 0], "limit": 1, "with_payload": True}
    answer = web("POST", f"{status['connection']['url']}/collections/notes/points/query", query)
    return answer["result"]["points"][0]["payload"]["text"]


def chroma_collections(status: dict[str, Any]) -> str:
    tenant = "tenants/default_tenant/databases/default_database"
    return f"{status['connection']['url']}/api/v2/{tenant}/collections"


def store_in_chroma(status: dict[str, Any]) -> None:
    notes = web("POST", chroma_collections(status), {"name": "notes"})
    records = {"ids": ["1", "2"], "embeddings": [[1, 0, 0], [0, 1, 0]], "documents": [TEXT, "tea"]}
    web("POST", f"{chroma_collections(status)}/{notes['id']}/add", records)


def ask_chroma(status: dict[str, Any]) -> str:
    notes = web("GET", f"{chroma_collections(status)}/notes")
    query = {"query_embeddings": [[0.9, 0.1, 0]], "n_results": 1, "include": ["documents"]}
    answer = web("POST", f"{chroma_collections(status)}/{notes['id']}/query", query)
    return answer["documents"][0][0]


def store_in_opensearch(status: dict[str, Any]) -> None:
    notes = f"{status['connection']['url']}/notes"
    web("PUT", notes, {"mappings": {"properties": {"text": {"type": "text", "analyzer": "arabic"}}}})
    web("PUT", f"{notes}/_doc/1?refresh=true", {"text": TEXT})
    web("PUT", f"{notes}/_doc/2?refresh=true", {"text": "tea"})


def ask_opensearch(status: dict[str, Any]) -> str:
    # "The coffee" finds "coffee", which only works when it understands the language.
    query = {"query": {"match": {"text": "القهوة"}}}
    answer = web("POST", f"{status['connection']['url']}/notes/_search", query)
    return answer["hits"]["hits"][0]["_source"]["text"]


QUESTIONS: dict[str, Questions] = {
    "postgres": Questions(
        lambda status: psql(
            status,
            "CREATE EXTENSION vector; CREATE TABLE notes (text text, embedding vector(3));"
            f"INSERT INTO notes VALUES ('{TEXT}', '[1,0,0]'), ('tea', '[0,1,0]');",
        ),
        # Finds nothing when an Arabic letter counts as two, or "é" has no capital letter. That
        # happens when PostgreSQL has to guess the language, because Finder does not name one.
        lambda status: psql(
            status,
            f"SELECT text FROM notes WHERE length(text) = {len(TEXT)} AND upper('é') = 'É'"
            " ORDER BY embedding <-> '[0.9,0.1,0]' LIMIT 1;",
        ),
    ),
    "mysql": Questions(
        lambda status: mysql(
            status,
            "CREATE DATABASE shop; CREATE TABLE shop.notes (id INT PRIMARY KEY, text TEXT);"
            f"INSERT INTO shop.notes VALUES (1, '{TEXT}'), (2, 'tea');",
        ),
        lambda status: mysql(status, "SELECT text FROM shop.notes WHERE id = 1;"),
    ),
    "redis": Questions(
        store_in_redis,
        lambda status: redis(status, "VSIM", "notes", "VALUES", "3", "0.9", "0.1", "0", "COUNT", "1"),
    ),
    "qdrant": Questions(store_in_qdrant, ask_qdrant),
    "chroma": Questions(store_in_chroma, ask_chroma),
    "opensearch": Questions(store_in_opensearch, ask_opensearch),
}


# A project that keeps the text in MySQL and Redis. It finds both through the variables that
# DJAMP PRO gives it.
PROJECT = {
    ".env": "DB_PASSWORD='two words'",
    "manage.py": """
import sys
from django.core.management import execute_from_command_line
execute_from_command_line(sys.argv)
""",
    "shop/__init__.py": """
try:
    import MySQLdb
except ImportError:
    import pymysql
    pymysql.install_as_MySQLdb()
""",
    "shop/settings.py": """
import os
SECRET_KEY = "only for this check"
ROOT_URLCONF = "shop.urls"
INSTALLED_APPS = ["django.contrib.auth", "django.contrib.contenttypes"]
database = {part: os.environ["DB_" + part] for part in ("NAME", "USER", "PASSWORD", "HOST", "PORT")}
DATABASES = {"default": {"ENGINE": "django.db.backends.mysql", **database}}
cache = "django.core.cache.backends.redis.RedisCache"
CACHES = {"default": {"BACKEND": cache, "LOCATION": os.environ["REDIS_URL"]}}
""",
    "shop/urls.py": """
from django.contrib.auth.models import Group
from django.core.cache import cache
from django.http import JsonResponse
from django.urls import path

def texts(request):
    if "store" in request.GET:
        Group.objects.create(name=request.GET["store"])
        cache.set("text", request.GET["store"], None)
    return JsonResponse({"mysql": Group.objects.get().name, "redis": cache.get("text")})

urlpatterns = [path("", texts)]
""",
}


# Where the services that a browser can talk to show what was stored.
DATA_PAGES: dict[str, Callable[[dict[str, Any]], str]] = {
    "qdrant": lambda status: f"{status['connection']['url']}/collections/notes",
    "chroma": lambda status: f"{chroma_collections(status)}/notes",
    "opensearch": lambda status: f"{status['connection']['url']}/notes/_search",
}


def is_open_to_websites(url: str) -> bool:
    """Whether a browser would let any website read this page."""
    request = urllib.request.Request(url, headers={"Origin": "https://example.com"})
    with urllib.request.urlopen(request, timeout=30) as answer:
        return "Access-Control-Allow-Origin" in answer.headers


# The controller


def is_open(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) == 0


class Controller:
    def __init__(self, command: list[str], home: Path, offline: bool) -> None:
        self.command = command
        self.home = home
        self.offline = offline
        self.process: subprocess.Popen | None = None

    def start(self) -> None:
        # What an app opened from Finder gets, and nothing that changes the system.
        env = {name: os.environ[name] for name in ("HOME", "USER", "TMPDIR") if name in os.environ}
        env.update(
            PATH="/usr/bin:/bin:/usr/sbin:/sbin",
            DJAMP_HOME=str(self.home),
            DJAMP_SKIP_HOSTS="1",
            DJAMP_SKIP_PF="1",
            DJAMP_CADDY_BIN="/usr/bin/true",
            UV_OFFLINE="1" if self.offline else "0",
        )
        self.home.mkdir(parents=True, exist_ok=True)
        with open(self.home / "controller.log", "ab") as log:
            self.process = subprocess.Popen(
                self.command, cwd="/", env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
            )
        deadline = time.monotonic() + 30
        while not is_open(CONTROLLER_PORT):
            if self.process.poll() is not None or time.monotonic() > deadline:
                raise Failure("the controller did not start")
            time.sleep(0.1)

    def end(self, with_signal: signal.Signals) -> None:
        if self.process is not None and self.process.poll() is None:
            self.process.send_signal(with_signal)
            self.process.wait(60)

    def api(self, method: str, path: str, body: Any = None) -> dict[str, Any]:
        # The first start of a project can take minutes, because packages are installed.
        return web(method, f"http://127.0.0.1:{CONTROLLER_PORT}/api{path}", body, timeout=600)

    def call(self, method: str, path: str) -> dict[str, Any]:
        return self.api(method, f"/services{path}")

    def reach(self, service: str, wanted: str, timeout: float) -> dict[str, Any]:
        """Wait for a state. A call answers after 25 seconds even when it takes longer."""
        deadline = time.monotonic() + timeout
        while True:
            status = self.call("GET", f"/{service}")
            if status["state"] == wanted:
                return status
            if status["state"] in ("error", "not_installed") or time.monotonic() > deadline:
                raise Failure(f"{status['state']} instead of {wanted}: {status['problem']}")
            time.sleep(0.2)


def disk_use() -> int:
    return int(run("du", "-sk", str(HOMEBREW / "Cellar")).split()[0]) // 1000


def downloads() -> set[str]:
    folder = Path.home() / "Library" / "Caches" / "Homebrew" / "downloads"
    return {entry.name for entry in folder.iterdir()} if folder.exists() else set()


def install(controller: Controller, service: str) -> None:
    controller.call("POST", f"/{service}/install")
    shown = ""
    while True:
        job = controller.call("GET", f"/{service}")["install"]
        if job["step"] != shown:
            shown = job["step"]
            print(f"   {shown}", flush=True)
        if not job["running"]:
            break
        time.sleep(0.5)
    if job["problem"]:
        raise Failure(job["problem"]["message"])


def listening_addresses(pid: int) -> list[str]:
    fields = run("lsof", "-nP", "-a", "-p", str(pid), "-iTCP", "-sTCP:LISTEN", "-Fn")
    return sorted({line[1:] for line in fields.splitlines() if line.startswith("n")})


def expect_text(service: str, status: dict[str, Any], when: str) -> None:
    answer = QUESTIONS[service].ask(status)
    if answer != TEXT:
        raise Failure(f"wrong answer {when}: {answer!r}")


def check(controller: Controller, service: str, may_install: bool) -> dict[str, str]:
    row: dict[str, str] = {}
    status = controller.call("GET", f"/{service}")
    if status["install"]["formulas"] and may_install:
        print(f"   brew install {' '.join(status['install']['formulas'])}", flush=True)
        used, kept = disk_use(), downloads()
        began = time.monotonic()
        install(controller, service)
        row["Installed in"] = f"{time.monotonic() - began:.0f} s"
        row["Added to the disk"] = f"{disk_use() - used} MB"
        if downloads() - kept:
            raise Failure(f"downloads were left behind: {sorted(downloads() - kept)}")

    began = time.monotonic()
    controller.call("POST", f"/{service}/start")
    status = controller.reach(service, "running", 120)
    row["First start"] = f"{time.monotonic() - began:.1f} s"
    row["Version"] = status["version"]

    addresses = listening_addresses(status["pid"])
    row["Listens on"] = ", ".join(addresses)
    if not addresses or not all(item.startswith("127.0.0.1:") for item in addresses):
        raise Failure(f"listens on {addresses}")
    if status["consoleUrl"] and "<html" not in str(web("GET", status["consoleUrl"])).lower():
        raise Failure("the web console does not open")

    QUESTIONS[service].store(status)
    expect_text(service, status, "after storing")
    row["Answered"] = "yes"
    if service in DATA_PAGES and is_open_to_websites(DATA_PAGES[service](status)):
        raise Failure("any website can read its data")

    began = time.monotonic()
    controller.call("POST", f"/{service}/stop")
    controller.reach(service, "stopped", 60)
    row["Stop"] = f"{time.monotonic() - began:.1f} s"
    controller.call("POST", f"/{service}/start")
    expect_text(service, controller.reach(service, "running", 120), "after a restart")
    row["Data after a restart"] = "kept"
    # The user can open this log, so a good start must not look like a failure.
    for line in Path(status["logPath"]).read_text(errors="replace").splitlines():
        if "FATAL" in line:
            raise Failure(f"its log says: {line}")
    return row


def check_project(controller: Controller, folder: Path, may_install: bool) -> dict[str, str]:
    # Django's own choice for MySQL is compiled when it is installed.
    drivers = ["mysqlclient"] if may_install else ["pymysql", "cryptography"]
    files = {**PROJECT, "requirements.txt": "\n".join(["django", "redis", *drivers])}
    for name, content in files.items():
        (folder / name).parent.mkdir(parents=True, exist_ok=True)
        (folder / name).write_text(content.lstrip() + "\n", encoding="utf-8")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    settings = {
        "name": "Shop", "path": str(folder), "settingsModule": "shop.settings", "domain": "shop.test",
        "port": port, "httpsEnabled": False, "database": {"type": "mysql"}, "cache": {"type": "redis"},
    }  # fmt: skip
    project = f"/projects/{controller.api('POST', '/projects', {'project': settings})['id']}"

    def start() -> str:
        for service in ("mysql", "redis"):
            controller.call("POST", f"/{service}/stop")
            controller.reach(service, "stopped", 60)
        began = time.monotonic()
        controller.api("POST", f"{project}/start")
        return f"{time.monotonic() - began:.1f} s"

    def ask(when: str, query: str = "") -> None:
        answer = web("GET", f"http://127.0.0.1:{port}/{query}")
        if answer != {"mysql": TEXT, "redis": TEXT}:
            raise Failure(f"wrong answer {when}: {answer}")

    try:
        row = {"First start": start()}
        migrated = controller.api("POST", f"{project}/migrate")
        if not migrated["success"]:
            raise Failure(f"migrate: {migrated['error'][-1000:]}")
        ask("after storing", "?" + urllib.parse.urlencode({"store": TEXT}))
        row["Answered"] = "yes"
        controller.api("POST", f"{project}/stop")
        start()
        ask("after a restart")
        row["Data after a restart"] = "kept"
    finally:
        controller.api("POST", f"{project}/stop")
    return row


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument("--install", action="store_true", help="install missing services with Homebrew")
    parser.add_argument("--controller", metavar="program", help="a packed controller, see scripts/build-controller.sh")
    parser.add_argument("services", nargs="*", metavar="service", help="default: all")
    options = parser.parse_args()
    if platform.system() != "Darwin":
        parser.error("this check only runs on macOS")
    if is_open(CONTROLLER_PORT) or Path("/var/run/djamp-pro/helper.sock").exists():
        parser.error("DJAMP PRO or its helper is running on this computer")

    # An app opened from Finder may only open this many files.
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, resource.getrlimit(resource.RLIMIT_NOFILE)[1]))
    rows: dict[str, dict[str, str]] = {}
    failures: dict[str, str] = {}
    project: dict[str, str] = {}
    with tempfile.TemporaryDirectory(prefix="djamp-services-") as temporary:
        command = [os.path.abspath(options.controller)] if options.controller else FROM_SOURCE
        home = Path(temporary) / "Application Support" / "DJAMP PRO"
        controller = Controller(command, home, offline=not options.install)
        controller.start()
        try:
            for service in options.services or list(QUESTIONS):
                print(f"== {service}", flush=True)
                try:
                    rows[service] = check(controller, service, options.install)
                    print(f"   {rows[service]}", flush=True)
                except PROBLEMS as problem:
                    failures[service] = f"{type(problem).__name__}: {problem}"

            if {"mysql", "redis"} <= rows.keys():
                print("== a project with MySQL and Redis", flush=True)
                try:
                    # DJAMP PRO only takes projects from the user's home folder.
                    caches = Path.home() / "Library" / "Caches"
                    with tempfile.TemporaryDirectory(prefix="djamp-project-", dir=caches) as folder:
                        project = check_project(controller, Path(folder), options.install)
                    print(f"   {project}", flush=True)
                except PROBLEMS as problem:
                    failures["project"] = f"{type(problem).__name__}: {problem}"

            print("== the controller crashes, and the next one takes over", flush=True)
            before = {service: controller.call("GET", f"/{service}")["pid"] for service in rows}
            controller.end(signal.SIGKILL)
            controller.start()
            for service, row in rows.items():
                try:
                    status = controller.reach(service, "running", 30)
                    if status["pid"] != before[service]:
                        raise Failure(f"process {before[service]} became {status['pid']}")
                    expect_text(service, status, "after a crash of the controller")
                    row["After a crash"] = "taken over"
                except PROBLEMS as problem:
                    failures[service] = f"{type(problem).__name__}: {problem}"

            print("== the app quits", flush=True)
            ports = {service: controller.call("GET", f"/{service}")["port"] for service in rows}
            began = time.monotonic()
            controller.end(signal.SIGTERM)
            for service, port in ports.items():
                while is_open(port) and time.monotonic() - began < 60:
                    time.sleep(0.1)
                if is_open(port):
                    failures[service] = "still running after the app quit"
                rows[service]["Ended after quitting"] = f"{time.monotonic() - began:.1f} s"
        finally:
            controller.end(signal.SIGTERM)
            for name in failures:
                pattern = "django/*.log" if name == "project" else f"database/{name}*.log"
                for log in sorted((controller.home / "logs").glob(pattern)):
                    print(f"\n===== end of {log.name}\n{log.read_text(errors='replace')[-6000:]}")
            if failures:
                print(f"\n===== end of controller.log\n{(controller.home / 'controller.log').read_text()[-4000:]}")

    columns = ["Version", "Installed in", "Added to the disk", "First start", "Listens on", "Answered", "Stop",
               "Data after a restart", "After a crash", "Ended after quitting"]
    lines = ["| | " + " | ".join(columns) + " |", "|---" * (len(columns) + 1) + "|"]
    lines += [f"| {name} | " + " | ".join(row.get(column, "") for column in columns) + " |" for name, row in [*rows.items(), ("project", project)] if row]
    lines += ["", *(f"- **{name} failed:** {reason}" for name, reason in failures.items())]
    report = "\n".join(lines)
    print(f"\n{report}")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            summary.write(report + "\n")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
