"""What DJAMP PRO reads out of a project: its packages, its Python, and what its code uses."""

import re
import sys
from pathlib import Path

import pytest
from packaging.requirements import Requirement
from packaging.specifiers import SpecifierSet

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from djamp_controller import dependencies  # noqa: E402
from djamp_controller.dependencies import (  # noqa: E402
    PythonHint,
    declared_names,
    django_versions,
    find_declaration,
    find_python_hint,
    is_external_module,
    python_candidates,
    read_installed_packages,
    scan_code,
    watched_files,
)
from djamp_controller.known_packages import CONDA_NAMES, KNOWN_PACKAGES, known_requirement  # noqa: E402


def _write(root: Path, **files: str) -> Path:
    """Create files; `__` in a name stands for a slash and `_dot_` for a dot."""
    for name, text in files.items():
        path = root / name.replace("__", "/").replace("_dot_", ".")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    return root


def _declared(root: Path, *more: Path):
    return find_declaration([root, *more], root)


# --- what a project declares ----------------------------------------------


def test_requirements_txt_is_given_to_uv_as_it_is(tmp_path: Path) -> None:
    _write(tmp_path, requirements_dot_txt="Django==4.2.16  # LTS\n-r extra.txt\n")
    declaration = _declared(tmp_path)
    assert declaration.source == "requirements.txt"
    assert declaration.files == [tmp_path / "requirements.txt"]
    assert not declaration.requirements


def test_requirements_txt_without_requirements_does_not_hide_other_files(tmp_path: Path) -> None:
    _write(tmp_path, requirements_dot_txt="# nothing yet\n\n", Pipfile='[packages]\nflask = "*"\n')
    assert _declared(tmp_path).source == "Pipfile"


def test_requirements_txt_still_comes_before_uv_lock(tmp_path: Path) -> None:
    _write(tmp_path, requirements_dot_txt="flask\n", uv_dot_lock="", pyproject_dot_toml="[project]\nname='x'\n")
    assert _declared(tmp_path).source == "requirements.txt"


def test_uv_lock_is_synced(tmp_path: Path) -> None:
    lock = '[[package]]\nname = "django"\nversion = "5.1.4"\n'
    _write(tmp_path, uv_dot_lock=lock, pyproject_dot_toml="[project]\nname='x'\ndependencies=['django']\n")
    declaration = _declared(tmp_path)
    assert declaration.lock == tmp_path / "uv.lock"
    assert django_versions(declaration) == SpecifierSet("==5.1.4")


def test_pyproject_that_only_configures_tools_declares_nothing(tmp_path: Path) -> None:
    _write(tmp_path, pyproject_dot_toml="[tool.ruff]\nline-length = 100\n")
    assert _declared(tmp_path) is None


def test_pyproject_dependencies_come_with_the_dev_group(tmp_path: Path) -> None:
    text = (
        "[project]\nname = 'x'\nversion = '1'\ndependencies = ['fastapi']\n"
        "[dependency-groups]\ndev = ['httpx', {include-group = 'debug'}]\ndebug = ['ipdb', {include-group = 'dev'}]\n"
    )
    declaration = _declared(_write(tmp_path, pyproject_dot_toml=text))
    assert declaration.files == [tmp_path / "pyproject.toml"]
    assert declaration.requirements == ["httpx", "ipdb"]
    assert declared_names(declaration) == {"fastapi", "httpx", "ipdb"}


@pytest.mark.parametrize(
    ("constraint", "expected"),
    [
        ('"^4.2.1"', ">=4.2.1,<5"),
        ('"^0.2.3"', ">=0.2.3,<0.3"),
        ('"^0.0.3"', ">=0.0.3,<0.0.4"),
        ('"~1.2.3"', ">=1.2.3,<1.3"),
        ('"~1"', ">=1,<2"),
        ('"1.2.3"', "==1.2.3"),
        ('"1.2.*"', "==1.2.*"),
        ('">=1.0 <2.0"', ">=1.0,<2.0"),
        ('"*"', ""),
        ('"^1.0 || ^2.0"', ""),
        ('{version = "^3.1", extras = ["binary"]}', ">=3.1,<4"),
    ],
)
def test_poetry_constraints(tmp_path: Path, constraint: str, expected: str) -> None:
    text = f'[tool.poetry.dependencies]\npython = "^3.10"\npackage = {constraint}\n'
    declaration = _declared(_write(tmp_path, pyproject_dot_toml=text))
    requirement = Requirement(declaration.requirements[0])
    assert requirement.specifier == SpecifierSet(expected)
    assert requirement.extras == ({"binary"} if "extras" in constraint else set())


def test_poetry_projects_use_their_lock_and_skip_optional_packages(tmp_path: Path) -> None:
    text = (
        '[tool.poetry.dependencies]\nflask = "^3.0"\nmkdocs = {version = "*", optional = true}\n'
        'tool = {git = "git@github.com:me/tool.git", tag = "v1"}\n'
        '[tool.poetry.group.dev.dependencies]\nhttpx = "*"\n'
    )
    lock = (
        '[[package]]\nname = "Flask"\nversion = "3.0.3"\n'
        '[[package]]\nname = "tool"\nversion = "1.0"\n[package.source]\ntype = "git"\nurl = "x"\n'
        '[[package]]\nname = "numpy"\nversion = "1.26"\n[[package]]\nname = "numpy"\nversion = "2.0"\n'
    )
    declaration = _declared(_write(tmp_path, pyproject_dot_toml=text, poetry_dot_lock=lock))
    assert declaration.requirements == [
        "flask<4,>=3.0",
        "tool @ git+ssh://git@github.com/me/tool.git@v1",
        "httpx",
    ]
    # Neither a git package nor one with two locked versions can be a constraint.
    assert declaration.constraints == ["flask==3.0.3"]


def test_pipfile(tmp_path: Path) -> None:
    text = (
        '[packages]\ndjango = "~=4.2.0"\npywin32 = {version = "*", sys_platform = "== \'win32\'"}\n'
        '[dev-packages]\ndjango-debug-toolbar = "*"\n[requires]\npython_version = "3.10"\n'
    )
    lock = '{"default": {"django": {"version": "==4.2.9"}}, "develop": {"asgiref": {"version": "==3.7.2"}}}'
    declaration = _declared(_write(tmp_path, Pipfile=text, Pipfile_dot_lock=lock))
    assert declaration.requirements[0] == "django~=4.2.0"
    assert Requirement(declaration.requirements[1]).marker is not None
    assert declaration.requirements[2] == "django-debug-toolbar"
    assert sorted(declaration.constraints) == ["asgiref==3.7.2", "django==4.2.9"]
    assert find_python_hint([tmp_path]).version == "3.10"


def test_requirements_folder_adds_the_base_file_when_the_local_one_does_not(tmp_path: Path) -> None:
    folder = tmp_path / "requirements"
    _write(tmp_path, requirements__base_dot_txt="django\n", requirements__local_dot_txt="-r base.txt\nipdb\n")
    assert _declared(tmp_path).files == [folder / "local.txt"]
    (folder / "local.txt").write_text("ipdb\n")
    assert _declared(tmp_path).files == [folder / "base.txt", folder / "local.txt"]


def test_file_written_by_conda_list_export(tmp_path: Path) -> None:
    text = (
        "# platform: osx-arm64\ndjango=4.2.16=py310hca03da5_0\npytorch=2.1.0=py3.10_0\nopenssl=3.0.15=h80987f9_0\n"
        "python=3.10.14=hb885b13_1\nsome-tool=1.5.0=pypi_0\n"
    )
    declaration = _declared(_write(tmp_path, requirements_dot_txt=text))
    assert not declaration.files, "pip and uv reject this format"
    assert declaration.conda == {"django": "4.2.16", "torch": "2.1.0", "some-tool": "1.5.0"}
    assert declaration.skipped == ["openssl"]
    assert find_python_hint([tmp_path]).version == "3.10"


def test_file_written_by_pip_freeze_inside_conda(tmp_path: Path) -> None:
    here = tmp_path / "wheels"
    here.mkdir()
    text = f"Django==4.2.16\nnumpy @ file:///croot/numpy_123/work\nmine @ file://{here}\n-r more.txt\n"
    declaration = _declared(_write(tmp_path, requirements_dot_txt=text))
    assert declaration.conda == {"numpy": ""}
    # What still exists stays, and paths keep working from another folder.
    assert declaration.requirements == ["Django==4.2.16", f"mine @ file://{here}", f"-r {tmp_path / 'more.txt'}"]


def test_conda_environment_file(tmp_path: Path) -> None:
    text = (
        "name: demo\ndependencies:\n  - python=3.10\n  - conda-forge::django=4.2\n  - pandas=2.0.1=py310_0\n"
        "  - requests>=2.31\n  - flask\n  - sqlite\n  - pip\n  - pip:\n      - djoser==2.2.0\n"
    )
    declaration = _declared(_write(tmp_path, environment_dot_yml=text))
    assert declaration.requirements == ["django==4.2.*", "requests>=2.31", "flask", "djoser==2.2.0"]
    assert declaration.conda == {"pandas": "2.0.1"}
    assert declaration.skipped == ["sqlite", "pip"]
    assert find_python_hint([tmp_path]).version == "3.10"


def test_files_beside_a_nested_app_are_found_after_the_project_folder(tmp_path: Path) -> None:
    _write(tmp_path, backend__requirements_dot_txt="django\n")
    assert _declared(tmp_path, tmp_path / "backend").source == "backend/requirements.txt"
    _write(tmp_path, requirements_dot_txt="flask\n")
    assert _declared(tmp_path, tmp_path / "backend").source == "requirements.txt"


@pytest.mark.parametrize("name", ["pyproject.toml", "Pipfile", "environment.yml", "requirements.txt", "poetry.lock"])
def test_unreadable_files_are_ignored(tmp_path: Path, name: str) -> None:
    (tmp_path / name).write_bytes(b"\xff\xfe\x00\x00 [[[ : - }{")
    find_declaration([tmp_path], tmp_path)  # must not raise
    find_python_hint([tmp_path])


def test_included_files_are_watched_wherever_they_are(tmp_path: Path) -> None:
    root = tmp_path / "shop"
    _write(root, requirements_dot_txt="-r deps/base.txt\n", deps__base_dot_txt="-c ../../shared.txt\n-r base.txt\n")
    _write(tmp_path, shared_dot_txt="django<5\n")
    watched = {path.resolve() for path in watched_files([root])}
    assert {root / "requirements.txt", root / "deps" / "base.txt", tmp_path / "shared.txt"} <= watched


# --- which Python ----------------------------------------------------------


@pytest.mark.parametrize(
    ("files", "version", "allowed"),
    [
        ({"_dot_python-version": "3.12\n"}, "3.12", "==3.12.*"),
        # What the project states itself comes before its Dockerfile.
        ({"_dot_python-version": "3.12\n", "Dockerfile": "FROM python:3.9\n"}, "3.12", "==3.12.*"),
        # pyenv-virtualenv keeps the name of an environment in that file.
        ({"_dot_python-version": "my-project\n"}, "", ""),
        ({"runtime_dot_txt": "python-3.9.18"}, "3.9.18", "==3.9.*"),
        ({"Dockerfile": "FROM node:20\nFROM docker.io/library/python:3.10-slim AS app\n"}, "3.10", ""),
        ({"Dockerfile": "ARG PYTHON_VERSION=3.11\nFROM python:${PYTHON_VERSION}\n"}, "3.11", ""),
        ({"requirements_dot_txt": "# autogenerated by pip-compile with Python 3.9\ndjango==4.2\n"}, "3.9", ""),
        ({"pyproject_dot_toml": "[project]\nname='x'\nrequires-python='>=3.12'\n"}, "", ">=3.12"),
        ({"pyproject_dot_toml": "[tool.poetry.dependencies]\npython='~3.10'\n"}, "", ">=3.10,<3.11"),
    ],
)
def test_python_hints(tmp_path: Path, files: dict, version: str, allowed: str) -> None:
    hint = find_python_hint([_write(tmp_path, **files)])
    assert hint.version == version
    assert SpecifierSet(hint.allowed) == SpecifierSet(allowed)


@pytest.mark.parametrize(
    ("hint", "django", "expected"),
    [
        (PythonHint(), None, ["3.11", "3.12", "3.10"]),
        # Django 3.2 runs on 3.6 to 3.10, Django 6 on 3.12 and later.
        (PythonHint(), "==3.2.25", ["3.10", "3.9", "3.8"]),
        (PythonHint(), ">=6.0", ["3.12", "3.13", "3.14"]),
        (PythonHint(), ">=3.2", ["3.11", "3.12", "3.10"]),
        # A Django that is newer than the table says nothing about Python.
        (PythonHint(), "==99.0", ["3.11", "3.12", "3.10"]),
        (PythonHint(allowed=">=3.13"), None, ["3.13", "3.14", "3.15"]),
        (PythonHint(version="3.9.18"), None, ["3.9.18", "3.9", "3.11"]),
        # An outdated Dockerfile does not overrule what the project requires.
        (PythonHint(version="3.8", allowed=">=3.10"), None, ["3.11", "3.12", "3.10"]),
        (PythonHint(version="3.8"), ">=5.2", ["3.11", "3.12", "3.10"]),
    ],
)
def test_python_candidates(hint: PythonHint, django: str, expected: list) -> None:
    accepted = SpecifierSet(django) if django else None
    assert python_candidates(hint, accepted, "3.11")[:3] == expected


@pytest.mark.parametrize(
    ("hint", "ran_on", "expected"),
    [
        (PythonHint(), "3.8", ["3.8", "3.9", "3.10", "3.11", "3.12"]),
        # Not a version Django 4.2 supports, but the project ran on it.
        (PythonHint(), "3.13", ["3.13"]),
        # uv has no such Python any more.
        (PythonHint(), "3.7", ["3.8", "3.9", "3.10", "3.11", "3.12"]),
        # What the project states counts for more than where it ran.
        (PythonHint(version="3.12", allowed="==3.12.*"), "3.8", ["3.12"]),
        (PythonHint(allowed=">=3.11"), "3.8", ["3.11", "3.12"]),
    ],
)
def test_python_for_packages_that_ran_somewhere_already(hint: PythonHint, ran_on: str, expected: list) -> None:
    assert python_candidates(hint, SpecifierSet("==4.2.14"), ran_on, upward=True) == expected


# --- what the code uses ----------------------------------------------------


def _modules(root: Path, **options) -> set:
    return scan_code([root], root, **options).modules


def test_only_modules_from_outside_the_project_count(tmp_path: Path) -> None:
    _write(
        tmp_path,
        main_dot_py="import os, requests\nimport shop.models\nfrom . import other\nfrom helpers import x\n",
        helpers_dot_py="import PIL.Image\n",
        shop__models_dot_py="from bs4 import BeautifulSoup\n",
    )
    assert _modules(tmp_path) == {"requests", "PIL", "bs4"}


def test_a_folder_of_static_files_named_after_a_package_is_not_the_package(tmp_path: Path) -> None:
    # collectstatic creates exactly this for Django REST framework.
    _write(tmp_path, rest_framework__css__style_dot_css="", manage_dot_py="import rest_framework\n")
    assert _modules(tmp_path) == {"rest_framework"}


def test_a_module_deeper_in_the_project_does_not_hide_a_package(tmp_path: Path) -> None:
    # The layout Celery's documentation recommends.
    _write(tmp_path, shop__celery_dot_py="from celery import Celery\n", shop____init___dot_py="")
    (tmp_path / "shop" / "celery.py").write_text("from celery import Celery\n")
    assert _modules(tmp_path) == {"celery"}


def test_a_package_folder_deeper_in_the_project_is_left_to_the_load_check(tmp_path: Path) -> None:
    for folder in ("modules/notifications", "modules/billing"):
        (tmp_path / folder).mkdir(parents=True)
        (tmp_path / folder / "__init__.py").write_text("")
    _write(tmp_path, main_dot_py="import notifications\nimport billing\n")
    assert _modules(tmp_path) == set()


def test_imports_the_code_can_do_without_do_not_count(tmp_path: Path) -> None:
    source = (
        "from typing import TYPE_CHECKING\n"
        "try:\n    import ujson\nexcept ImportError:\n    ujson = None\n"
        "try:\n    import django\nexcept ImportError as exc:\n    raise ImportError('explain') from exc\n"
        "if TYPE_CHECKING:\n    import pandas\nelse:\n    import numpy\n"
        "def later():\n    import openpyxl\n"
    )
    assert _modules(_write(tmp_path, main_dot_py=source)) == {"django", "numpy", "openpyxl"}


def test_django_settings_name_modules_too(tmp_path: Path) -> None:
    source = (
        "INSTALLED_APPS = ['django.contrib.admin', 'rest_framework', 'shop.apps.ShopConfig']\n"
        "INSTALLED_APPS += ['debug_toolbar']\n"
        "MIDDLEWARE = ['corsheaders.middleware.CorsMiddleware']\n"
        "DATABASES = {'default': {'ENGINE': 'django.db.backends.postgresql'}}\n"
        "CACHES = {'default': {'BACKEND': 'django_redis.cache.RedisCache', 'LOCATION': 'redis://127.0.0.1'}}\n"
        "STATICFILES_STORAGE = 'whitenoise.storage.CompressedStaticFilesStorage'\n"
        "ROOT_URLCONF = 'config.urls'\n"
    )
    _write(tmp_path, config__settings_dot_py=source, shop__apps_dot_py="", config__urls_dot_py="")
    assert _modules(tmp_path) == {
        "django", "rest_framework", "debug_toolbar", "corsheaders", "psycopg2", "django_redis", "redis", "whitenoise",
    }  # fmt: skip


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("from fastapi import FastAPI, Form\n", {"fastapi", "python_multipart"}),
        ("from pydantic import EmailStr\n", {"pydantic", "email_validator"}),
        ("from django.db import models\nclass A: photo = models.ImageField()\n", {"django", "PIL"}),
        ("from google.cloud import storage\nimport google.genai\n", {"google.cloud.storage", "google.genai"}),
        ("from sqlalchemy import create_engine\ncreate_engine('postgresql+asyncpg://db')\n", {"sqlalchemy", "asyncpg"}),
        ("import acme_private\n", {"acme_private"}),
        ("import distutils, cgi, tomllib\n", set()),
        ("this is not python\n", set()),
    ],
)
def test_needs_beyond_plain_imports(tmp_path: Path, source: str, expected: set) -> None:
    assert _modules(_write(tmp_path, main_dot_py=source)) == expected


def test_database_chosen_in_the_app_needs_a_driver(tmp_path: Path) -> None:
    _write(tmp_path, main_dot_py="import django\n")
    assert _modules(tmp_path, database="postgres") == {"django", "psycopg2"}
    _write(tmp_path, other_dot_py="import psycopg\n")
    assert _modules(tmp_path, database="postgres") == {"django", "psycopg"}


def test_tests_and_environments_are_not_the_app(tmp_path: Path) -> None:
    _write(
        tmp_path,
        test_views_dot_py="import selenium\n",
        tests__helpers_dot_py="import faker\n",
        venv__lib__thing_dot_py="import numpy\n",
        app_dot_py="import flask\n",
    )
    assert _modules(tmp_path) == {"flask"}


def test_django_version_comes_from_files_django_wrote(tmp_path: Path) -> None:
    _write(
        tmp_path,
        site_config__settings_dot_py='"""\nGenerated by \'django-admin startproject\' using Django 3.2.5.\n"""\nINSTALLED_APPS = []\n',
        shop__models_dot_py="",
        shop__migrations__0002_more_dot_py="# Generated by Django 4.1 on 2023-01-01 10:00\n",
    )
    assert scan_code([tmp_path], tmp_path).django_version == "4.1"


def test_is_external_module(tmp_path: Path) -> None:
    _write(tmp_path, shop__models_dot_py="", core__utils_dot_py="")
    external = [name for name in ("os", "shop", "utils", "requests", "acme", "distutils") if
                is_external_module(name, [tmp_path], tmp_path)]  # fmt: skip
    assert external == ["requests", "acme", "distutils"]


# --- packages in an existing environment ------------------------------------


def _install(site: Path, name: str, version: str, module: str, *, files: dict = {}, meta: str = "dist-info") -> None:
    folder = site / f"{name}-{version}.{meta}"
    folder.mkdir(parents=True)
    (folder / ("METADATA" if meta == "dist-info" else "PKG-INFO")).write_text(f"Name: {name}\nVersion: {version}\n")
    (site / module).mkdir(exist_ok=True)
    (site / module / "__init__.py").write_text("")
    if meta == "dist-info":
        (folder / "RECORD").write_text(f"{module}/__init__.py,,\n")
    for file_name, text in files.items():
        path = site / module / file_name if file_name.endswith(".so") else folder / file_name
        path.write_text(text)


def test_reads_an_environment_from_its_files(tmp_path: Path) -> None:
    site = tmp_path / "lib" / "python3.9" / "site-packages"
    _install(site, "Django", "4.2.14", "django")
    _install(site, "python-docx", "0.8.11", "docx")
    # Old conda packages come without a list of files.
    _install(site, "reportlab", "3.5.67", "reportlab", files={"_accel.cpython-39-darwin.so": ""}, meta="egg-info")
    _install(site, "acme-utils", "1.0", "acme", files={"direct_url.json": '{"url": "file:///src"}'})
    built = {"direct_url.json": '{"url": "file:///croot/x"}', "INSTALLER": "conda\n"}
    _install(site, "numpy", "1.24.3", "numpy", files=built)

    installed = read_installed_packages(tmp_path)
    assert installed.python == "3.9"
    assert installed.versions["django"] == "4.2.14"
    assert installed.providers["docx"] == "python-docx"
    assert installed.has("reportlab") and not installed.has("pandas")
    assert installed.compiled() == {"reportlab"}
    assert installed.foreign == {"acme-utils"}


def test_a_folder_that_is_no_environment(tmp_path: Path) -> None:
    assert read_installed_packages(tmp_path) is None


# --- the list of known packages ----------------------------------------------


def test_known_packages_are_well_formed() -> None:
    for module, requirement in KNOWN_PACKAGES.items():
        assert re.fullmatch(r"[A-Za-z_]\w*(\.[A-Za-z_]\w*)*", module), module
        Requirement(requirement)
    for name in CONDA_NAMES.values():
        assert name in dependencies._KNOWN_DISTRIBUTIONS, name


@pytest.mark.parametrize("module", ["docx", "fitz", "serial", "telegram", "bson", "sklearn", "jwt", "magic"])
def test_modules_whose_name_belongs_to_another_package(module: str) -> None:
    assert Requirement(known_requirement(module)).name != module


def test_known_requirement_of_a_submodule() -> None:
    assert known_requirement("rest_framework.views") == "djangorestframework"
    assert known_requirement("google.cloud.storage.blob") == "google-cloud-storage"
    assert known_requirement("google.cloud") is None
    assert known_requirement("acme") is None
