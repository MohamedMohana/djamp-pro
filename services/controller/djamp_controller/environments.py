"""Give a project a uv environment of its own that holds what the project needs.

What a project declares is installed as declared. A project that declares nothing
gets the packages its code uses, at the versions of the conda environment or
virtualenv it ran in before when there is one. Then the app is loaded once, and
whatever that shows to be missing is added.

The environment is built on a Python that uv manages, not on the one inside a
conda installation, so a project keeps working when conda changes or goes away.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Set, Tuple

from packaging.requirements import Requirement
from packaging.specifiers import SpecifierSet
from packaging.utils import canonicalize_name

from .dependencies import (
    SHARED_NAMESPACES,
    CodeNeeds,
    Declaration,
    InstalledPackages,
    declared_names,
    django_versions,
    find_declaration,
    find_python_hint,
    is_external_module,
    python_candidates,
    read_installed_packages,
    scan_code,
    site_packages,
    source_files,
    watched_files,
)
from .known_packages import KNOWN_PACKAGES, known_requirement
from .models import CommandResult, Project, ProjectEnvironment
from .paths import _canonical_project_id, paths

# Raise this when a change here should make every environment be looked at again.
_FORMAT = 1

# How many missing packages loading the app may reveal, one after the other.
_MAX_LOAD_ROUNDS = 25

_KNOWN_BY_NAME = {canonicalize_name(Requirement(value).name): value for value in KNOWN_PACKAGES.values()}

_LOCKS: Dict[str, threading.Lock] = {}
_LOCKS_GUARD = threading.Lock()


class EnvironmentFailure(RuntimeError):
    """The environment could not be built. The message is written for the user."""


# What frameworks say when a package they need for a feature is not there.
_FEATURE_MESSAGES = (
    (re.compile(r"Error loading psycopg"), "psycopg2"),
    (re.compile(r"Error loading MySQLdb"), "MySQLdb"),
    (re.compile(r"Pillow is not installed"), "PIL"),
    (re.compile(r'"python-multipart" to be installed'), "python_multipart"),
    (re.compile(r"email-validator is not installed"), "email_validator"),
    (re.compile(r"jinja2 must be installed"), "jinja2"),
)


def missing_module(output: str) -> str:
    """The module whose absence kept an app from loading, or "" when that was not the reason."""
    named = re.findall(r"No module named '([\w.]+)'", output)
    if named:
        return named[-1]
    return next((module for pattern, module in _FEATURE_MESSAGES if pattern.search(output)), "")


def uv_environment_variables(env: Dict[str, str]) -> Dict[str, str]:
    """`env` for running uv: without anything that would lead it to a conda installation."""

    def belongs_to_conda(entry: str) -> bool:
        directory = Path(entry)
        return directory.name == "condabin" or (directory.parent / "conda-meta").is_dir()

    dropped = ("CONDA_", "_CE_", "_CONDA_")
    names = {"VIRTUAL_ENV", "PYTHONHOME", "PYTHONPATH"}
    clean = {key: value for key, value in env.items() if key not in names and not key.startswith(dropped)}
    entries = [entry for entry in clean.get("PATH", "").split(os.pathsep) if entry]
    clean["PATH"] = os.pathsep.join(entry for entry in entries if not belongs_to_conda(entry))
    # Precompiling makes the first start several seconds faster with large packages.
    clean.update({"NO_COLOR": "1", "UV_NO_PROGRESS": "1", "UV_COMPILE_BYTECODE": "1"})
    return clean


def _state_folder(project: Project) -> Path:
    name = _canonical_project_id(project.id) or hashlib.sha256(project.path.encode()).hexdigest()[:32]
    return paths()["home"] / "environments" / name


def forget_environment(project: Project) -> None:
    """Drop the notes kept about a deleted project. Its environment stays in its folder."""
    shutil.rmtree(_state_folder(project), ignore_errors=True)


def _uv_message(result: CommandResult) -> str:
    """What uv said went wrong, without its progress report."""
    progress = re.compile(
        r"\s*(Using|Resolved|Prepared|Building|Built|Downloading|Downloaded|Updating|Updated|Creating|Activate)\b"
    )
    text = result.error or result.output
    lines = [line.rstrip() for line in text.splitlines() if line.strip() and not progress.match(line)]
    return "\n".join(lines)[:1500]


@dataclass
class EnvironmentBuilder:
    """Builds one project's environment, or brings it up to date."""

    project: Project
    # The project's folder, then the folder its app is in when that is another one.
    directories: Sequence[Path]
    # The environment's Python: <project>/.venv/bin/python
    python: Path
    uv: str
    env: Dict[str, str]
    # Runs a command: (command, working directory, environment).
    run: Callable[[List[str], Path, Dict[str, str]], CommandResult]
    # Loads the app the way its server does, without serving it.
    load: Callable[[], CommandResult]
    # Environments the project may have run in before, with a name for each.
    previous: Callable[[], List[Tuple[str, Path]]]
    # The module that serves the app, when its framework does not bring one.
    server: str = ""
    log: Callable[[str], None] = lambda text: None

    result: ProjectEnvironment = field(default_factory=ProjectEnvironment)
    _own: bool = True
    _new: bool = False
    # The environment whose versions this one follows.
    _origin: Optional[InstalledPackages] = None
    _failures: Dict[str, str] = field(default_factory=dict)

    @property
    def root(self) -> Path:
        return self.directories[0]

    @property
    def venv(self) -> Path:
        return self.python.parent.parent

    def prepare(self) -> ProjectEnvironment:
        with _LOCKS_GUARD:
            lock = _LOCKS.setdefault(str(self.venv), threading.Lock())
        with lock:
            record = self._read_record()
            if record and self.python.exists() and record.get("mark") == self._mark():
                return ProjectEnvironment.model_validate({**record["environment"], "created": False})

            # An environment someone else made is completed, not reshaped.
            self._own = not self.python.exists() or bool(record and record.get("own"))
            if record:
                self.result = ProjectEnvironment.model_validate({**record["environment"], "notRecognized": []})
            before = self._installed_versions()
            # Without a mark, the build ended before everything was installed. What is
            # there may be anything, and the rest has to come from the same place.
            unfinished = not before or not (record and record.get("mark"))
            declaration = find_declaration(self.directories, self.root)
            self.log("Preparing the project's uv environment")
            if declaration:
                self._install_declared(declaration)
            elif self._own and unfinished:
                self._install_used()
                # Without a network, for example, no old environment can be followed. The
                # next start tries that again; otherwise packages are only added from now on.
                if self.result.source != "code" or not self._failures:
                    self._write_record("installed")
            elif self._own:
                self._install_newly_used()
            else:
                self.result.source = f"{self.venv.name} folder"
            if self.server and not self._has(self.server):
                self._add([known_requirement(self.server) or self.server])
            self._complete()

            declared = declared_names(declaration) if declaration else set()
            self.result.added = [name for name in dict.fromkeys(self.result.added) if name not in declared]
            # Some come along with other packages, such as asgiref with Django.
            unknown = {name for name in self.result.notRecognized if name in SHARED_NAMESPACES or not self._has(name)}
            self.result.notRecognized = sorted(unknown)
            after = self._installed_versions()
            self.result.created = self._new or before != after
            self.result.packages = len(after)
            self.result.python = self._python_version()
            self._write_record(self._mark())
            self.log(describe(self.result))
            return self.result

    # ------------------------------------------------------------ what to install

    def _install_declared(self, declaration: Declaration) -> None:
        self.result.source = declaration.source
        self.log(f"Installing what {declaration.source} asks for")
        hint = find_python_hint(self.directories)
        candidates = python_candidates(hint, django_versions(declaration), self.project.pythonVersion)

        if declaration.lock:
            self._create(candidates)
            # --inexact keeps packages DJAMP PRO adds on top, such as the dev server.
            outcome = self._uv(
                "sync", "--frozen", "--inexact", cwd=declaration.lock.parent, UV_PROJECT_ENVIRONMENT=str(self.venv)
            )
            self._require(outcome, f"install the packages in {declaration.source}")
            return

        versions = {name: version for name, version in declaration.conda.items() if version}
        lines = [*declaration.requirements, *(name for name, version in declaration.conda.items() if not version)]
        if declaration.skipped:
            self.log(f"Left out, because these conda packages are not known on PyPI: {', '.join(declaration.skipped)}")
        if versions:
            left_out = None
            if not self.python.exists():
                left_out = self._follow(versions, versions, set(versions), candidates)
            if left_out is None:
                left_out = set(versions) - set(_KNOWN_BY_NAME)
                lines += [_at_least(name, version) for name, version in versions.items() if name not in left_out]
            if left_out:
                self.log(f"Left out, because PyPI does not have the version conda had: {', '.join(sorted(left_out))}")

        if not self.python.exists():
            sources = [*map(str, declaration.files), *self._listed(lines)]
            if sources and not hint.version:
                candidates.insert(0, self._first_prebuilt(candidates, sources, declaration.constraints))
            self._create(candidates)
        if declaration.files or lines:
            outcome = self._install(lines, declaration.files, declaration.constraints)
            if not outcome.success and declaration.constraints:
                self.log("Not every locked version can be installed here; using the versions the project allows")
                outcome = self._install(lines, declaration.files)
            self._require(outcome, f"install what {declaration.source} asks for")

    def _install_used(self) -> None:
        """Install what the code uses, for a project that declares nothing."""
        code = self._scan()
        for name, prefix in self.previous():
            installed = read_installed_packages(prefix)
            covered = [module for module in code.modules if installed and installed.has(module)]
            if installed and covered and len(covered) * 2 >= len(code.modules):
                self.log(f"Found {len(covered)} of the {len(code.modules)} packages the code uses in {name}")
                if self._install_like(installed, code):
                    self.result.source = name
                    return
                self.log(f"The versions in {name} cannot be installed from PyPI; using current ones instead")
                break

        self.result.source = "code"
        self.log("Nothing declares what this project needs, so its code decides")
        lines = self._requirements_for(code.modules)
        accepted = None
        # After an unfinished build it may be there, perhaps in a version that somebody picked.
        has_django = self.python.exists() and self._has("django")
        if "django" in code.modules and code.django_version and not has_django:
            # A project keeps working within the major version that wrote its files.
            series = ".".join(code.django_version.split(".")[:2])
            accepted = SpecifierSet(f">={series},<{int(series.split('.')[0]) + 1}")
            lines = [f"django{accepted}" if line == "django" else line for line in lines]
        candidates = python_candidates(find_python_hint(self.directories), accepted, self.project.pythonVersion)
        if lines and not self.python.exists():
            candidates = [self._first_prebuilt(candidates, self._listed(lines)), *candidates]
        self._create(candidates)
        self._add(lines)

    def _install_newly_used(self) -> None:
        """Install what the code has started to use since the environment was built."""
        installed = self._installed()
        used = self._scan().modules
        missing = {module for module in used if not (installed and installed.has(installed.counterpart(module)))}
        self._add(self._requirements_for(missing))

    def _install_like(self, installed: InstalledPackages, code: CodeNeeds) -> bool:
        """Install what the code uses at the versions of an environment it already ran in."""
        versions: Dict[str, str] = {}
        rest: Set[str] = set()
        for module in sorted({installed.counterpart(module) for module in code.modules}):
            package = installed.providers.get(module, "")
            version = installed.versions.get(package, "").partition("+")[0]
            if version and package not in installed.foreign:
                # psycopg2 itself has to be compiled; the -binary package is the same code.
                versions["psycopg2-binary" if module == "psycopg2" else package] = version
            else:
                rest.add(module)

        self.result.added += versions
        if "setuptools" in installed.versions:
            # Older packages import pkg_resources without saying so. conda and
            # `python -m venv` always install setuptools; uv does not.
            versions.setdefault("setuptools", installed.versions["setuptools"])
        django = SpecifierSet(f"=={versions['django']}") if "django" in versions else None
        hint = find_python_hint(self.directories)
        candidates = python_candidates(hint, django, installed.python, upward=True)[:5]
        self._origin = installed
        left_out = self._follow(versions, installed.versions, installed.compiled() | {"psycopg2-binary"}, candidates)
        if left_out is None:
            self._origin = None
            self.result.added = []
            return False
        self.result.added = [name for name in self.result.added if name not in left_out]
        self.result.notRecognized += [module for module in code.modules if installed.providers.get(module) in left_out]
        self._add(self._requirements_for(rest))
        return True

    def _requirements_for(self, modules: Set[str]) -> List[str]:
        lines = []
        for module in sorted(modules):
            requirement = known_requirement(module)
            if requirement:
                lines.append(requirement)
            else:
                self.result.notRecognized.append(module)
        return list(dict.fromkeys(lines))

    def _complete(self) -> None:
        """Load the app, and add the packages it turns out to miss."""
        attempted: Set[str] = set()
        for _ in range(_MAX_LOAD_ROUNDS):
            outcome = self.load()
            if outcome.success:
                return
            module = missing_module(f"{outcome.output}\n{outcome.error}")
            top = module.partition(".")[0]
            if not module or not is_external_module(top, self.directories, self.root):
                return
            if self._has(module) or (self._has(top) and top not in SHARED_NAMESPACES):
                return  # The package is there, in a version the app does not go with.
            requirement = self._requirement_from_origin(top)
            if not requirement or requirement in self._failures:
                requirement = known_requirement(module)
            if not requirement:
                # `google` alone does not name a package, but the code may say which part it uses.
                named = [name for name in self._scan().modules if name.startswith(f"{top}.")]
                requirement = next((known_requirement(name) for name in sorted(named) if not self._has(name)), None)
            if not requirement:
                self.result.notRecognized.append(top)
                return
            if requirement in self._failures:
                raise EnvironmentFailure(self._failures[requirement])
            if requirement in attempted:
                return
            attempted.add(requirement)
            self.log(f"The app needs {module}, which is not there yet")
            self._add([requirement])

    def _requirement_from_origin(self, module: str) -> Optional[str]:
        package = self._origin.providers.get(module) if self._origin else None
        if not self._origin or package not in _KNOWN_BY_NAME:
            return None
        return f"{package}=={self._origin.versions[package].partition('+')[0]}"

    # --------------------------------------------------------------- how it is done

    def _create(self, versions: Sequence[str], only_these: bool = False) -> bool:
        """Create the environment on the first of these Pythons that can be had.

        Without any of them another Python has to do, unless `only_these` is set.
        """
        if self.python.exists():
            return True
        wanted = list(dict.fromkeys(version for version in versions if version))
        # Its own Pythons first; uv downloads the one it needs. Then any other on
        # this machine, for when there is no network.
        attempts = [("only-managed", version) for version in wanted[:2]]
        attempts += [("managed", version) for version in wanted]
        if not only_these:
            attempts.append(("managed", ""))
        first: Optional[CommandResult] = None
        for preference, version in attempts:
            extra = {"UV_PYTHON_PREFERENCE": preference}
            if (self.venv / "pyvenv.cfg").is_file():
                # An environment whose Python is gone cannot run anything; replace it.
                extra["UV_VENV_CLEAR"] = "1"
            arguments = ["--python", version] if version else []
            outcome = self._uv("venv", *arguments, str(self.venv), **extra)
            if outcome.success:
                self._new = True
                # Without a mark, so that a build that is interrupted gets finished.
                self._write_record("")
                self.log(f"Created {self.venv.name} with Python {self._python_version() or version}")
                return True
            first = first or outcome
        if not only_these:
            self._require(first or CommandResult(success=False), "create the project's uv environment")
        return False

    def _first_prebuilt(
        self, candidates: Sequence[str], sources: Sequence[str], constraints: Sequence[str] = ()
    ) -> str:
        """The first Python for which the listed packages come prebuilt.

        Old versions often have no prebuilt copy for a newer Python, and compiling
        them mostly fails. Packages that never come prebuilt say nothing about Python.
        """
        limits = ["-c", str(self._write("constraints.txt", constraints))] if constraints else []
        lacking: Dict[str, Set[str]] = {}
        for version in candidates[:5]:
            lacking[version] = self._not_prebuilt(version, [*sources, *limits])
            if not lacking[version]:
                return version
        everywhere = set.intersection(*lacking.values()) if lacking else set()
        return min(lacking, key=lambda version: len(lacking[version] - everywhere), default="")

    def _not_prebuilt(self, version: str, sources: Sequence[str]) -> Set[str]:
        """The listed packages that have no prebuilt copy for a Python version."""
        found: Set[str] = set()
        while len(found) < 20:
            arguments = ["--no-deps", "--python-version", version, "--only-binary", ":all:"]
            for name in sorted(found):
                arguments += ["--no-binary", name]
            outcome = self._uv("pip", "compile", *sources, *arguments, "--no-header", "--no-annotate")
            # uv names one such package at a time.
            named = set(re.findall(r"Wheels are required for `([^`]+)`", outcome.error)) - found
            if outcome.success or not named:
                break
            found |= named
        return found

    def _follow(
        self, versions: Dict[str, str], preferences: Dict[str, str], compiled: Set[str], candidates: Sequence[str]
    ) -> Optional[Set[str]]:
        """Install packages at the versions of another environment, or as close to them as possible.

        Returns the packages that had to be left out, or None when it cannot be done.
        """
        if self._install_closest(versions, preferences, compiled, candidates):
            return set()
        unknown = set(versions) - set(_KNOWN_BY_NAME)
        known = {name: version for name, version in versions.items() if name not in unknown}
        if unknown and known and self._install_closest(known, preferences, compiled, candidates):
            return unknown
        return None

    def _install_closest(
        self, versions: Dict[str, str], preferences: Dict[str, str], compiled: Set[str], candidates: Sequence[str]
    ) -> bool:
        """Install these versions, or the closest newer ones where PyPI has no prebuilt copy.

        conda builds many packages that PyPI only offers as source, so asking for
        exactly the same versions tends to end in a failed compilation.
        """
        wanted = self._listed([_at_least(name, version) for name, version in sorted(versions.items())])
        if self.python.exists():
            candidates = [self._python_version()]
        for candidate in candidates:
            # uv keeps to the versions already in its output file where it can.
            settled = self._write("settled.txt", [f"{n}=={v}" for n, v in preferences.items() if v and "+" not in v])
            arguments = ["-o", str(settled), "--python-version", candidate, "--resolution", "lowest-direct"]
            for name in sorted(compiled):
                arguments += ["--only-binary", name]
            if not self._uv("pip", "compile", *wanted, *arguments, "--no-header", "--no-annotate").success:
                continue
            if self._create([candidate], only_these=True):
                return self._install([], [settled]).success
        return False

    def _add(self, lines: Sequence[str]) -> None:
        """Add packages to what is there, leaving the versions of the rest alone."""
        lines = [line for line in lines if line not in self._failures]
        if not lines:
            return
        present = [f"{name}=={version}" for name, version in self._installed_versions().items()]
        if self._install(lines, constraints=present).success or self._install(lines).success:
            self.result.added += [canonicalize_name(Requirement(line).name) for line in lines]
            return
        for line in lines:
            outcome = self._install([line])
            if outcome.success:
                self.result.added.append(canonicalize_name(Requirement(line).name))
                continue
            # The app may load without it. If it does not, this is the reason to give.
            self._failures[line] = f"DJAMP PRO could not install {line}, which the app needs.\n\n{_uv_message(outcome)}"
            self.log(f"Could not install {line}:\n{_uv_message(outcome)}")

    def _install(
        self, lines: Sequence[str], files: Sequence[Path] = (), constraints: Sequence[str] = ()
    ) -> CommandResult:
        arguments = ["--python", str(self.python)]
        for path in [*map(str, files), *self._listed(lines)]:
            arguments += ["-r", path]
        if constraints:
            arguments += ["-c", str(self._write("constraints.txt", constraints))]
        outcome = self._uv("pip", "install", *arguments)
        installed = re.findall(r"^ \+ (\S+)$", outcome.error, re.MULTILINE)
        if installed:
            self.log(f"Installed {', '.join(installed)}")
        return outcome

    def _uv(self, *arguments: str, cwd: Optional[Path] = None, **extra: str) -> CommandResult:
        return self.run([self.uv, *arguments], cwd or self.root, {**self.env, **extra})

    def _require(self, outcome: CommandResult, action: str) -> None:
        if not outcome.success:
            self.log(f"Could not {action}:\n{outcome.error or outcome.output}")
            raise EnvironmentFailure(f"DJAMP PRO could not {action}.\n\n{_uv_message(outcome)}")

    # ------------------------------------------------------------- what is there

    def _scan(self) -> CodeNeeds:
        return scan_code(self.directories, self.root, self.project.database.type)

    def _installed(self) -> Optional[InstalledPackages]:
        return read_installed_packages(self.venv)

    def _installed_versions(self) -> Dict[str, str]:
        installed = self._installed()
        return installed.versions if installed else {}

    def _has(self, module: str) -> bool:
        installed = self._installed()
        return bool(installed and installed.has(module))

    def _python_version(self) -> str:
        installed = self._installed()
        return installed.python if installed else ""

    def _listed(self, lines: Sequence[str]) -> List[str]:
        """The path of a requirements file with these lines; none when there are no lines."""
        return [str(self._write("requirements.txt", lines))] if lines else []

    def _write(self, name: str, lines: Sequence[str]) -> Path:
        folder = _state_folder(self.project)
        folder.parent.mkdir(parents=True, exist_ok=True)
        folder.mkdir(mode=0o700, exist_ok=True)
        path = folder / name
        path.write_text("".join(f"{line}\n" for line in lines), encoding="utf-8")
        return path

    def _mark(self) -> str:
        """A value that changes when the environment may no longer fit the project."""
        project = self.project
        facts = [_FORMAT, project.framework, project.settingsModule, project.appModule, project.database.type]
        site = site_packages(self.venv)
        for path in [*watched_files(self.directories), *source_files(self.root), *([site] if site else [])]:
            try:
                status = path.stat()
            except OSError:
                continue
            facts += [str(path), status.st_mtime_ns, 0 if path.is_dir() else status.st_size]
        return hashlib.sha256(json.dumps(facts).encode()).hexdigest()

    def _read_record(self) -> Optional[Dict]:
        try:
            record = json.loads((_state_folder(self.project) / "state.json").read_text(encoding="utf-8"))
            ProjectEnvironment.model_validate(record["environment"])
            return record
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _write_record(self, mark: str) -> None:
        record = {"mark": mark, "own": self._own, "environment": self.result.model_dump()}
        self._write("state.json", [json.dumps(record, indent=2)])


def _at_least(name: str, version: str) -> str:
    if name not in _KNOWN_BY_NAME:
        # Not a package DJAMP PRO knows. Only the very version that was installed
        # tells it apart from a stranger's package of the same name.
        return f"{name}=={version}"
    known = Requirement(_KNOWN_BY_NAME[name])
    package = f"{known.name}[{','.join(sorted(known.extras))}]" if known.extras else known.name
    if name == "django":
        # Never to another series: that is the project's decision.
        major, minor = [*version.split("."), "0"][:2]
        return f"{package}>={version},<{major}.{int(minor) + 1}"
    return f"{package}>={version}"


def _package_list(source: str) -> str:
    """The file in which the project lists its packages, or requirements.txt when it has none.

    Missing packages belong in no other file: the first list that is found counts, so
    a new requirements.txt would take the place of a list that is elsewhere.
    """
    if source in ("", "code") or source.startswith("conda environment ") or source.endswith(" folder"):
        return "requirements.txt"
    # uv writes its lock file itself, from the pyproject.toml beside it.
    return re.sub(r"uv\.lock$", "pyproject.toml", source)


def _how_to_add(source: str) -> str:
    """How a project's missing packages are added to its list, after "add their packages"."""
    file = _package_list(source)
    if source == "uv.lock" or source.endswith("/uv.lock"):
        # `uv sync --frozen` installs what the lock file says, and only uv writes that file.
        return f"with `uv add` in the folder of {file}. Editing that file alone is not enough."
    return f"to {file}."


def describe(environment: ProjectEnvironment) -> str:
    """A few sentences for the user about the environment."""
    origin = environment.source
    # Older records can lack the source, but only those of projects without a list.
    if origin in ("", "code"):
        origin = "the project's code"
    elif origin.startswith("conda environment") or origin.endswith("folder"):
        origin = f"the {origin}"
    text = f"Environment ready: Python {environment.python} with {environment.packages} packages, based on {origin}."
    if environment.notRecognized:
        text += (
            " Not installed, because DJAMP PRO does not know which package provides them: "
            f"{', '.join(environment.notRecognized)}. If the app needs them, add their packages "
            f"{_how_to_add(environment.source)}"
        )
    return text
