# DJAMP PRO Troubleshooting

## 1) App opens but project actions fail

- Check sidecar health:

```bash
curl -sS http://127.0.0.1:8765/health
```

- If unhealthy when running from source, ensure controller deps are installed in:
  - `services/controller/.venv`
- The released app carries its own controller in `DJAMP PRO.app/Contents/Resources/controller/` and needs no Python. If it is unhealthy, quit the app, make sure nothing else is using port 8765 (`lsof -nP -iTCP:8765 -sTCP:LISTEN`), and open it again.

## 2) "Permission denied" updating hosts file

Expected when app is not elevated.

- macOS hosts path: `/etc/hosts`
- Windows hosts path: `C:\Windows\System32\drivers\etc\hosts`

On macOS, install the DJAMP Helper from **Settings** (see [`INSTALL_MACOS.md`](INSTALL_MACOS.md#install-the-djamp-helper)). DJAMP PRO then updates the file without further prompts. Elsewhere, use an elevated run for host/trust operations.

## 3) HTTPS cert trusted issues

- Ensure root CA exists under app data cert directory.
- Re-run CA install action from settings.
- Restart browser after trust changes.
- Public-domain overrides may still fail due HSTS/policy.

## 4) Caddy start/reload errors

- Ensure `caddy` exists in `PATH` or bundled binary location.
- Confirm ports are available (80/443 by default).
- Check proxy logs under app data `logs/proxy`.

## 5) Database service won’t start

- Ensure binaries exist in `PATH`:
  - `postgres`
  - `mysqld`
  - `redis-server`
- Review logs under app data `logs/database`.

## 6) Runtime mode issues

- `uv` mode: install `uv` (`brew install uv`). The project's log says which packages were installed and why a build failed.
- A module is reported as not installed: DJAMP PRO does not know which package provides it. Add the package to `requirements.txt` and start again. See [Python environments](PYTHON_ENVIRONMENTS.md).
- The environment is broken: stop the project, delete its `.venv` folder, and start it again.
- `conda` mode: ensure `conda` is installed and env name is valid.
- "Not in `PATH`" although it works in your terminal: the released app does not use your shell's `PATH`. See [Where the app looks for tools](INSTALL_MACOS.md#where-the-app-looks-for-tools).
- `system/custom` mode: verify interpreter path/command manually.

## 7) VS Code launch fails

- Ensure `code` command is installed in shell PATH.
- UI fallback opens project folder with OS default opener.

## 8) Validation quick checks

```bash
npm --prefix apps/desktop run typecheck
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
python3 -m compileall -q services/controller/djamp_controller
```
