# DJAMP PRO macOS Installation

There are two ways to run DJAMP PRO on macOS: install the released app, or run it from source.

## Install the released app

### Requirements

- macOS 13+ on Apple Silicon

That is all the app itself needs. It ships with its own controller (the local service on `127.0.0.1:8765`) and the DJAMP Helper, so Python, Node.js, and Rust are **not** required.

To run your projects you need a Python runtime for them, chosen per project:

- [`uv`](https://github.com/astral-sh/uv) (recommended; DJAMP PRO creates and fills the project's virtualenv with it),
- `conda`, or
- an interpreter you already have (system or custom path).

Optional, depending on what you use: PostgreSQL client tools (`psql`, `pg_isready`) and the `code` command for VS Code.

#### Where the app looks for tools

An app opened from Finder does not get the `PATH` your shell profile sets up. DJAMP PRO looks for `uv`, `conda`, `caddy`, and the database tools on the `PATH` it was started with and in `/opt/homebrew/bin` and `/usr/local/bin`. Tools installed with Homebrew are found. A tool that lives only in a directory your shell adds to `PATH` is not: the standalone `uv` installer, for example, puts `uv` in `~/.local/bin`. Install such a tool with Homebrew, or link it into `/usr/local/bin`.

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

### Install the DJAMP Helper

DJAMP PRO runs without administrator rights. To update `/etc/hosts` and serve projects on ports 80 and 443 it uses a small background service, the DJAMP Helper, which you install once. Do this from an administrator account: the helper only accepts requests from administrators.

1. In DJAMP PRO, open **Settings** and choose **Install Helper**.
2. Enter your password when macOS asks for it.

The app contains the helper, so nothing is downloaded or compiled. Releases up to v1.2.11 do not contain it and cannot install it.

The install adds two files, both owned by `root`:

- `/Library/PrivilegedHelperTools/com.djamp.pro.helperd` is the helper, copied from `Contents/Resources/helper/djamp-priv-helper` inside the app.
- `/Library/LaunchDaemons/com.djamp.pro.helperd.plist` tells macOS to keep the helper running, as `root`, from startup.

To confirm that the installed helper is the one from your app, compare their checksums. Both lines must show the same value:

```bash
shasum -a 256 "/Applications/DJAMP PRO.app/Contents/Resources/helper/djamp-priv-helper" /Library/PrivilegedHelperTools/com.djamp.pro.helperd
```

Updating the app does not update an installed helper. To switch to the helper of a new version, choose **Uninstall Helper** and then **Install Helper**. Before you delete the app, uninstall the helper too (see [`UNINSTALL.md`](UNINSTALL.md)).

If you would rather not install it, add your project domains to `/etc/hosts` yourself and open projects on the proxy port (`https://<your-domain>:8443`).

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

When run this way the app starts the controller from `services/controller` with that virtualenv, and **Install Helper** first builds the helper from `services/priv-helper`, which needs `cargo`.

If your `cargo` comes from `rustup`, that build currently fails with "Executable is not permitted: rustup". Until this is fixed, start the app with the toolchain's own directory first on `PATH`:

```bash
PATH="$(dirname "$(rustup which cargo)"):$PATH" npm run dev
```

## Verify app health

With the app open (either install):

```bash
curl -s http://127.0.0.1:8765/health
```

Expected response, where `version` is the app's version:

```json
{"status":"healthy","version":"<version>"}
```
