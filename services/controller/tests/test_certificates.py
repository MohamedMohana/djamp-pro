"""The certificates DJAMP PRO issues for the sites of projects."""

import ssl
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from djamp_controller.certificates import _generate_certificate, _root_ca_paths  # noqa: E402
from djamp_controller.models import CertificateInfo  # noqa: E402
from djamp_controller.paths import ensure_dirs  # noqa: E402


def handshake(server: ssl.SSLContext, client: ssl.SSLContext, hostname: str) -> None:
    """A TLS handshake between the two, in memory. Raises what either side raises."""
    to_server, to_client = ssl.MemoryBIO(), ssl.MemoryBIO()
    ends = [
        client.wrap_bio(to_client, to_server, server_hostname=hostname),
        server.wrap_bio(to_server, to_client, server_side=True),
    ]
    for _ in range(20):
        waiting = 0
        for end in ends:
            try:
                end.do_handshake()
            except ssl.SSLWantReadError:
                waiting += 1
        if not waiting:
            return
    raise AssertionError("the handshake did not finish")


def site(made: CertificateInfo) -> ssl.SSLContext:
    """What Caddy does with a certificate: serve it."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(made.certificatePath, made.keyPath)
    return context


def strict_client(root: Path) -> ssl.SSLContext:
    """A client that trusts `root` alone, and checks certificates the way Python
    does by default from 3.13 on. Earlier versions only do it when asked, as here."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations(root)
    context.verify_flags |= ssl.VERIFY_X509_STRICT
    return context


@pytest.fixture
def blog() -> CertificateInfo:
    ensure_dirs()
    return _generate_certificate("blog.test", ["blog.test", "www.blog.test"])


@pytest.mark.parametrize("name", ["blog.test", "www.blog.test"])
def test_a_strict_client_accepts_the_certificate_of_a_site(blog, name) -> None:
    handshake(site(blog), strict_client(_root_ca_paths()[0]), name)


def test_the_certificate_is_for_the_names_of_its_site_only(blog) -> None:
    with pytest.raises(ssl.SSLCertVerificationError, match="shop.test"):
        handshake(site(blog), strict_client(_root_ca_paths()[0]), "shop.test")


def test_a_client_that_trusts_another_authority_refuses_the_site(blog, tmp_path, monkeypatch) -> None:
    served = site(blog)
    monkeypatch.setenv("DJAMP_HOME", str(tmp_path / "another Mac"))
    ensure_dirs()
    _generate_certificate("blog.test")

    with pytest.raises(ssl.SSLCertVerificationError):
        handshake(served, strict_client(_root_ca_paths()[0]), "blog.test")


def test_a_new_certificate_for_the_same_site_is_accepted_too(blog) -> None:
    """Every start of a project issues its certificate again, under the same authority."""
    again = _generate_certificate("blog.test", ["blog.test", "www.blog.test"])

    assert again.certificatePath == blog.certificatePath
    handshake(site(again), strict_client(_root_ca_paths()[0]), "blog.test")
