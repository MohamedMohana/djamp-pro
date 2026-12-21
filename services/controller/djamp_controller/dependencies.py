"""Work out what a project needs before it can run: packages, versions, Python.

Everything here only reads files. It never runs the project, starts a process or
uses the network; `environments.py` acts on what is found.
"""

from __future__ import annotations

import ast
import codecs
import importlib.metadata
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple
from urllib.parse import unquote

import yaml
from packaging.requirements import InvalidRequirement, Requirement
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.utils import canonicalize_name
from packaging.version import InvalidVersion, Version

from .frameworks import _MAX_FILE_BYTES, _iter_python_files
from .known_packages import CONDA_NAMES, KNOWN_PACKAGES, known_requirement

if sys.version_info >= (3, 11):
    import tomllib
else:
    import tomli as tomllib

# Lock files list a hash for every file of every package and get far larger than
# source files do.
_MAX_LOCK_BYTES = 20_000_000

_KNOWN_DISTRIBUTIONS = {canonicalize_name(Requirement(value).name) for value in KNOWN_PACKAGES.values()}


@dataclass
class Declaration:
    """What the project itself says it needs, in a form uv can install."""

    # The file it comes from, relative to the project. Shown to the user.
    source: str
    # Requirement files uv can read as they are.
    files: List[Path] = field(default_factory=list)
    # Requirements converted from another format.
    requirements: List[str] = field(default_factory=list)
    # The versions a lock file settled on.
    constraints: List[str] = field(default_factory=list)
    # Versions conda had, by PyPI name; "" when the file does not say. conda builds
    # packages that PyPI only has as source, so these cannot simply be demanded.
    conda: Dict[str, str] = field(default_factory=dict)
    # conda packages that are not known to be on PyPI: system libraries, mostly.
    skipped: List[str] = field(default_factory=list)
    # A uv.lock, installed with `uv sync`.
    lock: Optional[Path] = None

    def add_conda(self, name: str, version: str, from_pypi: bool = False) -> None:
        package = canonicalize_name(CONDA_NAMES.get(name.lower(), name))
        if from_pypi or package in _KNOWN_DISTRIBUTIONS:
            self.conda[package] = version
        elif package != "python":
            self.skipped.append(name)


# --------------------------------------------------------------------- reading


def _read_text(path: Path, limit: int = _MAX_FILE_BYTES) -> str:
    """A text file's content whatever wrote it; PowerShell redirects write UTF-16."""
    try:
        if not path.is_file() or path.stat().st_size > limit:
            return ""
        data = path.read_bytes()
    except OSError:
        return ""
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return data.decode("utf-16", errors="ignore")
    return data.decode("utf-8-sig", errors="ignore")


def _read_toml(path: Path, limit: int = _MAX_FILE_BYTES) -> Dict[str, Any]:
    try:
        return tomllib.loads(_read_text(path, limit))
    except tomllib.TOMLDecodeError:
        return {}


def _table(data: Any, *keys: str) -> Dict[str, Any]:
    """A nested table, or an empty one when any part is missing or malformed."""
    for key in keys:
        data = data.get(key) if isinstance(data, dict) else None
    return data if isinstance(data, dict) else {}


def _label(path: Path, root: Path) -> str:
    try:
        return path.relative_to(root).as_posix()
    except ValueError:
        return path.name


# --------------------------------------------------------- requirements*.txt

# `conda list --export`: name=version=build. pip and uv reject the whole file.
_CONDA_EXPORT_LINE = re.compile(r"([A-Za-z0-9_.\-]+)=([^=\s]+)=([^=\s]+)")
# `pip freeze` in a conda environment points at the folder conda built it in.
_LOCAL_BUILD_LINE = re.compile(r"([A-Za-z0-9_.\-]+)(?:\[[^\]]*\])?\s*@\s*file://(\S+)")
_INCLUDE_LINE = re.compile(r"(-r|--requirement|-c|--constraint|-e|--editable)[\s=]+(\S.*)")

# Tried in this order when there is no plain requirements.txt.
_REQUIREMENTS_VARIANTS = (
    "requirements/local.txt",
    "requirements/dev.txt",
    "requirements/development.txt",
    "requirements/base.txt",
    "requirements/common.txt",
    "requirements/main.txt",
    "requirements/requirements.txt",
    "requirements/production.txt",
    "requirements/prod.txt",
    "requirements.in",
    "requirements-dev.txt",
    "requirements_dev.txt",
    "dev-requirements.txt",
)


def _logical_lines(text: str) -> List[str]:
    """A requirements file's lines without comments, with continued lines joined."""
    joined = re.sub(r"\\\r?\n", " ", text)
    lines = (re.sub(r"(^|\s)#.*$", "", line).strip() for line in joined.splitlines())
    return [line for line in lines if line]


def _absolute_line(line: str, base: Path) -> str:
    """Keep a relative path in a requirement line valid when the line moves to another file."""
    include = _INCLUDE_LINE.fullmatch(line)
    if include and "://" not in include.group(2):
        return f"{include.group(1)} {(base / include.group(2)).resolve()}"
    if line.startswith(("./", "../")):
        return str((base / line).resolve())
    return line


def _read_requirements(path: Path, root: Path) -> Optional[Declaration]:
    lines = _logical_lines(_read_text(path))
    if not lines:
        return None

    rewritten = Declaration(source=_label(path, root))
    for line in lines:
        exported = _CONDA_EXPORT_LINE.fullmatch(line)
        built = _LOCAL_BUILD_LINE.match(line)
        if exported:
            name, version, build = exported.groups()
            rewritten.add_conda(name, version, from_pypi=build.startswith("pypi"))
        elif built and not Path(unquote(built.group(2))).exists():
            rewritten.add_conda(built.group(1), "")
        else:
            rewritten.requirements.append(_absolute_line(line, path.parent))

    if rewritten.conda or rewritten.skipped:
        return rewritten
    return Declaration(source=rewritten.source, files=[path])


def _read_requirements_txt(directory: Path, root: Path) -> Optional[Declaration]:
    return _read_requirements(directory / "requirements.txt", root)


def _read_requirements_variant(directory: Path, root: Path) -> Optional[Declaration]:
    for name in _REQUIREMENTS_VARIANTS:
        path = directory / name
        declaration = _read_requirements(path, root)
        if not declaration:
            continue
        # local.txt and dev.txt normally include base.txt. When one does not, both are needed.
        if path.stem in ("local", "dev", "development") and declaration.files:
            includes = any(line.startswith(("-r", "--requirement")) for line in _logical_lines(_read_text(path)))
            for base in ("base.txt", "common.txt"):
                if not includes and _logical_lines(_read_text(path.parent / base)):
                    declaration.files.insert(0, path.parent / base)
                    break
        return declaration
    return None


# ------------------------------------------- uv, PEP 621, Poetry and Pipenv


def _read_uv_lock(directory: Path, root: Path) -> Optional[Declaration]:
    lock = directory / "uv.lock"
    if lock.is_file() and (directory / "pyproject.toml").is_file():
        return Declaration(source=_label(lock, root), lock=lock)
    return None


def _dependency_group(groups: Dict[str, Any], name: str, seen: Tuple[str, ...] = ()) -> List[str]:
    """A PEP 735 group's requirements, with the groups it includes."""
    entries = groups.get(name)
    if name in seen or not isinstance(entries, list):
        return []
    lines: List[str] = []
    for entry in entries:
        if isinstance(entry, str):
            lines.append(entry)
        elif isinstance(entry, dict) and isinstance(entry.get("include-group"), str):
            lines += _dependency_group(groups, entry["include-group"], (*seen, name))
    return lines


def _read_pyproject(directory: Path, root: Path) -> Optional[Declaration]:
    path = directory / "pyproject.toml"
    data = _read_toml(path)
    project = _table(data, "project")
    declares = bool(project.get("dependencies")) or "dependencies" in (project.get("dynamic") or [])
    development = _dependency_group(_table(data, "dependency-groups"), "dev")
    if declares or development:
        # Many projects have a pyproject.toml that only configures their tools.
        return Declaration(
            source=_label(path, root),
            files=[path] if declares else [],
            requirements=development,
        )

    poetry = _table(data, "tool", "poetry")
    lines = _converted_lines(
        (
            _table(poetry, "dependencies"),
            _table(poetry, "dev-dependencies"),
            _table(poetry, "group", "dev", "dependencies"),
        ),
        directory,
        _poetry_specifiers,
    )
    if not lines:
        return None
    return Declaration(
        source=_label(path, root),
        requirements=lines,
        constraints=_poetry_lock_versions(directory / "poetry.lock"),
    )


def _read_pipfile(directory: Path, root: Path) -> Optional[Declaration]:
    path = directory / "Pipfile"
    data = _read_toml(path)
    lines = _converted_lines(
        (_table(data, "packages"), _table(data, "dev-packages")),
        directory,
        lambda text: "" if text.strip() == "*" else text,
    )
    if not lines:
        return None
    return Declaration(
        source=_label(path, root),
        requirements=lines,
        constraints=_pipfile_lock_versions(directory / "Pipfile.lock"),
    )


def _converted_lines(
    tables: Iterable[Dict[str, Any]], directory: Path, specifiers: Callable[[str], str]
) -> List[str]:
    lines: List[str] = []
    for table in tables:
        for name, value in table.items():
            if canonicalize_name(name) == "python":
                continue
            for entry in value if isinstance(value, list) else [value]:
                line = _requirement_line(name, entry, directory, specifiers)
                if line and line not in lines:
                    lines.append(line)
    return lines


def _requirement_line(
    name: str, entry: Any, directory: Path, specifiers: Callable[[str], str]
) -> Optional[str]:
    """One Poetry or Pipenv dependency as a requirement line."""
    if isinstance(entry, str):
        entry = {"version": entry}
    if not isinstance(entry, dict) or entry.get("optional"):
        return None

    extras = [extra for extra in entry.get("extras") or [] if isinstance(extra, str)]
    package = f"{name}[{','.join(extras)}]" if extras else name
    if entry.get("git"):
        url = re.sub(r"^([\w.\-]+@[\w.\-]+):(?!//)", r"ssh://\1/", str(entry["git"]))
        revision = next((entry[key] for key in ("rev", "ref", "tag", "branch") if entry.get(key)), "")
        line = f"{package} @ git+{url}" + (f"@{revision}" if revision else "")
    elif entry.get("path"):
        line = f"{package} @ {(directory / str(entry['path'])).resolve().as_uri()}"
    elif entry.get("url") or entry.get("file"):
        line = f"{package} @ {entry.get('url') or entry.get('file')}"
    else:
        line = f"{package}{specifiers(str(entry.get('version') or '*'))}"

    markers = [str(entry["markers"])] if entry.get("markers") else []
    markers += [f"{key} {entry[key]}" for key in ("sys_platform", "platform_system", "os_name") if entry.get(key)]
    if isinstance(entry.get("python"), str):
        markers += [
            f"python_version {spec.operator} '{spec.version}'"
            for spec in SpecifierSet(_poetry_specifiers(entry["python"]))
        ]
    if markers:
        line += " ; " + " and ".join(f"({marker})" for marker in markers)
    try:
        Requirement(line)
    except InvalidRequirement:
        return package
    return line


def _poetry_specifiers(text: str) -> str:
    """A Poetry version constraint as PEP 440 specifiers, or "" when it has no such form."""
    if "|" in text:
        return ""
    specifiers: List[str] = []
    for part in re.split(r"\s*,\s*|\s+(?=[<>=!~^])", text.strip()):
        try:
            if part in ("", "*"):
                continue
            if part.startswith("^") or (part.startswith("~") and not part.startswith("~=")):
                release = list(Version(part[1:].strip()).release)
                if part.startswith("~"):
                    index = min(1, len(release) - 1)
                else:
                    index = next((i for i, number in enumerate(release) if number), len(release) - 1)
                upper = [*release[:index], release[index] + 1]
                specifiers += [f">={part[1:].strip()}", "<" + ".".join(map(str, upper))]
            elif part[0].isdigit():
                specifiers.append(f"=={part}")
            else:
                specifiers.append(part.replace(" ", ""))
        except InvalidVersion:
            return ""
    try:
        return str(SpecifierSet(",".join(specifiers)))
    except InvalidSpecifier:
        return ""


def _poetry_lock_versions(path: Path) -> List[str]:
    packages = _read_toml(path, _MAX_LOCK_BYTES).get("package") or []
    versions: Dict[str, Set[str]] = {}
    for package in packages:
        # A package from git or a folder has a source of its own; its version is not on PyPI.
        if isinstance(package, dict) and package.get("name") and package.get("version") and not package.get("source"):
            versions.setdefault(canonicalize_name(str(package["name"])), set()).add(str(package["version"]))
    # Two versions of one package apply under different conditions, which constraints cannot say.
    return [f"{name}=={found.pop()}" for name, found in versions.items() if len(found) == 1]


def _pipfile_lock_versions(path: Path) -> List[str]:
    try:
        data = json.loads(_read_text(path, _MAX_LOCK_BYTES) or "{}")
    except json.JSONDecodeError:
        return []
    versions: Dict[str, str] = {}
    for section in ("develop", "default"):
        for name, entry in _table(data, section).items():
            if isinstance(entry, dict) and str(entry.get("version", "")).startswith("=="):
                versions[canonicalize_name(name)] = str(entry["version"])
    return [f"{name}{version}" for name, version in versions.items()]


# ------------------------------------------------------------ conda environment

_CONDA_SPEC = re.compile(r"(?:[\w.\-/]+::)?([A-Za-z0-9_.\-]+)\s*(.*)")


def _conda_entries(directory: Path) -> Tuple[Optional[Path], List[Any]]:
    for name in ("environment.yml", "environment.yaml", "conda.yml", "conda.yaml"):
        path = directory / name
        try:
            data = yaml.safe_load(_read_text(path))
        except yaml.YAMLError:
            continue
        entries = data.get("dependencies") if isinstance(data, dict) else None
        if isinstance(entries, list):
            return path, entries
    return None, []


def _read_conda_environment(directory: Path, root: Path) -> Optional[Declaration]:
    path, entries = _conda_entries(directory)
    if not path:
        return None
    declaration = Declaration(source=_label(path, root))
    for entry in entries:
        if isinstance(entry, dict):
            lines = entry.get("pip")
            if isinstance(lines, list):
                declaration.requirements += [_absolute_line(str(line).strip(), path.parent) for line in lines]
            continue
        match = _CONDA_SPEC.fullmatch(str(entry).strip())
        if not match:
            continue
        name, version = match.group(1), match.group(2).strip()
        package = canonicalize_name(CONDA_NAMES.get(name.lower(), name))
        exact = re.fullmatch(r"={0,2}\s*(\d+\.\d+(?:\.\d+)+\w*)(?:[=\s]\S+)?", version)
        prefix = re.fullmatch(r"={0,2}\s*(\d+(?:\.\d+)*)(?:\.\*)?", version)
        if exact or not version or package not in _KNOWN_DISTRIBUTIONS:
            pinned = exact.group(1) if exact else ""
            if pinned or package not in _KNOWN_DISTRIBUTIONS:
                declaration.add_conda(name, pinned)
            else:
                declaration.requirements.append(package)
        elif prefix:
            # `django=4.2` means the newest 4.2.x to conda.
            declaration.requirements.append(f"{package}=={prefix.group(1)}.*")
        else:
            line = f"{package}{version.replace(' ', '')}"
            try:
                Requirement(line)
            except InvalidRequirement:
                line = package
            declaration.requirements.append(line)
    if declaration.requirements or declaration.conda:
        return declaration
    return None


_READERS: Tuple[Callable[[Path, Path], Optional[Declaration]], ...] = (
    _read_requirements_txt,
    _read_uv_lock,
    _read_pyproject,
    _read_pipfile,
    _read_requirements_variant,
    _read_conda_environment,
)


def find_declaration(directories: Sequence[Path], root: Path) -> Optional[Declaration]:
    """The project's own list of what it needs, from the first place that has one."""
    for directory in directories:
        for reader in _READERS:
            declaration = reader(directory, root)
            if declaration:
                return declaration
    return None


def watched_files(directories: Sequence[Path]) -> List[Path]:
    """Every file whose change can change what an environment should hold."""
    names = ("*.txt", "*.in", "*.lock", "*.toml", "Pipfile", "*.yml", "*.yaml", ".python-version", "Dockerfile")
    found: Set[Path] = set()
    for directory in directories:
        for pattern in names:
            found.update(directory.glob(pattern))
        for pattern in ("*.txt", "*.in"):
            found.update((directory / "requirements").glob(pattern))
    # Requirements files can include others from anywhere.
    included: Set[Path] = set()
    for path in found:
        if path.suffix in (".txt", ".in"):
            _requirement_lines(path, included)
    return sorted(path for path in found | included if path.is_file())


# ------------------------------------------------------------- Python version

# The minor versions of Python 3 that uv can install.
_PYTHON_MINORS = range(8, 16)

# Python 3 minor versions each Django series supports, from its PyPI metadata.
_DJANGO_PYTHONS = {
    "1.11": (4, 7),
    "2.0": (4, 7),
    "2.1": (5, 7),
    "2.2": (5, 9),
    "3.0": (6, 9),
    "3.1": (6, 9),
    "3.2": (6, 10),
    "4.0": (8, 10),
    "4.1": (8, 11),
    "4.2": (8, 12),
    "5.0": (10, 12),
    "5.1": (10, 13),
    "5.2": (10, 14),
    "6.0": (12, 14),
    "6.1": (12, 15),
}


@dataclass
class PythonHint:
    """What the project says about the Python it runs on."""

    # The version it runs on, such as 3.10 or 3.10.4. It may come from a file that
    # is out of date, a Dockerfile for example.
    version: str = ""
    # The versions it accepts, such as >=3.9.
    allowed: str = ""


def _python_version(text: str) -> str:
    match = re.fullmatch(r"(?:c?python-?@?)?(3\.\d+(?:\.\d+)?)", text.strip().lower())
    return match.group(1) if match else ""


def find_python_hint(directories: Sequence[Path]) -> PythonHint:
    hint = PythonHint()
    for directory in directories:
        pyproject = _read_toml(directory / "pyproject.toml")
        requires = _table(_read_toml(directory / "Pipfile"), "requires")
        stated = [
            # pyenv-virtualenv writes the name of an environment here; that says nothing.
            *(_python_version(line) for line in _read_text(directory / ".python-version").splitlines()[:1]),
            _python_version(_read_text(directory / "runtime.txt")),
            _python_version(str(requires.get("python_full_version") or requires.get("python_version") or "")),
        ]
        implied = [_conda_python(directory), _exported_for_python(directory), _docker_python(directory)]
        demanded = next((version for version in stated if version), "")
        hint.version = hint.version or demanded or next((version for version in implied if version), "")
        if not hint.allowed:
            allowed = _table(pyproject, "project").get("requires-python")
            if not isinstance(allowed, str):
                allowed = _table(pyproject, "tool", "poetry", "dependencies").get("python")
                allowed = _poetry_specifiers(allowed) if isinstance(allowed, str) else ""
            if demanded:
                allowed = f"=={'.'.join(demanded.split('.')[:2])}.*"
            hint.allowed = allowed if _specifier_set(allowed) is not None else ""
    return hint


def _conda_python(directory: Path) -> str:
    for entry in _conda_entries(directory)[1]:
        match = re.fullmatch(r"(?:[\w.\-/]+::)?python\s*={1,2}\s*(3\.\d+(?:\.\d+)?)(?:\.\*)?(?:=\S+)?", str(entry).strip())
        if match:
            return match.group(1)
    return ""


def _exported_for_python(directory: Path) -> str:
    """The Python that pip-compile, uv or `conda list --export` made a requirements file for."""
    text = _read_text(directory / "requirements.txt")
    patterns = (r"pip-compile with [Pp]ython (3\.\d+)", r"^#.*--python-version[ =](3\.\d+)", r"^python=(3\.\d+)[.=]")
    matches = (re.search(pattern, text, re.MULTILINE) for pattern in patterns)
    return next((match.group(1) for match in matches if match), "")


def _docker_python(directory: Path) -> str:
    text = _read_text(directory / "Dockerfile")
    match = re.search(r"^\s*FROM\s+(?:\S+/)?python:(3\.\d+)", text, re.MULTILINE | re.IGNORECASE) or re.search(
        r"^\s*ARG\s+PYTHON_VERSION\s*=\s*[\"']?(3\.\d+)", text, re.MULTILINE | re.IGNORECASE
    )
    return match.group(1) if match else ""


def _specifier_set(text: Any) -> Optional[SpecifierSet]:
    try:
        return SpecifierSet(text) if isinstance(text, str) and text.strip() else None
    except InvalidSpecifier:
        return None


def _requirement_lines(path: Path, seen: Set[Path]) -> List[str]:
    """A requirements file's lines together with those of the files it includes."""
    if path in seen or len(seen) > 20:
        return []
    seen.add(path)
    if path.name == "pyproject.toml":
        lines = _table(_read_toml(path), "project").get("dependencies")
        return [line for line in lines if isinstance(line, str)] if isinstance(lines, list) else []
    lines = []
    for line in _logical_lines(_read_text(path)):
        include = _INCLUDE_LINE.fullmatch(line)
        if include and include.group(1) not in ("-e", "--editable"):
            lines += _requirement_lines((path.parent / include.group(2)).resolve(), seen)
        else:
            lines.append(line)
    return lines


def _declared_requirements(declaration: Declaration) -> List[Requirement]:
    """Every requirement a declaration contains, wherever it is written."""
    seen: Set[Path] = set()
    lines = [line for path in declaration.files for line in _requirement_lines(path, seen)]
    lines += declaration.requirements
    lines += [f"{name}=={version}" if version else name for name, version in declaration.conda.items()]
    if declaration.lock:
        for package in _read_toml(declaration.lock, _MAX_LOCK_BYTES).get("package") or []:
            if isinstance(package, dict) and package.get("name") and package.get("version"):
                lines.append(f"{package['name']}=={package['version']}")
    requirements = []
    for line in lines:
        try:
            # Options such as --hash follow the requirement on its line.
            requirements.append(Requirement(re.split(r"\s--", line)[0]))
        except InvalidRequirement:
            continue
    return requirements


def declared_names(declaration: Declaration) -> Set[str]:
    return {canonicalize_name(requirement.name) for requirement in _declared_requirements(declaration)}


def django_versions(declaration: Declaration) -> Optional[SpecifierSet]:
    """The Django versions the project accepts, or None when it does not say."""
    found = SpecifierSet()
    for requirement in _declared_requirements(declaration):
        if canonicalize_name(requirement.name) == "django":
            found &= requirement.specifier
    for line in declaration.constraints:
        if line.startswith("django=="):
            found &= SpecifierSet(line[len("django") :])
    return found if len(found) else None


def python_candidates(
    hint: PythonHint, django: Optional[SpecifierSet], preferred: str, upward: bool = False
) -> List[str]:
    """Python versions to try for a project, best first.

    `preferred` is the version to stay close to. With `upward`, it is one that the
    project ran on: the first choice, and nothing older is considered.
    """
    start = int(preferred.split(".")[1]) if re.fullmatch(r"3\.\d+(\.\d+)?", preferred) else 11
    allowed = _specifier_set(hint.allowed)
    series = [
        supported
        for name, supported in _DJANGO_PYTHONS.items()
        if django is not None and any(django.contains(f"{name}.{patch}", prereleases=True) for patch in range(60))
    ]
    fitting = [
        minor
        for minor in _PYTHON_MINORS
        if (allowed is None or allowed.contains(f"3.{minor}.99") or allowed.contains(f"3.{minor}"))
        # No match means a Django newer than the table: nothing to go by.
        and (not series or (upward and minor == start) or any(low <= minor <= high for low, high in series))
    ]
    if upward:
        ordered = [minor for minor in fitting if minor >= start]
    else:
        ordered = sorted(fitting, key=lambda minor: (abs(minor - start), -minor))
    versions = [f"3.{minor}" for minor in ordered]
    if hint.version:
        # The exact patch release may not exist for this system; its series will do.
        exact = [hint.version, ".".join(hint.version.split(".")[:2])]
        # A Dockerfile, say, can be out of date and contradict the rest.
        fits = int(exact[1].split(".")[1]) in fitting
        versions = list(dict.fromkeys([*exact, *versions] if fits else [*versions, *exact]))
    return versions


# --------------------------------------------------------- what the code uses

# Modules that were in the standard library until a later Python dropped them.
_FORMER_STDLIB = {
    "aifc", "asynchat", "asyncore", "audioop", "cgi", "cgitb", "chunk", "crypt", "distutils", "imghdr", "imp",
    "lib2to3", "mailcap", "msilib", "nis", "nntplib", "ossaudiodev", "pipes", "smtpd", "sndhdr", "spwd", "sunau",
    "telnetlib", "tomllib", "uu", "xdrlib", "zoneinfo",
}  # fmt: skip
_STDLIB = set(sys.stdlib_module_names) | _FORMER_STDLIB | {"__future__", "__main__"}

# Namespaces that many packages share: the first part does not identify the package.
SHARED_NAMESPACES = {name.partition(".")[0] for name in KNOWN_PACKAGES if "." in name}

# Names that need a package their own library does not install.
_IMPLIED_MODULES = {
    ("fastapi", "File"): "python_multipart",
    ("fastapi", "Form"): "python_multipart",
    ("fastapi", "UploadFile"): "python_multipart",
    ("fastapi.security", "OAuth2PasswordRequestForm"): "python_multipart",
    ("fastapi.templating", "Jinja2Templates"): "jinja2",
    ("pydantic", "EmailStr"): "email_validator",
    ("starlette.templating", "Jinja2Templates"): "jinja2",
}

# Settings whose strings name modules that Django imports.
_MODULE_LISTS = re.compile(r"\w*APPS|MIDDLEWARE(_CLASSES)?|AUTHENTICATION_BACKENDS")
_DOTTED_NAME = re.compile(r"[A-Za-z_]\w*(\.[A-Za-z_]\w*)+")

# The driver behind a database or queue address, and behind a Django engine.
_URL_DRIVERS = (
    (re.compile(r"postgres(ql)?(\+psycopg2)?://"), "psycopg2"),
    (re.compile(r"postgresql\+psycopg://"), "psycopg"),
    (re.compile(r"postgresql\+asyncpg://"), "asyncpg"),
    (re.compile(r"mysql(\+mysqldb)?://"), "MySQLdb"),
    (re.compile(r"mysql\+pymysql://"), "pymysql"),
    (re.compile(r"mysql\+aiomysql://"), "aiomysql"),
    (re.compile(r"sqlite\+aiosqlite://"), "aiosqlite"),
    (re.compile(r"rediss?://"), "redis"),
)
_ENGINE_DRIVERS = (
    (re.compile(r"django\.(db|contrib\.gis\.db)\.backends\.(postgresql(_psycopg2)?|postgis)"), "psycopg2"),
    (re.compile(r"django\.(db|contrib\.gis\.db)\.backends\.mysql"), "MySQLdb"),
    (re.compile(r"django\.core\.cache\.backends\.redis\..+"), "redis"),
)
# Either one serves the same database.
_ALTERNATIVE_DRIVERS = (("psycopg2", "psycopg"), ("MySQLdb", "pymysql"))


@dataclass
class CodeNeeds:
    """Modules from outside the project and the standard library that its code uses."""

    modules: Set[str] = field(default_factory=set)
    # The newest Django release named in files that Django generated.
    django_version: str = ""


class _ModuleCollector(ast.NodeVisitor):
    """Names of the modules one file needs, leaving out imports it can do without."""

    def __init__(self, is_settings: bool) -> None:
        self.modules: Set[str] = set()
        self._is_settings = is_settings

    def visit_Import(self, node: ast.Import) -> None:
        self.modules.update(alias.name for alias in node.names)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        if node.level or not node.module:
            return
        for alias in node.names:
            implied = _IMPLIED_MODULES.get((node.module, alias.name))
            if implied:
                self.modules.add(implied)
        if node.module.partition(".")[0] in SHARED_NAMESPACES:
            self.modules.update(f"{node.module}.{alias.name}" for alias in node.names)
        else:
            self.modules.add(node.module)

    def visit_Try(self, node: ast.Try) -> None:
        optional = any(_catches_import_error(handler) for handler in node.handlers)
        if optional:
            # `except ImportError` that carries on: the import is a nicety, or
            # one of two ways to get the same thing. Loading the app will tell.
            for statement in [*node.orelse, *node.finalbody]:
                self.visit(statement)
        else:
            self.generic_visit(node)

    def visit_If(self, node: ast.If) -> None:
        test = node.test.attr if isinstance(node.test, ast.Attribute) else getattr(node.test, "id", "")
        for statement in node.orelse if test == "TYPE_CHECKING" else [node.test, *node.body, *node.orelse]:
            self.visit(statement)

    def visit_Assign(self, node: ast.Assign) -> None:
        self._visit_assignment(node.targets, node.value)

    def visit_AugAssign(self, node: ast.AugAssign) -> None:
        self._visit_assignment([node.target], node.value)

    def visit_AnnAssign(self, node: ast.AnnAssign) -> None:
        self.visit(node.annotation)
        if node.value is not None:
            self._visit_assignment([node.target], node.value)

    def _visit_assignment(self, targets: Sequence[ast.expr], value: ast.expr) -> None:
        if any(isinstance(target, ast.Name) and _MODULE_LISTS.fullmatch(target.id) for target in targets):
            for child in ast.walk(value):
                if isinstance(child, ast.Constant) and isinstance(child.value, str):
                    if re.fullmatch(r"[A-Za-z_]\w*(\.\w+)*", child.value):
                        self.modules.add(child.value)
        self.visit(value)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if node.attr == "ImageField":
            self.modules.add("PIL")
        self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        if not isinstance(node.value, str) or len(node.value) > 500:
            return
        for pattern, module in _URL_DRIVERS:
            if pattern.match(node.value):
                self.modules.add(module)
        if self._is_settings and _DOTTED_NAME.fullmatch(node.value):
            for pattern, module in _ENGINE_DRIVERS:
                if pattern.fullmatch(node.value):
                    self.modules.add(module)
            if known_requirement(node.value):
                self.modules.add(node.value)


def _catches_import_error(handler: ast.ExceptHandler) -> bool:
    names = {getattr(node, "id", "") for node in ast.walk(handler.type)} if handler.type else {"Exception"}
    if not names & {"ImportError", "ModuleNotFoundError", "Exception", "BaseException"}:
        return False
    # manage.py catches ImportError to explain it, then raises: that import is needed.
    return not any(isinstance(node, ast.Raise) for node in ast.walk(handler))


def _module_locations(directories: Sequence[Path]) -> List[Path]:
    """Folders the project's own modules are imported from."""
    found: List[Path] = []
    for directory in directories:
        for candidate in (directory, directory / "apps", directory / "src"):
            if candidate.is_dir() and candidate not in found:
                found.append(candidate)
    return found


def _holds_module(location: Path, name: str) -> bool:
    if (location / f"{name}.py").is_file():
        return True
    # A folder counts only with Python in it: collectstatic leaves folders such
    # as staticfiles/rest_framework that are named after a package.
    folder = location / name
    return folder.is_dir() and next(folder.rglob("*.py"), None) is not None


def source_files(root: Path) -> List[Path]:
    """The project's Python files, without tests, generated folders and environments."""
    return _iter_python_files(root)


def is_external_module(name: str, directories: Sequence[Path], root: Path) -> bool:
    """Whether a top-level module comes from neither Python nor the project itself."""
    if name in _STDLIB and name not in KNOWN_PACKAGES:
        return False
    if any(_holds_module(location, name) for location in _module_locations(directories)):
        return False
    if known_requirement(name) or name in SHARED_NAMESPACES:
        return True
    return not any(name in (path.stem, path.parent.name) for path in source_files(root))


def scan_code(directories: Sequence[Path], root: Path, database: str = "none") -> CodeNeeds:
    """Find what the project's code uses. `database` is the type chosen in DJAMP PRO."""
    files = source_files(root)
    collected: Set[str] = set()
    generated: Set[Version] = set()
    for path in files:
        if path.name.startswith("test_") or path.name in ("tests.py", "conftest.py", "setup.py"):
            continue
        source = _read_text(path)
        is_settings = "INSTALLED_APPS" in source or path.stem.startswith("settings")
        try:
            tree = ast.parse(source)
        except (SyntaxError, ValueError, RecursionError):
            continue
        collector = _ModuleCollector(is_settings)
        collector.visit(tree)
        collected |= collector.modules
        if is_settings:
            generated |= _generated_versions(source)
    for migrations in {path.parent / "migrations" for path in files}:
        for path in sorted(migrations.glob("0*.py"))[-3:]:
            generated |= _generated_versions(_read_text(path))

    if any(name.partition(".")[0] == "django" for name in collected) or generated:
        collected |= {"psycopg2"} if database == "postgres" else {"MySQLdb"} if database == "mysql" else set()

    locations = _module_locations(directories)
    nested = {path.stem for path in files} | {path.parent.name for path in files}
    packages = {path.parent.name for path in files if path.name == "__init__.py"}
    modules: Set[str] = set()
    for name in collected:
        top = name.partition(".")[0]
        if top in _STDLIB or any(_holds_module(location, top) for location in locations):
            continue
        if known_requirement(name):
            # The project may import its own folder of that name through a changed
            # sys.path. Loading the app will tell.
            if top not in packages:
                modules.add(name if top in SHARED_NAMESPACES else top)
        elif top not in nested:
            modules.add(top)
    for usual, other in _ALTERNATIVE_DRIVERS:
        if other in modules:
            modules.discard(usual)
    return CodeNeeds(modules=modules, django_version=str(max(generated)) if generated else "")


def _generated_versions(source: str) -> Set[Version]:
    """Django notes its version at the top of the settings and migrations it writes."""
    pattern = r"(?:Generated by Django|startproject' using Django) (\d+\.\d+(?:\.\d+)?)"
    return {Version(text) for text in re.findall(pattern, source[:600])}


# ------------------------------------------------ an environment's packages


@dataclass
class InstalledPackages:
    """The Python packages in an existing environment, read from its files."""

    site: Path
    python: str
    versions: Dict[str, str] = field(default_factory=dict)
    # Which package a top-level module comes from.
    providers: Dict[str, str] = field(default_factory=dict)
    # Packages installed from a folder or repository instead of an index. A package
    # of the same name on PyPI would be someone else's.
    foreign: Set[str] = field(default_factory=set)

    def has(self, module: str) -> bool:
        if module in self.providers:
            return True
        path = self.site.joinpath(*module.split("."))
        return path.is_dir() or next(path.parent.glob(f"{path.name}.*"), None) is not None

    def counterpart(self, module: str) -> str:
        """The module itself, or the other driver for the same database when that is the one installed."""
        for drivers in _ALTERNATIVE_DRIVERS:
            if module in drivers and not self.has(module):
                return next((driver for driver in drivers if self.has(driver)), module)
        return module

    def compiled(self) -> Set[str]:
        """Packages that contain machine code, which only a prebuilt copy or a compiler can provide."""
        found: Set[str] = set()
        for pattern in ("*.so", "*.dylib", "*.pyd"):
            for path in self.site.rglob(pattern):
                package = self.providers.get(path.relative_to(self.site).parts[0].split(".")[0])
                if package:
                    found.add(package)
        return found


def site_packages(prefix: Path) -> Optional[Path]:
    """The folder that holds an environment's packages, or None when there is no environment."""
    site = next(iter(sorted(prefix.glob("lib/python3*/site-packages"))), prefix / "Lib" / "site-packages")
    return site if site.is_dir() else None


def read_installed_packages(prefix: Path) -> Optional[InstalledPackages]:
    """Read the environment at `prefix`, or return None when there is none."""
    site = site_packages(prefix)
    if not site:
        return None
    installed = InstalledPackages(site=site, python=site.parent.name.removeprefix("python"))
    for distribution in importlib.metadata.distributions(path=[str(site)]):
        try:
            name = canonicalize_name(distribution.metadata["Name"])
            installed.versions.setdefault(name, distribution.version)
            # conda notes the folder it built a package in; those are ordinary packages.
            by_conda = (distribution.read_text("INSTALLER") or "").strip() == "conda"
            if distribution.read_text("direct_url.json") and not by_conda:
                installed.foreign.add(name)
            listed = (distribution.read_text("top_level.txt") or "").split()
            if not listed:
                files = (str(path) for path in distribution.files or [])
                listed = [path.split("/")[0].split(".")[0] for path in files if not path.startswith("..")]
            # Old conda packages list no files at all.
            for module in {*listed, name.replace("-", "_")}:
                if module and not module.endswith("-info") and (listed or installed.has(module)):
                    installed.providers.setdefault(module, name)
        except (KeyError, OSError, TypeError, ValueError):
            continue
    return installed
