# DJAMP PRO FAQ

## Is DJAMP PRO Docker-based?

MVP is non-Docker by design. It manages local runtimes/services directly.

## Which databases can DJAMP PRO run?

PostgreSQL (with pgvector), MySQL, Redis, Qdrant, Chroma, and OpenSearch. The app installs them with Homebrew when you ask for it. They run on their own ports with their own data, next to any database you already have. See [Local services](SERVICES.md).

## Can I run multiple Django projects at once?

Yes. Each project has its own app port and domain mapping.

## Does DJAMP PRO support conda projects?

Yes. Runtime adapters support `uv` default plus `conda` and system/custom interpreters.

A conda project can also move to `uv`: click **Switch to uv** on its **Python** tab. The next start builds a `uv` environment with the packages the project lists or, if it has no such list, with the versions the conda environment has. The conda environment is not changed, so you can go back. See [Moving a project from conda to uv](PYTHON_ENVIRONMENTS.md#moving-a-project-from-conda-to-uv).

## My project has no `requirements.txt`. Does it still run?

Yes. DJAMP PRO reads what your code uses and installs that. See [Python environments](PYTHON_ENVIRONMENTS.md).

## Can I override public domains like `google.com` locally?

Yes, via domain override mode. This is local-only and potentially dangerous.

- Use explicit confirmation.
- Keep rollback available.
- Some domains can still fail due browser HSTS/policy behavior.

## Where is config stored?

OS app-data directory:

- macOS: `~/Library/Application Support/DJAMP PRO/`
- Windows: `%APPDATA%/DJAMP PRO/`

## Why does HTTPS still show warnings sometimes?

Possible causes:

- root CA not trusted yet
- browser cache/HSTS
- policy restrictions for specific public domains

## Does it work without Caddy installed?

Projects can still run directly on their Django port. Domain/HTTPS proxying requires Caddy.

## Is this for production hosting?

No. DJAMP PRO is intended for local development only.
