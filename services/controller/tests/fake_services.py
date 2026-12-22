"""Stand-ins for Homebrew and the database programs it installs.

Small scripts with the real names, in a folder laid out like Homebrew's. The tests
need neither the network nor a database this way, and still run what the app runs:
processes, ports, signals and files.

A script changes its behaviour when a file of a certain name lies next to it, so a
test can hold a server at a certain point instead of guessing how long to wait:

- `broken`      every call fails with the text in the file
- `crash`       the server prints the text in the file and ends
- `hold-start`  the server does not listen yet
- `hold-stop`   the server got its signal, but is not done yet
"""

from __future__ import annotations

import json
import os
import socket
import sys
from pathlib import Path
from typing import Any, Dict, List

# The first file written for each script. macOS checks every new program for almost
# half a second before it runs, so further copies are links to one it already knows.
_WRITTEN: Dict[str, Path] = {}

_COMMON = """#!{python} -IS
import os, signal, socket, sys, time

args = sys.argv[1:]
here = os.path.dirname(os.path.abspath(__file__))

def note(name):
    try:
        with open(os.path.join(here, name)) as file:
            return file.read()
    except FileNotFoundError:
        return None

if note("broken") is not None:
    sys.exit(note("broken"))
if args == ["--version"] and {version_output!r}:
    print({version_output!r})
    sys.exit()

def option(name):
    if name in args:
        return args[args.index(name) + 1]
    return next(arg.split("=", 1)[1] for arg in args if arg.startswith(name + "="))

def listen(host, port):
    server = socket.socket()
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind((host, int(port)))
    server.listen()
    return server

# Answers web requests for one address.
def web(path):
    def answer(client):
        found = client.recv(1000).startswith(b"GET " + path.encode() + b" ")
        status = b"200 OK" if found else b"404 Not Found"
        client.sendall(b"HTTP/1.1 " + status + b"\\r\\nContent-Length: 0\\r\\n\\r\\n")
    return answer

def serve(host, port, answer, started=lambda: None):
    if note("crash") is not None:
        sys.exit(note("crash"))
    received = []
    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, lambda number, frame: received.append(number))
    while note("hold-start") is not None and not received:
        time.sleep(0.01)
    server = listen(host, port)
    started()
    server.settimeout(0.01)
    while not received:
        try:
            client, _ = server.accept()
        except OSError:
            continue
        with client:
            client.settimeout(1)
            try:
                answer(client)
            except OSError:
                pass
    server.close()
    while note("hold-stop") is not None:
        time.sleep(0.01)
    print("stopped by", signal.Signals(received[0]).name, flush=True)
"""

_SCRIPTS: Dict[str, str] = {
    "postgres": """
folder = option("-D")
with open(os.path.join(folder, "PG_VERSION")) as file:
    if file.read().strip() != {series!r}:
        sys.exit("FATAL:  database files are incompatible with server")
os.chdir(folder)
def note_state(state):
    with open("postmaster.pid", "w") as file:
        file.write("\\n".join([str(os.getpid()), folder, "0", option("-p"), "/tmp", option("-h"), "", state, ""]))
note_state("starting")
serve(option("-h"), option("-p"), lambda client: None, started=lambda: note_state("ready   "))
os.remove("postmaster.pid")
""",
    # Keeps what it was asked, and the language it would use for the text in a database.
    "initdb": """
import json
with open(os.path.join(here, "initdb-calls"), "a") as file:
    file.write(json.dumps({{"args": args, "language": os.environ.get("LC_ALL")}}) + "\\n")
folder = option("-D")
with open(os.path.join(folder, "PG_VERSION"), "w") as file:
    file.write({series!r} + "\\n")
if note("initdb-fails") is not None:
    sys.exit(note("initdb-fails"))
""",
    "pg_isready": """
try:
    socket.create_connection((option("-h"), int(option("-p"))), timeout=1).close()
except OSError:
    sys.exit(2)
""",
    "pg_config": """
print(os.path.join(os.path.dirname(here), "share"))
""",
    # Answers "no such role" and "no such database", and keeps what it was asked.
    "psql": """
import json
with open(os.path.join(here, "psql-calls"), "a") as file:
    file.write(json.dumps({{"args": args, "stdin": sys.stdin.read()}}) + "\\n")
""",
    "mysqld": """
folder = option("--datadir")
if "--initialize-insecure" in args:
    with open(os.path.join(folder, "mysql.ibd"), "w"):
        pass
    with open(os.path.join(folder, "mysql_upgrade_history"), "w") as file:
        file.write('{{"upgrade_history": [{{"version": "{version}"}}]}}')
    sys.exit()
os.chdir(folder)
serve(option("--bind-address"), option("--port"), lambda client: client.sendall(b"J\\0\\0\\0\\x0a8"))
""",
    # Knows databases, accounts and up to two passwords of each, like the real one's server.
    "mysql": """
import json, re
sql = sys.stdin.read()
with open(os.path.join(here, "mysql-calls"), "a") as file:
    file.write(json.dumps({{"args": args, "stdin": sql, "password": os.environ["MYSQL_PWD"]}}) + "\\n")
try:
    socket.create_connection((option("--host"), int(option("--port"))), timeout=1).close()
except OSError:
    sys.exit("ERROR 2003 (HY000): Can't connect to MySQL server")
known = json.loads(note("mysql-accounts") or '{{"databases": [], "passwords": {{"root": [""]}}, "grants": []}}')
user = option("--user")
if os.environ["MYSQL_PWD"] not in known["passwords"].get(user, []):
    sys.exit("ERROR 1045 (28000): Access denied for user '" + user + "'@'localhost'")
for arg in args:
    name = arg.partition("--database=")[2]
    if name and (name not in known["databases"] or user != "root" and [user, name] not in known["grants"]):
        sys.exit("ERROR 1049 (42000): Unknown database '" + name + "'")
for line in sql.splitlines():
    if database := re.fullmatch("CREATE DATABASE IF NOT EXISTS `(.+)`;", line):
        known["databases"].append(database[1])
    elif grant := re.fullmatch("GRANT ALL PRIVILEGES ON `(.+)`.[*] TO '(.+)'@'localhost';", line):
        known["grants"].append([grant[2], grant[1]])
    elif account := re.fullmatch("(CREATE|ALTER) USER (IF NOT EXISTS )?'(.+)'@'localhost' IDENTIFIED BY '(.*)'( RETAIN CURRENT PASSWORD)?;", line):
        action, _, name, text, retain = account.groups()
        password = re.sub(r"''|\\\\\\\\", lambda pair: pair[0][0], text)
        current = known["passwords"].setdefault(name, [password])
        if retain and not current[0]:
            sys.exit("ERROR 3878 (HY000): Empty password can not be retained as second password for user")
        if action == "ALTER":
            known["passwords"][name] = [password, *(current[:1] if retain else current[1:])]
    elif line != "SELECT 1;":
        sys.exit("ERROR 1064 (42000): You have an error in your SQL syntax near " + line)
with open(os.path.join(here, "mysql-accounts"), "w") as file:
    json.dump(known, file)
""",
    "redis-server": """
settings = {{}}
with open(args[0]) as file:
    for line in file:
        name, _, value = line.strip().partition(" ")
        settings[name] = value
os.chdir(settings["dir"].strip('"'))
serve(settings["bind"], settings["port"], lambda c: c.recv(6) == b"PING\\r\\n" and c.sendall(b"+PONG\\r\\n"))
""",
    "qdrant": """
import json
with open(option("--config-path")) as file:
    service = json.load(file)["service"]
second = listen(service["host"], service["grpc_port"])
serve(service["host"], service["http_port"], web("/readyz"))
""",
    "chroma": """
if args[0] != "run" or not os.path.isdir(option("--path")):
    sys.exit("error: unrecognized arguments")
serve(option("--host"), option("--port"), web("/api/v2/heartbeat"))
""",
    # Works in the folder of its programs, like the real one.
    "opensearch": """
import json
os.chdir(here)
config = os.environ["OPENSEARCH_PATH_CONF"]
for name in ("jvm.options", "log4j2.properties"):
    open(os.path.join(config, name)).close()
with open(os.path.join(config, "opensearch.yml")) as file:
    settings = json.load(file)
second = listen(settings["network.host"], settings["transport.port"])
healthy = web("/_cluster/health?wait_for_status=yellow&timeout=500ms")
serve(settings["network.host"], settings["http.port"], healthy)
""",
}

_BREW = """#!{python} -IS
import json, os, signal, sys, time

prefix = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def tap(user, name):
    return os.path.join(prefix, "Library", "Taps", user, "homebrew-" + name)

if sys.argv[1] == "--repository":
    print(tap(*sys.argv[2].split("/")))
    sys.exit()
if sys.argv[1] == "--cache":
    print(os.path.join(prefix, "cache"))
    sys.exit()
settings = {{key: value for key, value in os.environ.items() if key.startswith("HOMEBREW")}}
with open(os.path.join(prefix, "brew-calls"), "a") as file:
    file.write(json.dumps({{"args": sys.argv[1:], "settings": settings}}) + "\\n")
names = [arg for arg in sys.argv[2:] if not arg.startswith("-")]
if not os.path.exists(os.path.join(os.environ["HOMEBREW_CACHE"], "api", "packages")):
    sys.exit("Error: The list of packages would be downloaded again.")
os.mkdir(os.path.join(os.environ["HOMEBREW_CACHE"], "downloads"))
with open(os.path.join(os.environ["HOMEBREW_CACHE"], "downloads", "file.incomplete"), "wb") as file:
    file.truncate(7_000_000)
print("==> Fetching", ", ".join(names), flush=True)
try:
    while os.path.exists(os.path.join(prefix, "bin", "hold-install")):
        time.sleep(0.01)
except KeyboardInterrupt:
    sys.exit(130)
for name in names:
    *own, name = name.split("/")
    ready = os.path.join(prefix, "available", name)
    recipe = os.path.join(tap(*own), "Formula", name + ".rb") if own else ready
    if not os.path.isdir(ready) or not os.path.exists(recipe):
        print("==> Some advice")
        sys.exit("Error: No available formula with the name \\"" + name + "\\".")
    os.rename(ready, os.path.join(prefix, "opt", name))
    print("==> Pouring", name)
"""

_PROGRAMS = {
    "postgres": ("postgres", "initdb", "pg_isready", "pg_config", "psql"),
    "mysql": ("mysqld", "mysql"),
    "redis": ("redis-server",),
    "qdrant": ("qdrant",),
    "chroma": ("chroma",),
    "opensearch": ("opensearch",),
}

# From the file that OpenSearch is published with, as Homebrew changes it.
_JAVA_OPTIONS = """\
## Memory
-Xms1g
-Xmx1g

11-:-XX:+UseG1GC
-Djava.io.tmpdir=${OPENSEARCH_TMPDIR}
-XX:+HeapDumpOnOutOfMemoryError
-XX:HeapDumpPath=data
-XX:ErrorFile=logs/hs_err_pid%p.log
9-:-Xlog:gc*,gc+age=trace,safepoint:file=/opt/homebrew/var/log/opensearch/gc.log:utctime,pid,tags
21-:-javaagent:agent/opensearch-agent.jar
"""

_VERSION_OUTPUT = {
    "postgres": "postgres (PostgreSQL) {version} (Homebrew)",
    "mysql": "/opt/homebrew/bin/mysqld  Ver {version} for macos26.7 on arm64 (Homebrew)",
    "redis": "Redis server v={version} sha=00000000:0 malloc=libc bits=64 build=1",
    "qdrant": "qdrant {version}",
    "chroma": "chroma {version}",
    # The real one needs seconds for the answer, so nobody should ask.
    "opensearch": "",
}


class FakeHomebrew:
    def __init__(self, prefix: Path) -> None:
        self.prefix = prefix
        (prefix / "opt").mkdir(parents=True)
        (prefix / "available").mkdir()
        (prefix / "cache" / "api").mkdir(parents=True)
        with open(prefix / "cache" / "api" / "packages", "wb") as packages:
            packages.truncate(30_000_000)
        self._write(prefix / "bin" / "brew", _BREW.format(python=sys.executable))

    def add(self, keg: str, service: str, version: str, where: str = "opt") -> Path:
        """Install a service, or with `where="available"` let `brew install` do it.
        Returns the folder with its programs."""
        folder = self.prefix / "Cellar" / keg / version / "bin"
        (self.prefix / where / keg).symlink_to(folder.parent)
        series = version.split(".")[0]
        for program in _PROGRAMS[service]:
            text = _COMMON.format(
                python=sys.executable,
                version_output=_VERSION_OUTPUT[service].format(version=version),
            ) + _SCRIPTS[program].format(version=version, series=series)
            self._write(folder / program, text)
        if service == "opensearch":
            options = folder.parent / ".bottle" / "etc" / "opensearch" / "jvm.options"
            options.parent.mkdir(parents=True)
            options.write_text(_JAVA_OPTIONS, encoding="utf-8")
        # `brew install` moves the link in "available", and then only this path is left.
        return folder if where == "available" else self.prefix / where / keg / "bin"

    def add_pgvector(self, programs: Path, version: str = "1.0.0") -> None:
        control = programs.parent / "share" / "extension" / "vector.control"
        control.parent.mkdir(parents=True)
        control.write_text(f"comment = 'vectors'\ndefault_version = '{version}'\n")

    def release(self) -> None:
        """Let every server and install that is being held continue."""
        for held in self.prefix.glob("**/hold-*"):
            held.unlink()

    @property
    def calls(self) -> List[Dict[str, Any]]:
        return read_calls(self.prefix / "brew-calls")

    @staticmethod
    def _write(path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.link(_WRITTEN[text], path)
        except (KeyError, FileNotFoundError):
            path.write_text(text, encoding="utf-8")
            path.chmod(0o755)
            _WRITTEN[text] = path


def read_calls(path: Path) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def is_listening(port: int) -> bool:
    with socket.socket() as probe:
        probe.settimeout(1)
        return probe.connect_ex(("127.0.0.1", port)) == 0
