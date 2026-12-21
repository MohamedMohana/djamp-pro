"""Contract between the controller and the frozen copy the desktop app ships.

The release build freezes the controller with PyInstaller
(`djamp-controller.spec`, driven by `scripts/build-controller.sh`) and the
desktop bundle copies the result into the app. These tests pin the pieces that
have to agree across the spec, the bundle configuration and the Rust host, so
that changing one without the others fails here rather than in a published
build. Whether the frozen build really starts is checked by
`scripts/smoke-test-app.sh` in the release workflow.
"""

import json
import re
import sys
from pathlib import Path

CONTROLLER_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = CONTROLLER_DIR.parents[1]
SPEC_FILE = CONTROLLER_DIR / "djamp-controller.spec"
TAURI_DIR = REPO_ROOT / "apps" / "desktop" / "src-tauri"

sys.path.insert(0, str(CONTROLLER_DIR))
import djamp_controller.main as controller_main  # noqa: E402
from djamp_controller.paths import _bundled_helper_path  # noqa: E402


class _Recorded:
    """Stand-in for a PyInstaller build step that only records its arguments."""

    def __init__(self, *args, **kwargs):
        self.args = args
        self.kwargs = kwargs

    def __getattr__(self, name):
        # Analysis results (a.pure, a.scripts, a.binaries, a.datas) are passed
        # from one step to the next; the tests do not look inside them.
        return name


def _load_spec() -> dict:
    steps = {}

    def recorder(step_name):
        def build(*args, **kwargs):
            steps[step_name] = _Recorded(*args, **kwargs)
            return steps[step_name]

        return build

    namespace = {
        "SPECPATH": str(CONTROLLER_DIR),
        "Analysis": recorder("Analysis"),
        "PYZ": recorder("PYZ"),
        "EXE": recorder("EXE"),
        "COLLECT": recorder("COLLECT"),
    }
    exec(compile(SPEC_FILE.read_text(encoding="utf-8"), str(SPEC_FILE), "exec"), namespace)
    return steps


def test_spec_freezes_the_service_entry_point() -> None:
    analysis = _load_spec()["Analysis"]
    assert [Path(script) for script in analysis.args[0]] == [CONTROLLER_DIR / "run_service.py"]


def test_spec_builds_a_console_program_in_one_directory() -> None:
    steps = _load_spec()
    exe = steps["EXE"]
    # The desktop app drives the controller through stdin (parent watchdog)
    # and signals, which a windowed build would not get.
    assert exe.kwargs["console"] is True
    # One-directory mode: the executable is not self-extracting, so the
    # process the app spawns is the controller itself.
    assert exe.kwargs["exclude_binaries"] is True
    assert "COLLECT" in steps


def test_version_is_read_from_the_pyproject_beside_the_package(tmp_path, monkeypatch) -> None:
    # The layout of a frozen build: the package sits at the root of the
    # runtime directory, with pyproject.toml shipped next to it.
    (tmp_path / "djamp_controller").mkdir()
    (tmp_path / "pyproject.toml").write_text('[project]\nversion = "9.8.7"\n', encoding="utf-8")
    monkeypatch.setattr(controller_main, "__file__", str(tmp_path / "djamp_controller" / "main.py"))

    assert controller_main._read_controller_version() == "9.8.7"


def test_spec_ships_pyproject_at_the_root_of_the_frozen_runtime() -> None:
    # Without it /health would report "unknown" instead of the release
    # version, which the desktop app compares against its own.
    datas = [(Path(source), target) for source, target in _load_spec()["Analysis"].kwargs["datas"]]
    assert (CONTROLLER_DIR / "pyproject.toml", ".") in datas


def test_frozen_controller_lands_where_the_desktop_app_looks() -> None:
    steps = _load_spec()
    frozen_name = steps["EXE"].kwargs["name"]
    frozen_dir = steps["COLLECT"].kwargs["name"]

    # The bundle copies services/controller/dist/<COLLECT name> ...
    tauri_conf = json.loads((TAURI_DIR / "tauri.conf.json").read_text(encoding="utf-8"))
    bundled = tauri_conf["bundle"]["macOS"]["files"]
    frozen_output = CONTROLLER_DIR / "dist" / frozen_dir
    destinations = [
        destination
        for destination, source in bundled.items()
        if (TAURI_DIR / source).resolve() == frozen_output
    ]
    assert len(destinations) == 1, f"the bundle must copy {frozen_output} exactly once"
    destination = destinations[0]

    # ... to the place sidecar.rs resolves at runtime.
    sidecar = (TAURI_DIR / "src" / "sidecar.rs").read_text(encoding="utf-8")
    bundled_dir = re.search(r'const BUNDLED_CONTROLLER_DIR: &str = "([^"]+)";', sidecar)
    assert bundled_dir, "BUNDLED_CONTROLLER_DIR not found in sidecar.rs"
    assert destination == f"Resources/{bundled_dir.group(1)}"
    assert f'"{frozen_name}"' in sidecar


def test_bundled_helper_lands_where_the_controller_looks(tmp_path, monkeypatch) -> None:
    steps = _load_spec()
    contents = tmp_path / "DJAMP PRO.app" / "Contents"
    tauri_conf = json.loads((TAURI_DIR / "tauri.conf.json").read_text(encoding="utf-8"))
    placed = {
        (TAURI_DIR / source).resolve(): contents / destination
        for destination, source in tauri_conf["bundle"]["macOS"]["files"].items()
    }
    controller_dir = placed[CONTROLLER_DIR / "dist" / steps["COLLECT"].kwargs["name"]]
    # The output of scripts/build-helper.sh.
    helper = placed[REPO_ROOT / "services" / "priv-helper" / "dist" / "djamp-priv-helper"]

    # The controller finds the helper relative to its own executable.
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(controller_dir / steps["EXE"].kwargs["name"]))
    assert _bundled_helper_path() == helper


def test_build_requirements_extend_the_runtime_requirements() -> None:
    lines = [
        line.strip()
        for line in (CONTROLLER_DIR / "requirements-build.txt").read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    # The frozen controller must be built from the same dependencies it is
    # developed and tested with, plus a pinned build tool.
    assert "-r requirements.txt" in lines
    assert any(re.fullmatch(r"pyinstaller==\d+(\.\d+)+", line) for line in lines)
