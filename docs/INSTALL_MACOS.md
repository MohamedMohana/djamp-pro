# DJAMP PRO macOS Installation

There are two ways to run DJAMP PRO on macOS: install the released app, or run it from source.

## Install the released app

### Requirements

- macOS 13+ on Apple Silicon

That is all the app itself needs. It ships with its own controller (the local service on `127.0.0.1:8765`), so Python, Node.js, and Rust are **not** required to start it.

To run your projects you need a Python runtime for them, chosen per project:

- [`uv`](https://github.com/astral-sh/uv) (recommended; DJAMP PRO creates and fills the project's virtualenv with it),
- `conda`, or
- an interpreter you already have (system or custom path).

Optional, depending on what you use: databases such as PostgreSQL, which the app installs with [Homebrew](https://brew.sh) when you ask for it (see [Local services](SERVICES.md)), and the `code` command for VS Code.

#### Where the app looks for tools

An app opened from Finder, the Dock, or Spotlight does not get the `PATH` your shell profile sets up, only macOS's own directories, and DJAMP PRO does not read your profile. It looks for `uv`, `conda`, `caddy`, and the database tools in this order:

1. The `PATH` it was started with.
2. `/usr/local/bin` and `/opt/homebrew/bin`.
3. For `uv`, where its own installer puts it: `~/.local/bin`, or `~/.cargo/bin` for versions before 0.5.
4. For `conda`, the default install folders: `miniconda3`, `anaconda3`, or `miniforge3` in your home folder, and `miniconda3` or `anaconda3` in `~/opt` or `/opt`.

It uses a tool only if the tool itself, not just a link to it, is in your home folder, `/opt`, `/usr/local/bin`, or one of macOS's own directories. The `psql` inside Postgres.app, for example, is not used.

Homebrew does not link every formula into `/opt/homebrew/bin`. For PostgreSQL, MySQL, and Redis that does not matter, because DJAMP PRO looks for them in Homebrew's own folders first.

When the app is opened this way, your projects get `~/.local/bin`, `~/.cargo/bin`, Homebrew's directories, and `/usr/local/bin` on their `PATH`, in that order and ahead of macOS's own. The **System** runtime starts a project with the first `python3` in these directories, and with Apple's only if they have none.

A directory that only your shell profile adds is not seen, for example one that belongs to `pyenv` or `nvm`. If you need one, quit the app and start it from a terminal, which passes the terminal's `PATH` on:

```bash
open -a "DJAMP PRO"
```

To have a single tool found every time, link it into `/usr/local/bin` instead.

### Download and verify

1. Download the `.dmg` and `SHA256SUMS.txt` from the [latest release](https://github.com/MohamedMohana/djamp-pro/releases/latest).
2. Verify the download from the folder that holds both files:

   ```bash
   shasum -a 256 -c SHA256SUMS.txt
   ```

3. Open the `.dmg` and drag DJAMP PRO to Applications.

### First launch

Release builds are **not signed with an Apple Developer ID and not notarized**. macOS therefore blocks a downloaded copy the first time you open it, either with a message that it cannot be verified or with a message that the app is damaged.

Once the checksum above has verified, tell macOS that you trust this copy by removing the download quarantine flag, then open the app normally:

```bash
xattr -dr com.apple.quarantine "/Applications/DJAMP PRO.app"
```

If you would rather not do that, run DJAMP PRO from source instead (below).

### Known limitation: the DJAMP Helper

**Settings → Install Helper** builds the helper from source with the Rust toolchain, so it does not work in the released app yet. Without the helper, DJAMP PRO cannot update `/etc/hosts` or serve on ports 80 and 443. Until that is fixed, either run from source, or add your project domains to `/etc/hosts` yourself and open projects on the proxy port (`https://<your-domain>:8443`).

## Install from source

### Prerequisites

- macOS 13+
- Node.js 20.19+
- npm
- Python 3.10+
- Rust stable

```bash
git clone https://github.com/MohamedMohana/djamp-pro.git
cd djamp-pro
npm install
npm --prefix apps/desktop install
python3 -m venv services/controller/.venv
services/controller/.venv/bin/python -m pip install -r services/controller/requirements.txt
npm run dev
```

When run this way the app starts the controller from `services/controller` with that virtualenv.

## Verify app health

With the app open (either install):

```bash
curl -s http://127.0.0.1:8765/health
```

Expected response, where `version` is the app's version:

```json
{"status":"healthy","version":"<version>"}
```
