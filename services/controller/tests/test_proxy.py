"""The Caddy configuration, and downloading Caddy when it is not installed."""

import hashlib
import http.server
import io
import platform
import shutil
import ssl
import sys
import tarfile
import threading
from pathlib import Path
from typing import Dict, Iterator, NamedTuple

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import djamp_controller.proxy as proxy  # noqa: E402
from djamp_controller.certificates import _generate_certificate, _root_ca_paths  # noqa: E402
from djamp_controller.models import DatabaseConfig, Project  # noqa: E402
from djamp_controller.paths import ensure_dirs, paths  # noqa: E402

PROGRAM = b"#!/bin/sh\necho v2.99.1\n"


@pytest.mark.parametrize("https", [True, False])
def test_a_projects_domain_leads_to_the_project_only(https) -> None:
    ensure_dirs()
    project = Project(
        id="blog",
        name="blog",
        path="/tmp",
        domain="blog.test",
        port=8001,
        httpsEnabled=https,
        createdAt="2026-12-22T00:00:00Z",
        database=DatabaseConfig(type="postgres"),
    )
    forwarded = [line.strip() for line in proxy._render_caddyfile([project]).splitlines() if "127.0.0.1" in line]
    assert forwarded == ["reverse_proxy 127.0.0.1:8001"]


def test_only_caddys_own_commands_may_change_its_settings() -> None:
    ensure_dirs()
    options = proxy._render_caddyfile([]).split("\n}\n")[0]
    assert "\n  admin {\n    enforce_origin\n  }\n" in options


# Downloading Caddy


def packed(name: str, content: bytes) -> bytes:
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w:gz") as tar:
        entry = tarfile.TarInfo(name)
        entry.size = len(content)
        entry.mode = 0o755
        tar.addfile(entry, io.BytesIO(content))
    return archive.getvalue()


class Authority(NamedTuple):
    root: Path
    certificate: str
    key: str


def make_authority(home: Path) -> Authority:
    """An authority nobody knows, and its certificate for `localhost`."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("DJAMP_HOME", str(home))
        ensure_dirs()
        made = _generate_certificate("localhost")
        return Authority(_root_ca_paths()[0], made.certificatePath, made.keyPath)


@pytest.fixture(scope="module")
def authority(tmp_path_factory) -> Authority:
    return make_authority(tmp_path_factory.mktemp("authority"))


@pytest.fixture
def files() -> Dict[str, bytes]:
    """What the server offers. Tests change it."""
    archive = packed("caddy", PROGRAM)
    name = "caddy_2.99.1_mac_arm64.tar.gz"
    return {
        "latest": b"/releases/tag/v2.99.1",
        "/releases/tag/v2.99.1": b"<html>",
        f"/releases/download/v2.99.1/{name}": archive,
        "/releases/download/v2.99.1/caddy_2.99.1_checksums.txt": (
            f"{hashlib.sha512(archive).hexdigest()}  {name}\n".encode()
        ),
    }


@pytest.fixture
def server(files, authority, monkeypatch) -> Iterator[None]:
    """The release pages of Caddy, on a server that `authority` vouches for."""

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/releases/latest":
                self.send_response(302)
                self.send_header("Location", files["latest"].decode())
                self.end_headers()
                return
            content = files.get(self.path)
            self.send_response(404 if content is None else 200)
            self.end_headers()
            self.wfile.write(content or b"")

        def log_message(self, *args) -> None:
            pass

    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(authority.certificate, authority.key)
    running = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    running.socket = context.wrap_socket(running.socket, server_side=True)
    thread = threading.Thread(target=running.serve_forever, daemon=True)
    thread.start()

    monkeypatch.setattr(proxy, "CADDY_RELEASES", f"https://localhost:{running.server_port}/releases")
    monkeypatch.setattr(proxy, "_caddy_binary", lambda: None)
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    monkeypatch.setattr(platform, "machine", lambda: "arm64")
    monkeypatch.setenv("no_proxy", "localhost")
    ensure_dirs()
    yield
    running.shutdown()
    running.server_close()
    thread.join()


@pytest.fixture
def no_folder_with_certificates(monkeypatch, tmp_path) -> None:
    """Like the Python inside the app on somebody else's Mac."""
    monkeypatch.setenv("SSL_CERT_FILE", str(tmp_path / "missing.pem"))
    monkeypatch.setenv("SSL_CERT_DIR", str(tmp_path / "missing"))


def test_caddy_is_downloaded_with_the_certificates_of_macos(
    server, authority, no_folder_with_certificates, monkeypatch
) -> None:
    monkeypatch.setattr(proxy, "MACOS_CERTIFICATES", authority.root)

    result = proxy._ensure_caddy_installed()

    installed = paths()["bin"] / "caddy"
    assert result.success, result.error
    assert result.output == str(installed)
    assert installed.read_bytes() == PROGRAM
    assert installed.stat().st_mode & 0o777 == 0o755


def test_a_server_nobody_vouches_for_is_not_trusted(
    server, no_folder_with_certificates, monkeypatch, tmp_path
) -> None:
    monkeypatch.setattr(proxy, "MACOS_CERTIFICATES", tmp_path / "not-on-this-computer.pem")

    result = proxy._ensure_caddy_installed()

    assert not result.success
    assert "CERTIFICATE_VERIFY_FAILED" in result.error
    assert "brew install caddy" in result.error
    assert not (paths()["bin"] / "caddy").exists()


def test_certificates_chosen_by_the_user_are_the_only_ones(authority, monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(proxy, "MACOS_CERTIFICATES", authority.root)
    chosen = make_authority(tmp_path / "chosen").root
    monkeypatch.setenv("SSL_CERT_FILE", str(chosen))

    trusted = proxy._https_context().get_ca_certs(binary_form=True)

    assert trusted == [ssl.PEM_cert_to_DER_cert(chosen.read_text())]


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"/releases/download/v2.99.1/caddy_2.99.1_mac_arm64.tar.gz": b"something else"}, "checksum mismatch"),
        ({"/releases/download/v2.99.1/caddy_2.99.1_checksums.txt": b"\n"}, "missing entry"),
        ({"/releases/download/v2.99.1/caddy_2.99.1_mac_arm64.tar.gz": None}, "404"),
    ],
)
def test_a_wrong_download_is_not_installed(server, files, authority, monkeypatch, change, reason) -> None:
    monkeypatch.setenv("SSL_CERT_FILE", str(authority.root))
    files.update(change)

    result = proxy._ensure_caddy_installed()

    assert not result.success
    assert reason in result.error
    assert not (paths()["bin"] / "caddy").exists()


def test_a_page_without_a_version_is_reported(server, files, authority, monkeypatch) -> None:
    monkeypatch.setenv("SSL_CERT_FILE", str(authority.root))
    # GitHub sends "latest" to the list of releases when there is none.
    files.update({"latest": b"/releases", "/releases": b"<html>"})

    result = proxy._ensure_caddy_installed()

    assert not result.success
    assert "no release found" in result.error


@pytest.mark.skipif(shutil.which("sw_vers") is None, reason="needs macOS")
def test_macos_has_the_certificates_we_count_on(no_folder_with_certificates) -> None:
    assert len(proxy._https_context().get_ca_certs()) > 50
