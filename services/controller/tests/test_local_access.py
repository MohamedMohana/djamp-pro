"""Who may use the controller, and who may open the database admin page."""

import asyncio
import html
import json
import re
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlencode, urlsplit

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import djamp_controller.database as database  # noqa: E402
import djamp_controller.main as main  # noqa: E402
from djamp_controller.local_access import LocalRequestsOnly  # noqa: E402
from djamp_controller.models import CommandResult, DatabaseConfig, Project  # noqa: E402
from djamp_controller.registry import load_registry_sync, save_registry_sync  # noqa: E402

OURSELVES = "127.0.0.1:8765"
FIRST = "3f0c2f5e-3f0c-4f5e-8f0c-3f0c2f5e3f0c"
SECOND = "7a1d9b42-7a1d-4b42-9a1d-7a1d9b427a1d"


def send(
    method: str, address: str, headers: Optional[Dict[str, str]] = None, body: bytes = b""
) -> Tuple[int, Dict[str, str], str]:
    """One request through the whole application, without a server. `headers` can replace
    the usual Host; an empty value leaves it out."""
    path, _, query = address.partition("?")
    sent = [(name.lower(), value) for name, value in {"host": OURSELVES, **(headers or {})}.items() if value]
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
        "headers": [(name.encode(), value.encode()) for name, value in sent],
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 8765),
    }
    messages = []

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    async def collect(message):
        messages.append(message)

    asyncio.run(main.app(scope, receive, collect))
    answered = {name.decode(): value.decode() for name, value in messages[0]["headers"]}
    return messages[0]["status"], answered, b"".join(m.get("body", b"") for m in messages[1:]).decode()


# Requests from websites


@pytest.mark.parametrize(
    "headers",
    [
        {},  # the desktop app, curl, a script
        {"host": "localhost:8765"},
        {"host": "[::1]:8765"},
        {"host": "127.0.0.1"},
        {"sec-fetch-site": "none"},  # an address typed into the browser
        {"sec-fetch-site": "same-origin"},  # a page of the controller itself
        {"origin": f"http://{OURSELVES}", "sec-fetch-site": "same-origin"},
        {"origin": "http://localhost:1420", "sec-fetch-site": "cross-site"},  # `npm run dev`
    ],
)
def test_programs_on_this_computer_are_answered(headers) -> None:
    assert send("GET", "/health", headers)[0] == 200


@pytest.mark.parametrize(
    "headers",
    [
        {"origin": "https://example.com", "sec-fetch-site": "cross-site"},
        {"origin": "null"},  # a page that hides where it is from
        {"origin": f"https://{OURSELVES}"},
        {"origin": f"http://{OURSELVES}.example.com"},
        {"origin": "http://127.0.0.1:8001", "sec-fetch-site": "same-site"},  # another local server
        {"sec-fetch-site": "cross-site"},  # a link or a picture
        {"sec-fetch-site": "same-site"},
        # A website whose name leads to this computer.
        {"host": "example.com:8765"},
        {"host": "example.com:8765", "origin": "http://example.com:8765", "sec-fetch-site": "same-origin"},
        {"host": "127.0.0.1.example.com:8765"},
        {"host": "localhost.example.com"},
        {"host": "blog.test"},
        {"host": ""},
    ],
)
def test_websites_are_refused(headers) -> None:
    status, _, body = send("GET", "/health", headers)
    assert status == 403
    assert "DJAMP PRO" in json.loads(body)["detail"]


def test_every_route_refuses_websites(monkeypatch) -> None:
    async def reached(scope, receive, send):
        raise AssertionError(f"{scope['path']} got a request from a website")

    routes = [(method, path) for path, methods in main.app.openapi()["paths"].items() for method in methods]
    assert {("post", "/api/projects"), ("post", "/api/services/{service_id}/install")} <= set(routes)
    monkeypatch.setattr(main.app, "router", reached)
    monkeypatch.setattr(main.app, "middleware_stack", None)  # made again, around `reached`
    for method, path in routes:
        address = re.sub(r"\{\w+\}", FIRST, path)
        assert send(method.upper(), address, {"origin": "https://example.com"})[0] == 403


def test_a_websocket_is_checked_like_a_request() -> None:
    async def reached(scope, receive, send):
        raise AssertionError("the request got through")

    sent = []

    async def collect(message):
        sent.append(message)

    scope = {"type": "websocket", "headers": [(b"host", b"127.0.0.1:8765"), (b"origin", b"https://example.com")]}
    asyncio.run(LocalRequestsOnly(reached)(scope, None, collect))
    assert sent[0]["status"] == 403


def test_a_refused_request_changes_nothing(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("DJAMP_SKIP_HOSTS", "1")
    (tmp_path / "blog").mkdir()
    body = json.dumps({"project": {"name": "Blog", "path": str(tmp_path / "blog"), "domain": "blog.test"}}).encode()
    headers = {"content-type": "application/json"}

    # To the browser, a page at this name is the same website as the controller.
    website = {"host": "example.com:8765", "origin": "http://example.com:8765", "sec-fetch-site": "same-origin"}
    assert send("POST", "/api/projects", {**headers, **website}, body)[0] == 403
    assert load_registry_sync().projects == []

    assert send("POST", "/api/projects", headers, body)[0] == 200
    assert [project.domain for project in load_registry_sync().projects] == ["blog.test"]


# The database admin page


def add_projects() -> None:
    registry = load_registry_sync()
    registry.projects = [
        Project(
            id=project_id,
            name=name,
            path="/tmp",
            domain=f"{name}.test",
            createdAt="2026-12-22T00:00:00Z",
            database=DatabaseConfig(type="postgres", port=54329, name=name, username=name),
        )
        for project_id, name in ((FIRST, "blog"), (SECOND, "shop"))
    ]
    save_registry_sync(registry)


@pytest.fixture
def queries(monkeypatch) -> List[str]:
    """Two running projects with a database that only takes notes."""
    ran: List[str] = []

    async def started(name):
        return CommandResult(success=True)

    def run(project, query):
        ran.append(query)
        if query == database.LIST_TABLES_SQL:
            return CommandResult(success=True, output=' table_name\n------------\n public."Order"\n(1 row)\n')
        return CommandResult(success=True, output=" answer | b\n--------+---\n 42     | c\n(1 row)\n")

    monkeypatch.setattr(main, "_is_port_open", lambda port: True)
    monkeypatch.setattr(main, "_start_service", started)
    monkeypatch.setattr(main, "_run_postgres_query_text", run)
    monkeypatch.setattr(main, "_DATABASE_ADMIN_KEYS", {})
    add_projects()
    return ran


def admin_address(project_id: str) -> str:
    """What the desktop app opens in the browser, without the host."""
    status, _, body = send("GET", f"/api/databases/{project_id}/admin-url")
    assert status == 200
    url = urlsplit(json.loads(body)["url"])
    assert (url.scheme, url.netloc) == ("http", OURSELVES)
    return f"{url.path}?{url.query}"


def type_in(address: str, query: str, headers: Optional[Dict[str, str]] = None) -> Tuple[int, Dict[str, str], str]:
    own = {"origin": f"http://{OURSELVES}", "sec-fetch-site": "same-origin"}
    form = {"content-type": "application/x-www-form-urlencoded"}
    return send("POST", address, {**form, **(own if headers is None else headers)}, urlencode({"query": query}).encode())


def test_the_admin_page_opens_and_runs_what_is_typed_in(queries) -> None:
    address = admin_address(FIRST)

    status, headers, page = send("GET", address, {"sec-fetch-site": "none"})
    assert status == 200
    assert headers["content-type"].startswith("text/html")
    assert queries == [database.LIST_TABLES_SQL]
    assert "public.&quot;Order&quot;" in page

    status, _, page = type_in(address, "SELECT 'a&b';\r\n-- done")
    assert status == 200
    assert queries[-1] == "SELECT 'a&b';\r\n-- done"
    assert "<td>42</td>" in page


def test_opening_an_address_never_runs_sql(queries) -> None:
    sql = urlencode({"query": "DROP TABLE users"})
    assert send("GET", f"{admin_address(FIRST)}&{sql}")[0] == 200
    assert queries == [database.LIST_TABLES_SQL]


def test_the_page_offers_sql_only_through_its_form(queries) -> None:
    page = send("GET", admin_address(FIRST))[2]

    assert re.findall(r"<form[^>]*>", page) == ["<form id='run-sql' method='post'>", "<form method='post'>"]
    assert set(re.findall(r"href='([^']*)'", page)) <= {"", "#"}
    offered = [html.unescape(value) for value in re.findall(r"form='run-sql' name='query' value='([^']*)'", page)]
    assert 'SELECT * FROM public."Order" LIMIT 100;' in offered
    assert database.LIST_TABLES_SQL in offered


@pytest.mark.parametrize("key", ["", "?key=", "?key=wrong", "?key=%C3%A9", "?key=%FF"])
def test_the_admin_page_needs_its_key(queries, key) -> None:
    address = f"/api/databases/{FIRST}/admin{key}"

    # Also before the app has ever asked for a key.
    assert send("GET", address)[0] == 403
    admin_address(FIRST)
    status, _, body = send("GET", address)
    assert status == 403
    assert "from the project in DJAMP PRO" in json.loads(body)["detail"]
    assert type_in(address, "DROP TABLE users")[0] == 403
    assert queries == []


def test_a_key_opens_one_project_only(queries) -> None:
    first, second = admin_address(FIRST), admin_address(SECOND)
    assert first == admin_address(FIRST)

    _, first_key = first.split("?")
    assert send("GET", f"/api/databases/{SECOND}/admin?{first_key}")[0] == 403
    assert send("GET", second)[0] == 200


def test_the_browser_runs_no_scripts_on_the_admin_page(queries) -> None:
    # The page shows text from the database at the address of the controller, so a script
    # in it could use the whole controller.
    policy = send("GET", admin_address(FIRST))[1]["content-security-policy"]
    assert "default-src 'none'" in policy
    assert "script-src" not in policy
    assert "frame-ancestors 'none'" in policy


# What reaches psql


@pytest.fixture
def psql(monkeypatch) -> List[str]:
    scripts: List[str] = []

    def run(command, cwd, env=None, input_text=None):
        assert command[-2:] == ["-f", "-"]
        scripts.append(input_text)
        return CommandResult(success=True)

    monkeypatch.setattr(database, "_service_tool", lambda service, name: name)
    monkeypatch.setattr(database, "_run_blocking", run)
    return scripts


def run_query(query: str) -> CommandResult:
    project = Project(name="blog", path="/tmp", domain="blog.test", id=FIRST, createdAt="2026-12-22T00:00:00Z")
    return database._run_postgres_query_text(project, query)


@pytest.mark.parametrize(
    "query",
    [
        "SELECT 1",
        "SELECT 1; \\! touch marker",
        "SELECT 1 \\g |touch marker",
        "SELECT $$text$$, '\\d', :name\n\\copy t to program 'touch marker'",
        "SELECT 1$",
        "SELECT 1 $djamp_",
    ],
)
def test_psql_gets_the_query_as_one_quoted_value(psql, query) -> None:
    assert run_query(f"  {query}\n").success
    quoted = re.fullmatch(r"SELECT (\$djamp_[0-9a-f]{16}\$)(.*)\1 \\gexec\n", psql[0], re.DOTALL)
    assert quoted is not None
    assert quoted.group(2) == query
    assert quoted.group(1) not in query


def test_the_quotes_cannot_be_guessed(psql) -> None:
    run_query("SELECT 1")
    run_query("SELECT 1")
    assert psql[0] != psql[1]


def test_psql_commands_are_answered_with_a_hint(psql) -> None:
    result = run_query(" \\dt")
    assert not result.success
    assert "database shell" in result.error
    assert psql == []
