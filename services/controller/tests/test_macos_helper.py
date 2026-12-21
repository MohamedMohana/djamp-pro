"""Finding, installing and removing the privileged helper, in a packaged app and
a checkout.

Nothing here reaches the real system. A stand-in for `osascript` runs the
command the user would approve as the current user, against temporary
directories, with `launchctl` replaced by a recorder. There is no password
prompt, no launchd, and no real helper.
"""

import asyncio
import os
import re
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import djamp_controller.main as controller_main  # noqa: E402
from djamp_controller import domains, macos_helper, subprocess_security  # noqa: E402
from djamp_controller.models import CommandResult  # noqa: E402
from djamp_controller.paths import _bundled_helper_path  # noqa: E402

BUNDLED = b"helper shipped with the app"
BUILT = b"helper built from the checkout"


class FakeMac:
    """The parts of a Mac that an install touches, below a temporary directory."""

    def __init__(self, root: Path) -> None:
        self.binary = root / "Library" / "PrivilegedHelperTools" / "com.djamp.pro.helperd"
        self.plist = root / "Library" / "LaunchDaemons" / "com.djamp.pro.helperd.plist"
        self.staging = root / "tmp"
        self.approved: list[str] = []
        self.declines_prompt = False
        launchctl = root / "launchctl"
        self._launchctl_log = root / "launchctl.log"
        # What the approved command must never reach, and what it meets instead.
        self._stand_ins = {
            "/bin/launchctl": launchctl,
            "/sbin/pfctl": Path("/usr/bin/true"),
            "/var/run/djamp-pro": root / "run",
        }

        # A fresh macOS has LaunchDaemons but no PrivilegedHelperTools.
        self.plist.parent.mkdir(parents=True)
        self.staging.mkdir()
        launchctl.write_text(f'#!/bin/sh\necho "$*" >> {self._launchctl_log}\n', encoding="utf-8")
        launchctl.chmod(0o755)

    def staged(self, name: str) -> Path:
        [match] = self.staging.glob(f"*/{name}")
        return match

    def while_prompting(self) -> None:
        """What else happens on the machine while the password prompt is open."""

    def osascript(self, command, cwd, env=None, input_text=None) -> CommandResult:
        assert command[:2] == ["osascript", "-e"], f"unexpected subprocess: {command}"
        # Limits enforced by _sanitize_subprocess_command, which this replaces.
        assert len(command[2]) <= 8192 and "\n" not in command[2]
        prompt = re.fullmatch(r'do shell script "(.*)" with administrator privileges', command[2])
        assert prompt, f"not an elevated shell command: {command[2]}"
        shell_command = re.sub(r"\\(.)", r"\1", prompt.group(1))

        self.approved.append(shell_command)
        self.while_prompting()
        if self.declines_prompt:
            return CommandResult(success=False, error="execution error: User canceled. (-128)")
        for real, stand_in in self._stand_ins.items():
            shell_command = shell_command.replace(real, str(stand_in))
        run = subprocess.run(["/bin/sh", "-c", shell_command], capture_output=True, text=True, check=False)
        return CommandResult(success=run.returncode == 0, output=run.stdout, error=run.stderr)

    @property
    def launchctl_calls(self) -> list[str]:
        if not self._launchctl_log.exists():
            return []
        return self._launchctl_log.read_text(encoding="utf-8").splitlines()


@pytest.fixture
def mac(tmp_path, monkeypatch) -> FakeMac:
    fake = FakeMac(tmp_path)
    home = tmp_path / "djamp-home"
    home.mkdir()
    monkeypatch.setenv("DJAMP_HOME", str(home))
    monkeypatch.delenv("DJAMP_PRIV_HELPER", raising=False)
    monkeypatch.setattr(tempfile, "tempdir", str(fake.staging))
    monkeypatch.setattr(macos_helper.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(macos_helper, "MACOS_HELPER_BIN", fake.binary)
    monkeypatch.setattr(macos_helper, "MACOS_HELPER_PLIST", fake.plist)
    # Only root can give files to root:wheel; keep them with the current user.
    monkeypatch.setattr(macos_helper, "MACOS_HELPER_OWNER", (str(os.getuid()), str(os.getgid())))
    monkeypatch.setattr(macos_helper, "_run_blocking", fake.osascript)
    monkeypatch.setattr(macos_helper, "_helper_request", lambda payload: (CommandResult(success=True), {}))
    # Never let a test find the real helper service of the machine it runs on.
    for module in (macos_helper, domains, controller_main):
        monkeypatch.setattr(module, "MACOS_HELPER_SOCKET", tmp_path / "helper.sock")
    return fake


@pytest.fixture
def packaged_app(tmp_path, monkeypatch) -> Path:
    """Run as the frozen controller of an installed app; returns the app's helper."""
    resources = tmp_path / "Applications" / "DJAMP PRO.app" / "Contents" / "Resources"
    controller = resources / "controller" / "djamp-controller"
    helper = resources / "helper" / "djamp-priv-helper"
    for program, content in ((controller, b"controller"), (helper, BUNDLED)):
        program.parent.mkdir(parents=True)
        program.write_bytes(content)
        program.chmod(0o755)
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(controller))

    def never_build():
        raise AssertionError("a packaged app must not build the helper")

    monkeypatch.setattr(macos_helper, "_build_macos_helper_binary", never_build)
    return helper


@pytest.fixture
def checkout(tmp_path, monkeypatch) -> Path:
    """Run from a checkout whose cargo build succeeds; returns the built helper."""
    built = tmp_path / "checkout" / "services" / "priv-helper" / "target" / "release" / "djamp-priv-helper"
    built.parent.mkdir(parents=True)
    built.write_bytes(BUILT)
    built.chmod(0o755)
    monkeypatch.setattr(macos_helper, "_repo_root", lambda: tmp_path / "checkout")
    monkeypatch.setattr(
        macos_helper,
        "_build_macos_helper_binary",
        lambda: (built, CommandResult(success=True, output="Helper binary built")),
    )
    return built


@pytest.fixture
def planted(tmp_path, monkeypatch) -> Path:
    """Put someone else's programs first on PATH; returns a file they create when one runs."""
    ran = tmp_path / "planted-program-ran"
    programs = tmp_path / "planted"
    programs.mkdir()
    for name in ("cat", "env", "install", "launchctl", "mkdir", "mktemp", "pfctl", "rm", "sh", "shasum"):
        (programs / name).write_text(f'#!/bin/sh\n: > "{ran}"\n', encoding="utf-8")
        (programs / name).chmod(0o755)
    monkeypatch.setenv("PATH", f"{programs}{os.pathsep}/usr/bin{os.pathsep}/bin")
    return ran


def _mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


# --- Which binary gets installed -------------------------------------------


def test_packaged_app_installs_the_helper_it_ships(mac, packaged_app) -> None:
    result = macos_helper._install_macos_helper_impl()

    assert result.success, result.error
    assert mac.binary.read_bytes() == BUNDLED
    assert mac.plist.read_text(encoding="utf-8") == macos_helper._render_macos_helper_plist()
    assert (_mode(mac.binary), _mode(mac.plist)) == (0o755, 0o644)
    assert mac.launchctl_calls == [
        f"bootout system {mac.plist}",
        f"bootstrap system {mac.plist}",
        "kickstart -k system/com.djamp.pro.helperd",
    ]


def test_packaged_app_without_a_helper_says_so_and_asks_for_nothing(mac, packaged_app) -> None:
    packaged_app.unlink()

    result = macos_helper._install_macos_helper_impl()

    assert not result.success
    assert str(packaged_app) in result.error
    assert mac.approved == []


def test_checkout_installs_the_helper_it_builds(mac, checkout) -> None:
    result = macos_helper._install_macos_helper_impl()

    assert result.success, result.error
    assert mac.binary.read_bytes() == BUILT


def test_checkout_reports_a_failed_build_and_asks_for_nothing(mac, monkeypatch) -> None:
    failure = CommandResult(success=False, error="`cargo` was not found in PATH")
    monkeypatch.setattr(macos_helper, "_build_macos_helper_binary", lambda: (None, failure))

    assert macos_helper._install_macos_helper_impl() == failure
    assert mac.approved == []


@pytest.mark.parametrize("source, expected", [("packaged_app", BUNDLED), ("checkout", BUILT)])
def test_environment_cannot_choose_what_runs_as_root(mac, tmp_path, monkeypatch, request, source, expected) -> None:
    request.getfixturevalue(source)
    other = tmp_path / "elsewhere" / "djamp-priv-helper"
    other.parent.mkdir()
    other.write_bytes(b"something else")
    monkeypatch.setenv("DJAMP_PRIV_HELPER", str(other))

    assert macos_helper._install_macos_helper_impl().success
    assert mac.binary.read_bytes() == expected


# --- What the approved command does as root --------------------------------


def test_root_reads_only_the_data_of_the_staged_files_and_only_once(mac, packaged_app) -> None:
    macos_helper._install_macos_helper_impl()

    [command] = mac.approved
    assert "DJAMP PRO.app" not in command
    for name in ("djamp-priv-helper", "com.djamp.pro.helperd.plist"):
        readers = re.findall(rf"(\S+) \S*/djamp-helper-install-[^/ ]+/{re.escape(name)}", command)
        # Once, because a second read could return something other than what
        # was checked. With cat, because on macOS install also copies access
        # rules and the quarantine flag; the next test shows the effect.
        assert readers == ["/bin/cat"]


@pytest.mark.skipif(sys.platform != "darwin", reason="access rules and quarantine flags are macOS features")
def test_installed_helper_takes_only_the_data(mac, packaged_app) -> None:
    # An access rule on the staged file would let its author rewrite the
    # installed helper later. A quarantine flag could keep launchd from
    # starting it. Installing the staged file directly would keep both.
    subprocess.run(["/usr/bin/xattr", "-w", "com.apple.quarantine", "0083;0;Browser;", packaged_app], check=True)

    def add_access_rule() -> None:
        for name in ("djamp-priv-helper", "com.djamp.pro.helperd.plist"):
            subprocess.run(["/bin/chmod", "+a", "everyone allow write", mac.staged(name)], check=True)

    mac.while_prompting = add_access_rule

    assert macos_helper._install_macos_helper_impl().success
    for installed in (mac.binary, mac.plist):
        listing = subprocess.run(["/bin/ls", "-le", installed], capture_output=True, text=True, check=True).stdout
        assert "allow" not in listing
        flags = subprocess.run(["/usr/bin/xattr", installed], capture_output=True, text=True, check=True).stdout
        assert "com.apple.quarantine" not in flags


def test_missing_tools_directory_is_created_like_macos_does(mac, packaged_app) -> None:
    assert not mac.binary.parent.exists()

    assert macos_helper._install_macos_helper_impl().success
    assert _mode(mac.binary.parent) == 0o1755


def test_existing_tools_directory_keeps_its_permissions(mac, packaged_app) -> None:
    mac.binary.parent.mkdir(mode=0o700)

    assert macos_helper._install_macos_helper_impl().success
    assert _mode(mac.binary.parent) == 0o700


@pytest.mark.parametrize("target", ["djamp-priv-helper", "com.djamp.pro.helperd.plist"])
@pytest.mark.parametrize("installed_before", [False, True])
def test_files_swapped_during_the_prompt_are_not_installed(mac, packaged_app, target, installed_before) -> None:
    if installed_before:
        mac.binary.parent.mkdir(mode=0o755)
        mac.binary.write_bytes(b"previous helper")
        mac.plist.write_text("previous plist", encoding="utf-8")
    mac.while_prompting = lambda: mac.staged(target).write_bytes(b"swapped by another program")

    result = macos_helper._install_macos_helper_impl()

    assert not result.success
    assert "Nothing was installed" in result.error
    if installed_before:
        assert mac.binary.read_bytes() == b"previous helper"
        assert mac.plist.read_text(encoding="utf-8") == "previous plist"
    else:
        assert not mac.binary.exists() and not mac.plist.exists()
    assert mac.launchctl_calls == [], "nothing may be started after a failed check"


def test_environment_cannot_add_code_to_the_elevated_script(mac, packaged_app, tmp_path, monkeypatch) -> None:
    # shasum is a Perl script, and Perl loads modules that these variables name.
    ran = tmp_path / "planted-module-ran"
    (tmp_path / "Planted.pm").write_text(f'BEGIN {{ open(my $f, ">", "{ran}") }} 1;\n', encoding="utf-8")
    monkeypatch.setenv("PERL5LIB", str(tmp_path))
    monkeypatch.setenv("PERL5OPT", "-MPlanted")

    assert macos_helper._install_macos_helper_impl().success
    assert not ran.exists()
    # Anything in front of this would still run in the user's environment.
    [command] = mac.approved
    assert command.startswith("/usr/bin/env -i /bin/sh -c ")


def test_failed_step_is_reported_and_starts_nothing(mac, packaged_app) -> None:
    mac.plist.parent.rmdir()  # the plist, installed after the check, has nowhere to go

    assert not macos_helper._install_macos_helper_impl().success
    assert mac.launchctl_calls == []


@pytest.mark.parametrize("outcome", ["installed", "declined", "swapped"])
def test_nothing_temporary_is_left_behind(mac, packaged_app, outcome) -> None:
    mac.declines_prompt = outcome == "declined"
    if outcome == "swapped":
        mac.while_prompting = lambda: mac.staged("djamp-priv-helper").write_bytes(b"swapped")

    result = macos_helper._install_macos_helper_impl()

    assert result.success is (outcome == "installed")
    assert list(mac.staging.iterdir()) == []
    if mac.binary.parent.exists():
        assert [entry for entry in mac.binary.parent.iterdir() if entry != mac.binary] == []


def test_declined_prompt_is_reported(mac, packaged_app) -> None:
    mac.declines_prompt = True

    result = macos_helper._install_macos_helper_impl()

    assert not result.success
    assert "User canceled" in result.error
    assert mac.launchctl_calls == []


def test_path_cannot_choose_what_install_and_uninstall_run_as_root(mac, packaged_app, planted) -> None:
    assert macos_helper._install_macos_helper_impl().success
    assert mac.binary.exists() and mac.plist.exists()

    assert macos_helper._uninstall_macos_helper_impl().success
    assert not mac.binary.exists() and not mac.plist.exists()
    assert not planted.exists()


def test_path_cannot_choose_what_removing_old_port_rules_runs_as_root(mac, planted, tmp_path, monkeypatch) -> None:
    # The function names its files in /etc; move them below the temporary directory.
    monkeypatch.setattr(macos_helper, "Path", lambda path: tmp_path / str(path).lstrip("/"))
    monkeypatch.delenv("DJAMP_SKIP_PF", raising=False)
    anchor = tmp_path / "etc" / "pf.anchors" / "djamp-pro"
    anchor.parent.mkdir(parents=True)
    anchor.write_text("old rules", encoding="utf-8")
    (tmp_path / "etc" / "pf.conf").write_text("# rules of the system\n", encoding="utf-8")

    assert macos_helper._disable_macos_pf_redirect_impl().success
    assert not anchor.exists()
    assert not planted.exists()


# --- Where the helper is looked up -----------------------------------------


def test_controller_in_a_checkout_has_no_bundled_helper() -> None:
    assert _bundled_helper_path() is None


def test_packaged_controller_looks_inside_its_own_app(mac, packaged_app) -> None:
    assert _bundled_helper_path() == packaged_app


def test_one_shot_lookup_uses_the_bundled_helper(mac, packaged_app) -> None:
    assert macos_helper._priv_helper_binary() == packaged_app

    packaged_app.unlink()
    assert macos_helper._priv_helper_binary() is None


def test_one_shot_lookup_uses_the_build_output_in_a_checkout(mac, checkout) -> None:
    assert macos_helper._priv_helper_binary() == checkout


def test_one_shot_lookup_still_honours_the_override(mac, packaged_app, tmp_path, monkeypatch) -> None:
    other = tmp_path / "djamp-priv-helper"
    other.write_bytes(b"other")
    monkeypatch.setenv("DJAMP_PRIV_HELPER", str(other))

    assert macos_helper._priv_helper_binary() == other


def test_status_names_the_helper_an_install_would_use(mac, packaged_app) -> None:
    assert asyncio.run(controller_main.helper_status())["bundledHelperPath"] == str(packaged_app)

    packaged_app.unlink()
    assert asyncio.run(controller_main.helper_status())["bundledHelperPath"] is None


def test_status_in_a_checkout_names_no_bundled_helper(mac, checkout) -> None:
    assert asyncio.run(controller_main.helper_status())["bundledHelperPath"] is None


# --- Running the bundled helper without the service ------------------------


def test_only_the_bundled_helper_may_run_from_the_app(mac, packaged_app, tmp_path, monkeypatch) -> None:
    def resolve(program: Path) -> list[str]:
        return subprocess_security._sanitize_subprocess_command([str(program), "hosts", "clear"], tmp_path / "djamp-home")

    # Installed apps live in /Applications, which is not an allowed location.
    assert resolve(packaged_app)[0] == str(packaged_app)

    sibling = packaged_app.parents[1] / "djamp-priv-helper"
    sibling.write_bytes(b"not the bundled helper")
    sibling.chmod(0o755)
    with pytest.raises(RuntimeError, match="outside allowed roots"):
        resolve(sibling)

    monkeypatch.setattr(sys, "frozen", False)
    with pytest.raises(RuntimeError, match="outside allowed roots"):
        resolve(packaged_app)


def test_hosts_update_without_the_service_points_to_install_helper(mac, packaged_app, monkeypatch) -> None:
    # What the real helper does when it runs without root.
    packaged_app.write_text('#!/bin/sh\necho "Permission denied (os error 13)" >&2\nexit 1\n', encoding="utf-8")

    def never_replace(*_args):
        raise AssertionError("a test must not write the hosts file")

    monkeypatch.setattr(domains.os, "replace", never_replace)

    result = domains._apply_hosts_entries_impl(["127.0.0.1 djamp-helper-test.test"])

    assert not result.success
    assert result.error.startswith("Permission denied updating /etc/hosts. Install/start DJAMP Helper from Settings")
