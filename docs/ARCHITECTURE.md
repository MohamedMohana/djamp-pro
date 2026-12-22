# DJAMP PRO Architecture

## Overview

DJAMP PRO is built as a desktop host + local sidecar pattern:

```text
React UI (Tauri window)
        |
        | invoke()
        v
Rust Tauri Host (apps/desktop/src-tauri)
        |
        | HTTP (localhost)
        v
Python Controller Sidecar (services/controller)
        |
        +--> Django process supervision
        +--> Domain + cert orchestration
        +--> Caddy config generation/reload
        +--> Local services (PostgreSQL, MySQL, Redis, Qdrant, Chroma, OpenSearch)
        +--> Registry + logs
```

## Components

### 1) Desktop UI (`apps/desktop/src`)

- One window: a toolbar (Start/Stop and the ways to open a project), a sidebar (projects and services), and the settings of the selected project or database in tabs
- Add project flow (recognizes the framework in the chosen folder)
- App settings: proxy, domains, helper, root certificate, theme, language
- `src/state` holds one store for projects, one for databases, and one for the proxy, helper, and root certificate. Each asks the controller again when its last answer is in, so calls never overlap, and turns the answers into the states the window shows
- Calls Tauri commands from `src/services/api.ts`
- In a plain browser (`npm --prefix apps/desktop run dev`), `src/services/mock.ts` stands in for the host. `?mock=` in the address selects states that are hard to reach for real, such as `?mock=start-fails,no-helper`

### 2) Tauri host (`apps/desktop/src-tauri`)

- Starts controller sidecar automatically: the frozen copy inside the app bundle in a packaged app, `services/controller` from the checkout in development
- Exposes all app commands (`commands.rs`)
- Proxies UI calls to sidecar HTTP API
- OS launch helpers (browser/editor/shell)

### 3) Controller sidecar (`services/controller`)

- FastAPI API implementation in `djamp_controller/main.py`
- Persists registry in app data directory
- Manages project runtime adapters:
  - `uv`: `dependencies.py` works out what a project needs, `environments.py` builds its environment
  - `conda`
  - `system/custom`
- Manages cert creation + root CA status/install calls
- Generates managed hosts mappings and Caddy config
- Exposes log retrieval and utility endpoints
- Runs local databases (`djamp_controller/local_services`), see below

### 4) Privileged helper (`services/priv-helper`)

- Rust program that writes the managed block in `/etc/hosts` and forwards ports 80/443 to the proxy ports
- Runs as `root` under launchd (`com.djamp.pro.helperd`) once the user installs it from Settings; the controller talks to it over a UNIX socket
- A packaged app ships it prebuilt in `Contents/Resources/helper/`; a checkout builds it with `cargo` when it is installed
- Installing asks for an administrator password. The approved command contains the SHA-256 of each file, and `root` installs only its own copies, after checking them against those values

## Local services

`djamp_controller/local_services` runs databases that Homebrew installed. What a service is stands in one small module each (`postgres.py`, `mysql.py`, `redis.py`, `qdrant.py`, `chroma.py`, `opensearch.py`): its program, arguments, readiness check, and stop signal. The rest is the same for all of them:

- `programs.py` finds the installed copies in Homebrew's `opt` folders and on `PATH`.
- `folders.py` decides which copy runs on which data folder. PostgreSQL and MySQL data is tied to the version that created it. A new data folder is filled next to its final place and then renamed, so an interrupted first start leaves no half database.
- `manager.py` starts, stops, and watches the servers. They run in their own session and are never killed. A note in `services/.run/` with the process ID and start time lets the next controller take over a server that was left running.
- `homebrew.py` runs `brew install` for a service when the user asks for it. The formulas are fixed in the code. A service that Homebrew does not have brings a recipe along, which goes into a collection (a "tap") that only exists in the user's Homebrew. Downloads go to a temporary folder and are deleted after the install.
- `process_info.py` tells who listens on a port, so that a conflict can name the program.
- `routes.py` is the API: `GET /api/services`, `POST /api/services/start` and `/stop` for all installed services, and `start`, `stop`, `install`, `logs`, and `PATCH` (the version, and whether it starts with the app) for a single one. Starting and stopping answer with the new state, also when it failed; the reason is in `problem` as a code with parameters, for translation.

To add a service, write its module and add it to `catalog.py`.

`project_services.py` connects MySQL and Redis with the projects. From a project's settings and its `.env` it works out which server the project uses. If that is DJAMP PRO's, it starts the server before the project, creates the database and user in MySQL, and gives the project the variables. It never touches another server. PostgreSQL has its own way in `start_project` (`main.py`) and `database.py`.

When the controller quits, it stops the projects first and then signals all databases. The desktop app allows three seconds for that; a database that needs longer finishes on its own.

## Data model

Registry fields are persisted in JSON and include:

- project identity/path
- Django settings module
- domains + aliases + domain mode
- runtime mode/interpreter metadata
- HTTPS/certificate metadata
- database/cache configuration
- environment variable map
- runtime status

The settings also hold which local services start with the app, and the version chosen for each.

## Security model

- Default execution is least-privilege.
- Hosts/trust-store operations require elevation on macOS/Windows.
- Domain mappings are constrained to managed block markers.
- Local certificates are generated from a local root CA only.
- Public-domain override support is local-only and can still be impacted by browser policy/HSTS.
- The controller and the local services listen on `127.0.0.1` only.
- The browsers on this computer can reach `127.0.0.1` on behalf of any website, so the controller refuses requests that come from one (`local_access.py`). It checks the `Host`, `Origin`, and `Sec-Fetch-Site` headers of every request before a route sees it. The desktop app sends none of the last two.
- Caddy's control port (`127.0.0.1:2019`) only answers Caddy's own commands, which the controller uses (`enforce_origin` in the Caddyfile).
- The database admin page runs any SQL, so its address contains a key that only the running controller knows. The app asks for the address with `GET /api/databases/{id}/admin-url`. Opening an address never runs SQL; the form on the page does, with a `POST`.

## Runtime directories

DJAMP PRO stores runtime data under OS app-data conventions:

- macOS: `~/Library/Application Support/DJAMP PRO/`
- Windows: `%APPDATA%/DJAMP PRO/`

Typical contents:

- `registry.json`
- `logs/`
- `certs/`
- `services/` (databases, see [Local services](SERVICES.md))
- `caddy/`

