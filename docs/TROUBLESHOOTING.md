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

On macOS, install the DJAMP Helper from **Settings → DJAMP Helper** (see [`INSTALL_MACOS.md`](INSTALL_MACOS.md#install-the-djamp-helper)). DJAMP PRO then updates the file without further prompts. Elsewhere, use an elevated run for host/trust operations.

## 3) HTTPS cert trusted issues

- Ensure root CA exists under app data cert directory.
- Install it again with **Settings → Root Certificate → Install Root CA**.
- Restart browser after trust changes.
- Public-domain overrides may still fail due HSTS/policy.
- **A Python program refuses a site with "Missing Authority Key Identifier"**: Python 3.13 and later check certificates more strictly, and the site's certificate was issued by DJAMP PRO 1.2.13 or older. Update DJAMP PRO and start the project again, which issues a new certificate. The root CA stays the same, so nothing has to be trusted again.

## 4) Caddy start/reload errors

- **"Caddy, the web proxy, could not be downloaded"**: DJAMP PRO downloads Caddy from GitHub when it starts the first project. Check the internet connection and start the project again. Or install Caddy with `brew install caddy`; DJAMP PRO then uses that one.
- Confirm ports are available (80/443 by default).
- Check proxy logs under app data `logs/proxy`.

## 5) Database service won't start

Click **Databases** in the sidebar and select it. The page says what is wrong. The usual causes:

- **Not installed**: press **Install**; see [Local services](SERVICES.md#where-the-programs-come-from).
- **"Port ... is taken"**: the message names the program that uses it. DJAMP PRO does not stop programs it did not start. Quit it yourself, then try again.
- **"... is installed, but it doesn't run"**: Homebrew programs can break when a library they use was upgraded or removed. Reinstall the program with the command shown, for example `brew reinstall mysql@8.4`.
- **"PostgreSQL 14 is no longer installed"**: this version created your databases, and no other one can open them. Install it again, or choose another version, which starts without databases.
- **"The data folder isn't empty"**: `services/postgres` or `services/mysql` contains files that are not a database. Move them somewhere else.

Its **Log** tab shows the end of its log. The full log is in `logs/database/` in the app data folder, for example `postgres.log`.

When the database runs but a project still cannot use it, the project's page says why:

- **"The project's .env file names a MySQL server ..., which doesn't answer"**: the project uses a server of its own. Start that one, or use the one that DJAMP PRO runs, see [Your own MySQL or Redis](SERVICES.md#your-own-mysql-or-redis).
- **"MySQL is running, but DJAMP PRO couldn't prepare this project's database there"**: the `.env` asks for a name that DJAMP PRO cannot create, or it has a password for `root`, who has none in DJAMP PRO's MySQL. The details say which.
- **`mysqlclient` could not be installed**: this package is compiled on your Mac, which needs Apple's Command Line Tools. Run `xcode-select --install`, then start the project again.

## 6) Runtime mode issues

- `uv` mode: install `uv` (`brew install uv`). The project's log says which packages were installed and why a build failed.
- A module is reported as not installed: DJAMP PRO does not know which package provides it. Add the package to the project's own list of packages (with `uv add` if that is a `uv.lock`), or to a new `requirements.txt` if it has none, and start again. See [Python environments](PYTHON_ENVIRONMENTS.md).
- The environment is broken: stop the project, delete its `.venv` folder, and start it again.
- `conda` mode: ensure `conda` is installed and env name is valid, or click **Switch to uv** on the project's **Python** tab.
- "Not in `PATH`" although it works in your terminal: the released app does not use your shell's `PATH`. See [Where the app looks for tools](INSTALL_MACOS.md#where-the-app-looks-for-tools).
- `system/custom` mode: verify interpreter path/command manually.

## 7) VS Code launch fails

- Ensure `code` command is installed in shell PATH.
- UI fallback opens project folder with OS default opener.

## 8) Validation quick checks

```bash
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop run test
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
python3 -m compileall -q services/controller/djamp_controller
```
