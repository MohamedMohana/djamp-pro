"""How a project's uv environment is built and kept up to date. uv itself is played by `FakeUv`."""

import re
import shutil
import sys
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Set

import pytest
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from djamp_controller.dependencies import read_installed_packages  # noqa: E402
from djamp_controller.environments import (  # noqa: E402
    EnvironmentBuilder,
    EnvironmentFailure,
    describe,
    forget_environment,
    missing_module,
    uv_environment_variables,
)
from djamp_controller.known_packages import KNOWN_PACKAGES  # noqa: E402
from djamp_controller.models import CommandResult, Project, ProjectEnvironment  # noqa: E402
from djamp_controller.paths import app_home  # noqa: E402

MODULES = {canonicalize_name(Requirement(value).name): key for key, value in reversed(KNOWN_PACKAGES.items())}


def _add_package(site: Path, name: str, version: str) -> None:
    module = MODULES.get(canonicalize_name(name), name.replace("-", "_"))
    info = site / f"{canonicalize_name(name).replace('-', '_')}-{version}.dist-info"
    info.mkdir(parents=True, exist_ok=True)
    (info / "METADATA").write_text(f"Name: {name}\nVersion: {version}\n")
    (info / "top_level.txt").write_text(f"{module}\n")
    (site / module).mkdir(exist_ok=True)


class FakeUv:
    """Does to the file system what uv would do, and remembers what it was asked."""

    def __init__(self) -> None:
        self.calls: List[List[str]] = []
        self.envs: List[Dict[str, str]] = []
        self.pythons: List[str] = []
        self.requested: List[str] = []
        # Requirement names that cannot be installed.
        self.broken: Set[str] = set()
        # Python versions that cannot be downloaded, and those this machine does not have either.
        self.unavailable: Set[str] = set()
        self.nowhere: Set[str] = set()
        # Decides about `uv pip compile`: the text uv would print as its error, or None.
        self.refuse: Callable[[List[str]], Optional[str]] = lambda arguments: None

    def __call__(self, command: List[str], cwd: Path, env: Dict[str, str]) -> CommandResult:
        arguments = command[1:]
        self.calls.append(arguments)
        self.envs.append(env)
        action = " ".join(arguments[:2]) if arguments[0] == "pip" else arguments[0]
        return {"venv": self._venv, "sync": self._sync, "pip compile": self._compile, "pip install": self._install}[
            action
        ](arguments, env)

    def _venv(self, arguments: List[str], env: Dict[str, str]) -> CommandResult:
        version = arguments[arguments.index("--python") + 1] if "--python" in arguments else "3.13"
        if version in self.nowhere or version in self.unavailable and env["UV_PYTHON_PREFERENCE"] == "only-managed":
            return CommandResult(success=False, error=f"error: No interpreter found for Python {version}")
        self.pythons.append(version)
        venv = Path(arguments[-1])
        (venv / "lib" / f"python{'.'.join(version.split('.')[:2])}" / "site-packages").mkdir(parents=True)
        (venv / "bin").mkdir()
        (venv / "bin" / "python").touch()
        (venv / "pyvenv.cfg").touch()
        return CommandResult(success=True)

    def _sync(self, arguments: List[str], env: Dict[str, str]) -> CommandResult:
        _add_package(read_installed_packages(Path(env["UV_PROJECT_ENVIRONMENT"])).site, "django", "5.1.4")
        return CommandResult(success=True)

    def _compile(self, arguments: List[str], env: Dict[str, str]) -> CommandResult:
        refusal = self.refuse(arguments)
        if refusal:
            return CommandResult(success=False, error=refusal)
        if "-o" in arguments:
            lines = [re.split(r"[,<]", line.replace(">=", "=="))[0] for line in _lines(arguments[2])]
            Path(arguments[arguments.index("-o") + 1]).write_text("\n".join(lines))
        return CommandResult(success=True)

    def _install(self, arguments: List[str], env: Dict[str, str]) -> CommandResult:
        site = read_installed_packages(Path(arguments[3]).parent.parent).site
        files = [arguments[i + 1] for i, argument in enumerate(arguments) if argument == "-r"]
        requirements = [Requirement(line) for file in files for line in _lines(file)]
        self.requested += [str(requirement) for requirement in requirements]
        failing = [requirement.name for requirement in requirements if requirement.name in self.broken]
        if failing:
            return CommandResult(success=False, error=f"Resolved 3 packages in 1ms\n  × Failed to build `{failing[0]}`")
        for requirement in requirements:
            pinned = [spec.version for spec in requirement.specifier if spec.operator == "=="]
            _add_package(site, requirement.name, pinned[0] if pinned else "9.9")
        return CommandResult(success=True)

    def count(self, *start: str) -> int:
        return sum(1 for call in self.calls if call[: len(start)] == list(start))


def _lines(path: str) -> List[str]:
    """The requirements in a file and in the files it includes."""
    lines: List[str] = []
    for line in Path(path).read_text().splitlines():
        lines += _lines(str(Path(path).parent / line[3:])) if line.startswith("-r ") else [line] if line.strip() else []
    return lines


@pytest.fixture
def uv() -> FakeUv:
    return FakeUv()


@pytest.fixture
def build(tmp_path: Path, uv: FakeUv):
    """Prepare the environment of the project in `tmp_path`; keyword arguments change the builder."""
    root = tmp_path / "shop"
    root.mkdir()
    logged: List[str] = []

    def run(needs: Sequence = (), **changes) -> ProjectEnvironment:
        """`needs` are modules the app cannot load without, in the order it imports them."""
        project = Project(id="f14ce00d-3fd8-47ae-b76c-5ab5c4acb522", name="Shop", path=str(root), domain="shop.test",
                          createdAt="now", runtimeMode="uv")  # fmt: skip

        def load() -> CommandResult:
            installed = read_installed_packages(root / ".venv")
            missing = next((module for module in needs if not installed.has(module)), None)
            error = f"ModuleNotFoundError: No module named '{missing}'" if missing else ""
            return CommandResult(success=not missing, error=error)

        options = dict(project=project, directories=[root], python=root / ".venv" / "bin" / "python", uv="uv", env={},
                       run=uv, load=load, previous=lambda: [], log=logged.append)  # fmt: skip
        return EnvironmentBuilder(**{**options, **changes}).prepare()

    run.root = root
    run.log = logged
    return run


# --- a project that declares what it needs ------------------------------------


def test_declared_requirements_are_installed_as_declared(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("django==4.2.16\n")
    result = build()
    assert result == ProjectEnvironment(created=True, python="3.11", source="requirements.txt", packages=1)
    assert uv.requested == ["django==4.2.16"]


def test_nothing_runs_again_while_nothing_changes(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("django\n")
    build()
    before = len(uv.calls)
    result = build(load=lambda: pytest.fail("the app was loaded again"))
    assert len(uv.calls) == before
    assert not result.created and result.source == "requirements.txt"


@pytest.mark.parametrize("change", ["requirements", "included", "code", "packages"])
def test_a_change_is_noticed(build, uv: FakeUv, change: str) -> None:
    (build.root / "deps").mkdir()
    (build.root / "deps" / "base.txt").write_text("django\n")
    (build.root / "requirements.txt").write_text("django\n" if change == "requirements" else "-r deps/base.txt\n")
    build()
    before = uv.count("pip", "install")
    if change == "requirements":
        (build.root / "requirements.txt").write_text("django\nflask\n")
    elif change == "included":
        (build.root / "deps" / "base.txt").write_text("django\nflask\n")
    elif change == "code":
        (build.root / "views.py").write_text("import flask\n")
    else:
        _add_package(read_installed_packages(build.root / ".venv").site, "flask", "3.0")
    build()
    assert uv.count("pip", "install") > before
    assert uv.count("venv") == 1, "the environment itself stays"


def test_python_follows_the_declared_django(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("Django==3.2.25\n")
    assert build().python == "3.10"


def test_python_is_one_that_old_versions_have_prebuilt_copies_for(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("pandas==1.3.5\npython-docx==0.8.11\n")

    def refuse(arguments: List[str]) -> Optional[str]:
        allowed = {arguments[i + 1] for i, argument in enumerate(arguments) if argument == "--no-binary"}
        # python-docx never comes prebuilt at that version, pandas only for 3.10.
        lacking = ["python-docx", *(["pandas"] if "3.10" not in arguments else [])]
        blocker = next((name for name in lacking if name not in allowed), None)
        return f"hint: Wheels are required for `{blocker}` because building is disabled" if blocker else None

    uv.refuse = refuse
    assert build().python == "3.10"


def test_a_uv_project_is_synced_from_its_lock(build, uv: FakeUv) -> None:
    (build.root / "uv.lock").touch()
    (build.root / "pyproject.toml").write_text("[project]\nname='x'\nrequires-python='>=3.13'\n")
    result = build()
    assert (result.python, result.source, result.packages) == ("3.13", "uv.lock", 1)
    assert ["sync", "--frozen", "--inexact"] in uv.calls


def test_a_uv_project_is_synced_again_when_its_lock_changes(build, uv: FakeUv) -> None:
    (build.root / "uv.lock").touch()
    (build.root / "pyproject.toml").write_text("[project]\nname='x'\n")
    build()
    build()
    assert uv.count("sync") == 1
    (build.root / "uv.lock").write_text("# written by `uv add`\n")
    build()
    assert uv.count("sync") == 2


def test_a_lock_that_cannot_be_followed_does_not_stop_the_project(build, uv: FakeUv, monkeypatch) -> None:
    (build.root / "Pipfile").write_text('[packages]\ndjango = "*"\n')
    (build.root / "Pipfile.lock").write_text('{"default": {"django": {"version": "==1.0"}}}')
    install = uv._install
    monkeypatch.setattr(
        uv, "_install", lambda a, e: CommandResult(success=False, error="no") if "-c" in a else install(a, e)
    )
    assert build().packages == 1
    assert any("locked version" in line for line in build.log)


def test_requirements_that_cannot_be_installed_are_explained(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("mysqlclient\n")
    uv.broken = {"mysqlclient"}
    with pytest.raises(EnvironmentFailure) as failure:
        build()
    assert "could not install what requirements.txt asks for" in str(failure.value)
    assert "Failed to build `mysqlclient`" in str(failure.value)
    assert "Resolved" not in str(failure.value), "uv's progress report is not the reason"


def test_what_a_declaration_forgot_is_added_when_the_app_needs_it(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("django\n")
    (build.root / "report.py").write_text("import openpyxl\n")
    result = build(needs=["django", "corsheaders", "rest_framework"])
    assert result.added == ["django-cors-headers", "djangorestframework"]
    assert "openpyxl" not in uv.requested, "the declaration decides; the app loads without it"

    (build.root / "requirements.txt").write_text("django\ndjango-cors-headers\n")
    assert build(needs=["django", "corsheaders", "rest_framework"]).added == ["djangorestframework"]


def test_versions_from_conda_are_followed_as_closely_as_possible(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("django=4.2.16=py310_0\nreportlab=3.5.67=py310_0\nxz=5.4=h1_0\n")
    result = build()
    assert result.packages == 2
    compiled = next(call for call in uv.calls if "lowest-direct" in call)
    assert _lines(compiled[2]) == ["django>=4.2.16,<4.3", "reportlab>=3.5.67"]
    assert any("xz" in line for line in build.log)


def test_private_packages_in_a_conda_export_are_not_replaced_by_strangers(build, uv: FakeUv) -> None:
    # conda marks everything pip installed as `pypi`, also what came from a folder.
    (build.root / "requirements.txt").write_text("django=4.2.16=py310_0\nacme-billing=1.0=pypi_0\n")
    asked = []

    def refuse(arguments: List[str]) -> Optional[str]:
        asked.append(_lines(arguments[2]))
        return "no version of acme-billing==1.0" if any("acme" in line for line in asked[-1]) else None

    uv.refuse = refuse
    assert build().packages == 1
    assert {line for lines in asked for line in lines if "acme" in line} == {"acme-billing==1.0"}
    assert not any("acme" in requirement for requirement in uv.requested)
    assert any("Left out" in line and "acme-billing" in line for line in build.log)


# --- a project that declares nothing --------------------------------------------


def test_the_code_decides_when_nothing_is_declared(build, uv: FakeUv) -> None:
    (build.root / "main.py").write_text("import fastapi\nimport yaml\nimport acme_billing\n")
    result = build(server="uvicorn")
    assert result.source == "code"
    assert sorted(uv.requested) == ["fastapi", "pyyaml", "uvicorn"]
    assert result.added == ["fastapi", "pyyaml", "uvicorn"]
    assert result.notRecognized == ["acme_billing"]


def test_an_unknown_module_is_never_looked_up_by_its_name(build, uv: FakeUv) -> None:
    (build.root / "main.py").write_text("import acme_billing\n")
    result = build(needs=["acme_billing"])
    assert result.notRecognized == ["acme_billing"]
    assert not any("acme" in part for call in uv.calls for part in call)
    assert not any("acme" in requirement for requirement in uv.requested)


def test_django_stays_within_the_major_version_that_wrote_the_project(build, uv: FakeUv) -> None:
    (build.root / "settings.py").write_text('"""startproject\' using Django 3.2.5."""\nimport django\nINSTALLED_APPS = []\n')
    assert build().python == "3.10"
    assert [Requirement(line).specifier for line in uv.requested] == [Requirement("django>=3.2,<4").specifier]


def test_a_new_import_is_installed_on_the_next_start(build, uv: FakeUv) -> None:
    (build.root / "main.py").write_text("import flask\n")
    build()
    (build.root / "main.py").write_text("import flask\nimport requests\n")
    result = build()
    assert uv.requested == ["flask", "requests"]
    assert result.created and result.added == ["flask", "requests"]
    # What is there keeps its version when something is added.
    assert "-c" in uv.calls[-1]


def test_one_package_that_fails_does_not_stop_the_others(build, uv: FakeUv) -> None:
    (build.root / "main.py").write_text("import flask\nimport MySQLdb\n")
    uv.broken = {"mysqlclient"}
    assert build().added == ["flask"]


def test_a_failed_package_the_app_needs_is_the_reason_given(build, uv: FakeUv) -> None:
    (build.root / "main.py").write_text("import flask\nimport MySQLdb\n")
    uv.broken = {"mysqlclient"}
    with pytest.raises(EnvironmentFailure, match="could not install mysqlclient, which the app needs"):
        build(needs=["flask", "MySQLdb"])


# --- a project that ran in another environment before ------------------------------


@pytest.fixture
def conda(tmp_path: Path) -> Path:
    prefix = tmp_path / "conda" / "envs" / "shop"
    site = prefix / "lib" / "python3.8" / "site-packages"
    for name, version in {"django": "4.2.14", "reportlab": "3.5.67", "psycopg2": "2.9.6", "setuptools": "65.6.3",
                          "jupyter": "1.0"}.items():  # fmt: skip
        _add_package(site, name, version)
    (site / "reportlab" / "_accel.so").touch()
    return prefix


CODE = "import django, reportlab, psycopg2\n"


def test_versions_come_from_the_environment_the_project_ran_in(build, uv: FakeUv, conda: Path) -> None:
    (build.root / "main.py").write_text(CODE)
    result = build(previous=lambda: [("conda environment shop", conda)])
    assert result.source == "conda environment shop"
    assert result.python == "3.8"
    compiled = next(call for call in uv.calls if "lowest-direct" in call)
    assert _lines(compiled[2]) == [
        "django>=4.2.14,<4.3",
        # psycopg2 itself would have to be compiled.
        "psycopg2-binary>=2.9.6",
        "reportlab>=3.5.67",
        "setuptools>=65.6.3",
    ]
    prebuilt = {compiled[i + 1] for i, argument in enumerate(compiled) if argument == "--only-binary"}
    assert prebuilt == {"psycopg2-binary", "reportlab"}, "only packages with machine code must come prebuilt"
    assert result.added == ["django", "psycopg2-binary", "reportlab"]
    assert "jupyter" not in " ".join(uv.requested), "the app does not use it"


def test_the_next_python_is_tried_when_a_package_is_not_prebuilt(build, uv: FakeUv, conda: Path) -> None:
    (build.root / "main.py").write_text(CODE)
    uv.refuse = lambda arguments: "no usable wheels" if "3.8" in arguments else None
    assert build(previous=lambda: [("conda environment shop", conda)]).python == "3.9"


def test_a_python_that_cannot_be_had_is_passed_over(build, uv: FakeUv, conda: Path) -> None:
    (build.root / "main.py").write_text(CODE)
    uv.unavailable, uv.nowhere = {"3.8"}, {"3.8"}
    assert build(previous=lambda: [("conda environment shop", conda)]).python == "3.9"
    assert uv.pythons == ["3.9"], "the versions were settled for this Python, no other would do"


def test_a_stated_python_counts_for_more_than_the_old_environments(build, uv: FakeUv, conda: Path) -> None:
    (build.root / "main.py").write_text(CODE)
    (build.root / ".python-version").write_text("3.12\n")
    result = build(previous=lambda: [("conda environment shop", conda)])
    assert (result.python, result.source) == ("3.12", "conda environment shop")


def test_a_module_that_comes_with_another_package_is_not_reported(build, uv: FakeUv, monkeypatch) -> None:
    (build.root / "main.py").write_text("import django, asgiref, acme_billing\n")
    install = uv._install

    def with_asgiref(arguments: List[str], env: Dict[str, str]) -> CommandResult:
        _add_package(read_installed_packages(build.root / ".venv").site, "asgiref", "3.8.1")
        return install(arguments, env)

    monkeypatch.setattr(uv, "_install", with_asgiref)
    result = build()
    assert result.notRecognized == ["acme_billing"]
    assert "asgiref" not in build.log[-1]


def test_a_missing_part_of_a_shared_namespace_is_reported(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("google\n")
    assert build(needs=["google", "google.acme"]).notRecognized == ["google"]


def _interrupt(build, uv: FakeUv, monkeypatch, moment: str, **changes) -> None:
    """Start a build that is cut off before its first package, after it, or while the app loads."""

    def cut_off(*_) -> CommandResult:
        if moment == "after its first package":
            _add_package(read_installed_packages(build.root / ".venv").site, "reportlab", "3.5.67")
        raise KeyboardInterrupt

    with monkeypatch.context() as patch, pytest.raises(KeyboardInterrupt):
        if moment != "while the app loads":
            patch.setattr(uv, "_install", cut_off)
        build(load=cut_off, **changes)


@pytest.mark.parametrize("moment", ["before its first package", "after its first package", "while the app loads"])
def test_an_interrupted_build_is_finished_the_same_way(
    build, uv: FakeUv, conda: Path, monkeypatch, moment: str
) -> None:
    (build.root / "main.py").write_text(CODE)
    previous = lambda: [("conda environment shop", conda)]  # noqa: E731
    _interrupt(build, uv, monkeypatch, moment, previous=previous)
    result = build(previous=previous)
    assert (result.source, result.python) == ("conda environment shop", "3.8")
    assert result.added == ["django", "psycopg2-binary", "reportlab"]
    assert "based on the conda environment shop." in build.log[-1]
    assert uv.requested.count("django==4.2.14") == 1, "Django keeps its version, and is installed once"
    assert uv.count("venv") == 1


def test_an_interrupted_build_keeps_django_within_its_major_version(build, uv: FakeUv, monkeypatch) -> None:
    (build.root / "settings.py").write_text('"""startproject\' using Django 3.2.5."""\nimport django, reportlab\n')
    _interrupt(build, uv, monkeypatch, "after its first package")
    compiled = uv.count("pip", "compile")
    assert build().source == "code"
    django = next(line for line in uv.requested if line.startswith("django"))
    assert Requirement(django).specifier == Requirement("django>=3.2,<4").specifier
    assert uv.count("pip", "compile") == compiled, "its Python is there, so none has to be found"


def test_an_old_environment_is_still_followed_after_a_start_without_a_network(
    build, uv: FakeUv, conda: Path, monkeypatch
) -> None:
    (build.root / "main.py").write_text(CODE)
    changes = dict(previous=lambda: [("conda environment shop", conda)], needs=["django"])
    _interrupt(build, uv, monkeypatch, "after its first package", previous=changes["previous"])
    with monkeypatch.context() as patch, pytest.raises(EnvironmentFailure, match="could not install django"):
        patch.setattr(uv, "refuse", lambda arguments: "error: Could not connect")
        patch.setattr(uv, "broken", {"django", "psycopg2-binary", "reportlab"})
        build(**changes)
    uv.requested.clear()
    assert build(**changes).source == "conda environment shop"
    assert "django==4.2.14" in uv.requested


def test_what_the_user_changes_after_a_failed_start_stays(build, uv: FakeUv, conda: Path) -> None:
    (build.root / "main.py").write_text(CODE + "import MySQLdb\n")
    uv.broken = {"mysqlclient"}
    changes = dict(previous=lambda: [("conda environment shop", conda)], needs=["django", "MySQLdb"])
    with pytest.raises(EnvironmentFailure, match="could not install mysqlclient"):
        build(**changes)
    requested = list(uv.requested)
    site = read_installed_packages(build.root / ".venv").site
    shutil.rmtree(site / "django-4.2.14.dist-info")
    _add_package(site, "django", "4.2.16")
    _add_package(site, "mysqlclient", "2.1.1")
    assert build(**changes).source == "conda environment shop"
    assert uv.requested == requested, "everything is there, so nothing is installed"


def test_a_django_picked_by_hand_stays_while_another_package_is_missing(build, uv: FakeUv) -> None:
    (build.root / "settings.py").write_text('"""startproject\' using Django 3.2.5."""\nimport django, MySQLdb\n')
    uv.broken = {"mysqlclient"}
    with pytest.raises(EnvironmentFailure, match="could not install mysqlclient"):
        build(needs=["django", "MySQLdb"])
    site = read_installed_packages(build.root / ".venv").site
    shutil.rmtree(next(site.glob("django-*.dist-info")))
    _add_package(site, "django", "4.2.16")
    uv.broken = set()
    uv.requested.clear()
    build(needs=["django", "MySQLdb"])
    wanted = [Requirement(line).specifier for line in uv.requested if line.startswith("django")]
    assert all("4.2.16" in versions for versions in wanted)


def test_the_driver_the_project_already_has_is_kept(build, uv: FakeUv, conda: Path) -> None:
    site = read_installed_packages(conda).site
    _add_package(site, "psycopg", "3.1.8")
    for path in [*site.glob("psycopg2*")]:
        shutil.rmtree(path)
    settings = "DATABASES = {'default': {'ENGINE': 'django.db.backends.postgresql'}}\nINSTALLED_APPS = []\n"
    (build.root / "settings.py").write_text(settings + "import django, reportlab\n")
    result = build(previous=lambda: [("conda environment shop", conda)])
    assert "psycopg" in result.added
    assert not any("psycopg2" in line for line in uv.requested)


def test_current_versions_are_used_when_the_old_ones_are_gone(build, uv: FakeUv, conda: Path) -> None:
    (build.root / "main.py").write_text(CODE)
    uv.refuse = lambda arguments: "no solution" if "lowest-direct" in arguments else None
    result = build(previous=lambda: [("conda environment shop", conda)])
    assert (result.source, result.python) == ("code", "3.11")
    assert sorted(uv.requested) == ["django", "psycopg2-binary", "reportlab"]


def test_an_environment_without_the_projects_packages_is_ignored(build, uv: FakeUv, conda: Path) -> None:
    (build.root / "main.py").write_text("import flask, sqlalchemy, requests\n")
    assert build(previous=lambda: [("conda environment base", conda)]).source == "code"


def test_a_private_package_is_never_replaced_by_a_strangers(build, uv: FakeUv, conda: Path) -> None:
    site = read_installed_packages(conda).site
    _add_package(site, "acme-billing", "2.0")
    (site / "acme_billing-2.0.dist-info" / "direct_url.json").write_text('{"url": "file:///src/billing"}')
    _add_package(site, "rare-tool", "1.4")
    (build.root / "main.py").write_text(CODE + "import acme_billing, rare_tool\n")
    result = build(previous=lambda: [("conda environment shop", conda)])
    assert result.notRecognized == ["acme_billing"]
    # A package that is merely unknown has to be the very version that was installed.
    compiled = next(call for call in uv.calls if "lowest-direct" in call)
    assert "rare-tool==1.4" in _lines(compiled[2])
    assert not any("acme" in line for line in _lines(compiled[2]))


# --- an environment that is already there ------------------------------------------


def _existing(root: Path, *packages: str) -> None:
    site = root / ".venv" / "lib" / "python3.12" / "site-packages"
    site.mkdir(parents=True)
    (root / ".venv" / "bin").mkdir()
    (root / ".venv" / "bin" / "python").touch()
    for name in packages:
        _add_package(site, name, "1.0")


def test_an_environment_the_app_loads_in_is_left_alone(build, uv: FakeUv) -> None:
    _existing(build.root, "django")
    (build.root / "main.py").write_text("import django\nimport pandas\n")
    result = build(needs=["django"])
    assert not uv.calls
    assert result == ProjectEnvironment(created=False, python="3.12", source=".venv folder", packages=1)


def test_an_environment_that_lacks_something_is_completed(build, uv: FakeUv) -> None:
    _existing(build.root, "django")
    result = build(needs=["django", "rest_framework"])
    assert uv.requested == ["djangorestframework"]
    assert result.created and result.added == ["djangorestframework"]


def test_an_environment_whose_python_is_gone_is_replaced(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("django\n")
    (build.root / ".venv").mkdir()
    (build.root / ".venv" / "pyvenv.cfg").touch()
    build()
    assert uv.envs[-2]["UV_VENV_CLEAR"] == "1"


# --- loading the app ----------------------------------------------------------------


def test_loading_stops_at_a_module_of_the_project(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("django\n")
    (build.root / "shop").mkdir()
    (build.root / "shop" / "models.py").touch()
    assert build(needs=["shop"]).notRecognized == []
    assert uv.requested == ["django"]


@pytest.mark.parametrize(
    ("missing", "times"),
    [
        # Installed, but in a version without this part: installing it again changes nothing.
        ("django.never_there", 1),
        ("yaml.never_there", 2),
        # `google` is shared by many packages, so that one of them is there says little.
        ("google.cloud.storage", 2),
    ],
)
def test_loading_gives_up_when_installing_does_not_help(build, uv: FakeUv, missing: str, times: int) -> None:
    (build.root / "requirements.txt").write_text("django\n")
    loads: List[int] = []

    def load() -> CommandResult:
        loads.append(1)
        return CommandResult(success=False, error=f"No module named '{missing}'")

    build(load=load)
    assert len(loads) == times


@pytest.mark.parametrize(
    ("output", "module"),
    [
        ("ModuleNotFoundError: No module named 'corsheaders'", "corsheaders"),
        ("No module named 'a'\nDuring handling of the above:\nNo module named 'psycopg2'\nImproperlyConfigured", "psycopg2"),
        ("django.core.exceptions.ImproperlyConfigured: Error loading psycopg2 or psycopg module", "psycopg2"),
        ("shop.Item.photo: (fields.E210) Cannot use ImageField because Pillow is not installed.", "PIL"),
        ('RuntimeError: Form data requires "python-multipart" to be installed.', "python_multipart"),
        ("ImportError: cannot import name 'Mapping' from 'collections'", ""),
        ("django.core.exceptions.ImproperlyConfigured: The SECRET_KEY setting must not be empty.", ""),
    ],
)
def test_missing_module(output: str, module: str) -> None:
    assert missing_module(output) == module


# --- Python and surroundings ----------------------------------------------------------


def test_any_python_on_the_machine_will_do_when_none_can_be_downloaded(build, uv: FakeUv) -> None:
    (build.root / "requirements.txt").write_text("django\n")
    uv.unavailable = {"3.11", "3.12"}
    assert build().python == "3.11"
    assert [env.get("UV_PYTHON_PREFERENCE") for env in uv.envs if "UV_PYTHON_PREFERENCE" in env] == [
        "only-managed",
        "only-managed",
        "managed",
    ]


def test_uv_does_not_see_a_conda_installation(tmp_path: Path) -> None:
    for folder in ("conda/conda-meta", "conda/bin", "conda/envs/web/conda-meta", "conda/envs/web/bin", "tools/bin"):
        (tmp_path / folder).mkdir(parents=True)
    path = [f"{tmp_path}/conda/envs/web/bin", f"{tmp_path}/conda/bin", f"{tmp_path}/conda/condabin", f"{tmp_path}/tools/bin"]
    env = uv_environment_variables(
        {"PATH": ":".join(path), "CONDA_PREFIX": "x", "_CE_CONDA": "", "VIRTUAL_ENV": "y", "HOME": "/me"}
    )
    assert env["PATH"] == f"{tmp_path}/tools/bin"
    assert env["HOME"] == "/me"
    assert not {"CONDA_PREFIX", "_CE_CONDA", "VIRTUAL_ENV"} & set(env)


def test_nothing_is_written_into_the_project_but_the_environment(build, uv: FakeUv) -> None:
    (build.root / "main.py").write_text("import flask\n")
    build()
    assert sorted(path.name for path in build.root.iterdir()) == [".venv", "main.py"]


def test_notes_about_a_deleted_project_go_away(build) -> None:
    (build.root / "requirements.txt").write_text("django\n")
    build()
    notes = app_home() / "environments"
    assert list(notes.iterdir())
    forget_environment(Project(id="f14ce00d-3fd8-47ae-b76c-5ab5c4acb522", name="x", path=str(build.root),
                               domain="x.test", createdAt="now"))  # fmt: skip
    assert not list(notes.iterdir())
    assert (build.root / ".venv").is_dir()


@pytest.mark.parametrize(
    ("source", "origin", "advice"),
    [
        ("code", "the project's code", "to requirements.txt."),
        ("conda environment shop", "the conda environment shop", "to requirements.txt."),
        (".venv folder", "the .venv folder", "to requirements.txt."),
        ("requirements.txt", "requirements.txt", "to requirements.txt."),
        ("requirements/local.txt", "requirements/local.txt", "to requirements/local.txt."),
        ("pyproject.toml", "pyproject.toml", "to pyproject.toml."),
        # `uv sync --frozen` installs what uv.lock says, whatever pyproject.toml asks for.
        ("uv.lock", "uv.lock", "with `uv add` in the folder of pyproject.toml. Editing that file alone is not enough."),
        (
            "backend/uv.lock",
            "backend/uv.lock",
            "with `uv add` in the folder of backend/pyproject.toml. Editing that file alone is not enough.",
        ),
        # Saved after a build that was interrupted, by versions that did not note the source in time.
        ("", "the project's code", "to requirements.txt."),
    ],
)
def test_the_summary_says_what_was_not_installed(source: str, origin: str, advice: str) -> None:
    text = describe(ProjectEnvironment(python="3.11", packages=4, source=source, notRecognized=["acme", "zeta"]))
    assert text.startswith(f"Environment ready: Python 3.11 with 4 packages, based on {origin}.")
    assert text.endswith(f"acme, zeta. If the app needs them, add their packages {advice}")
