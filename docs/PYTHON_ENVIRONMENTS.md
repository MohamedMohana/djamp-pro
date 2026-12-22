# Python environments

With the **uv** runtime, which is the default, every project gets an environment of its own in its `.venv` folder. DJAMP PRO works out what the project needs, builds the environment on the first **Start**, and keeps it up to date after that. You need [`uv`](https://github.com/astral-sh/uv) (`brew install uv`); you do not need to install Python or create anything by hand.

## Where the packages come from

DJAMP PRO uses the first of these that your project has:

1. `requirements.txt`
2. `uv.lock`
3. `pyproject.toml`, including Poetry projects (with `poetry.lock`) and the `dev` dependency group
4. `Pipfile` (with `Pipfile.lock`)
5. a `requirements/` folder (`local.txt`, `dev.txt`, `base.txt`, ...) or a file such as `requirements-dev.txt`
6. conda's `environment.yml`

It looks in the project folder first, then beside `manage.py` when that is in a subfolder such as `backend/`. A `requirements.txt` that conda wrote (`conda list --export`, or `pip freeze` inside a conda environment) works too, although `uv` and `pip` reject it.

### When the project declares nothing

The code decides: its imports, `INSTALLED_APPS`, `MIDDLEWARE`, the database engine, and features that need an extra package, such as Pillow for `ImageField`.

If the project ran in a conda environment before, or has an old `venv` folder, DJAMP PRO takes the versions from there. Where PyPI has no prebuilt copy of a version that conda had, it uses the closest newer one. Django never moves to another release series.

Without such an environment it installs current versions, and keeps Django within the major version that generated the project.

### When something is still missing

Before the first start, DJAMP PRO loads the app once. If a package turns out to be missing, for example because `requirements.txt` is out of date, it is installed and the app is loaded again. Add such packages to your project's own list as well, so that other people get them too. After **Start**, the project's page names them, and **Copy Names** copies them for your list, or for [`uv add`](#when-the-list-is-a-uvlock).

DJAMP PRO installs on its own only packages that are on its [list of known packages](../services/controller/djamp_controller/known_packages.py). It never guesses that a module called `billing` is the PyPI package `billing`: anyone can publish a package under such a name. Modules it does not know are named on the project's page after **Start** and in the project's log.

### When the list is a `uv.lock`

DJAMP PRO installs what `uv.lock` says, and only `uv` writes that file. Add packages with `uv add` in its folder, for example `uv add pillow`. That updates `pyproject.toml` and `uv.lock`. If you edit `pyproject.toml` yourself, run `uv lock` there afterwards; until then, **Start** does not know about the change.

If `uv.lock` is in a subfolder such as `backend/`, `uv add` also creates a `.venv` there. DJAMP PRO does not use that one.

## Which Python

In this order:

1. The version your project asks for: `.python-version`, `runtime.txt`, `requires-python`, `Pipfile`, `environment.yml`, or the `Dockerfile`.
2. The version of the conda environment or old `venv` whose packages it takes over, or the next newer one that all of them are available for.
3. A version that suits the project's Django, and for which its packages come prebuilt. That is 3.11 unless something speaks against it.

`uv` downloads that Python when needed. The environment is never built on a conda installation, so it keeps working when you update or remove Anaconda.

## Moving a project from conda to uv

Open the project's **Python** tab and click **Switch to uv**. While the project runs, the button is called **Switch to uv and Restart**. The next start builds the `uv` environment as described above, so the versions of the conda environment are used when the project has no list of its own.

To go back, choose **Conda environment** under **Runs with** on the same tab, then save. DJAMP PRO remembers which conda environment the project used.

## What it does not touch

- Your files. Only the `.venv` folder is added, and it excludes itself from Git.
- Your conda environments. They are read, never changed.
- Packages you installed yourself. If the project already has a `.venv`, it is used and brought in line with what the project declares. Nothing is removed from it.

## After the first start

Later starts take no extra time while nothing has changed. When you edit the list of packages, or your code starts to use a new one, the next **Start** updates the environment. If the list is a `uv.lock`, [change it with `uv`](#when-the-list-is-a-uvlock). **Migrate**, **Collectstatic**, **Tests**, and the shell use the same environment.

The first start of a project with large packages can take a minute or more, because they have to be downloaded and macOS checks each library the first time it is loaded. The project shows as starting for that time, and its log says what is being installed.

To build an environment from scratch, stop the project, delete its `.venv` folder, and start it again.
