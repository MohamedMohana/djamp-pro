# DJAMP PRO Build Guide

## Prerequisites

- Node.js 20.19+
- Rust stable toolchain
- Python 3.10+
- OpenSSL available in `PATH`

## Install dependencies

```bash
cd apps/desktop
npm install

cd ../../services/controller
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

## Development

Run desktop app (auto-starts controller sidecar):

```bash
cd <path-to-djamp-pro-repo>
npm run dev
```

In development the app runs the controller straight from `services/controller`, using `services/controller/.venv` when it exists.

## Build web assets

```bash
npm --prefix apps/desktop run build
```

## Build desktop bundle

```bash
npm --prefix apps/desktop run tauri:build
```

This does two things:

1. **Freezes the controller.** `scripts/build-controller.sh` uses PyInstaller to turn `services/controller` into a self-contained program under `services/controller/dist/djamp-controller/` (an executable plus the Python runtime and dependencies it needs). It creates its own virtualenv from `services/controller/requirements-build.txt`. It needs Python 3.10+ and picks the first suitable `python3` on `PATH`; set `DJAMP_BUILD_PYTHON` to choose one.
2. **Builds and bundles the app.** The frozen controller is copied to `Contents/Resources/controller/` inside `DJAMP PRO.app` (`bundle.macOS.files` in `apps/desktop/src-tauri/tauri.conf.json`). A packaged app starts that copy, so it needs neither Python nor the source tree on the machine it runs on.

Output is generated under:

- `apps/desktop/src-tauri/target/release/bundle/`

Packaging is supported on macOS (Apple Silicon). Running `tauri build` directly skips step 1 and fails if no frozen controller is present.

## Check a bundle

```bash
scripts/smoke-test-app.sh "apps/desktop/src-tauri/target/release/bundle/dmg/<name>.dmg"
```

The script copies the app out of the disk image into a temporary directory, launches it with a temporary data directory (`DJAMP_HOME`), and passes when `http://127.0.0.1:8765/health` reports the app's version from the controller inside that app, and the controller exits once the app is gone. Quit any running DJAMP PRO first: the test needs port 8765, and it refuses to run while the DJAMP Helper is active.

```bash
scripts/check-caddy-download.sh
```

This one starts the frozen controller as on a Mac that has never run DJAMP PRO, lets it download Caddy (about 17 MB), and opens a project's address through it. Everything it downloads is deleted at the end. The release workflow runs it too.

## Releases

`.github/workflows/release.yml` builds the bundle on a `v*` tag, runs the check above, and only then publishes the `.dmg` and `SHA256SUMS.txt`. A build whose app cannot start its controller, or whose version does not match the tag, fails before anything is published.

To dry-run a release without publishing, start the workflow manually (`workflow_dispatch`) on the branch you want to test. It builds and checks the bundle and uploads it as a workflow artifact.

## Validation checks

```bash
npm --prefix apps/desktop run typecheck
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo check --manifest-path services/priv-helper/Cargo.toml
services/controller/.venv/bin/python -m pytest services/controller/tests -q
```

## Notes

- Release builds are **not signed with an Apple Developer ID and not notarized**; neither step is automated yet. The app's main executable carries only the ad-hoc signature the linker adds, and the bundle as a whole is unsigned, so macOS blocks a downloaded copy on first launch (see [`INSTALL_MACOS.md`](INSTALL_MACOS.md)).
- The frozen controller adds a few dozen native libraries under `Contents/Resources/controller/`, each ad-hoc signed by PyInstaller. When Developer ID signing is added, every one of them has to be signed before the app is, or notarization will reject the bundle.
- Caddy, PostgreSQL, MySQL, and Redis are not bundled. DJAMP PRO downloads Caddy on first use when none is installed; the database servers come from the machine.
