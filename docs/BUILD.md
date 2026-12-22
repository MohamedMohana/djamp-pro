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

This does three things:

1. **Freezes the controller.** `scripts/build-controller.sh` uses PyInstaller to turn `services/controller` into a self-contained program under `services/controller/dist/djamp-controller/` (an executable plus the Python runtime and dependencies it needs). It creates its own virtualenv from `services/controller/requirements-build.txt`. It needs Python 3.10+ and picks the first suitable `python3` on `PATH`; set `DJAMP_BUILD_PYTHON` to choose one.
2. **Builds the privileged helper.** `scripts/build-helper.sh` compiles `services/priv-helper` in release mode into `services/priv-helper/dist/djamp-priv-helper`, and prints the crate versions it was built from and its SHA-256.
3. **Builds and bundles the app.** The frozen controller is copied to `Contents/Resources/controller/` and the helper to `Contents/Resources/helper/` inside `DJAMP PRO.app` (`bundle.macOS.files` in `apps/desktop/src-tauri/tauri.conf.json`). A packaged app starts that controller and installs that helper, so it needs no Python, Rust, or source tree on the machine it runs on.

The controller finds the helper relative to its own executable. There is no setting for it on purpose: **Install Helper** puts that file in place as `root`, so nothing outside the app may choose it. With the app running, `curl -s http://127.0.0.1:8765/api/helper/status` shows the file it would install as `bundledHelperPath`. A controller that runs from a checkout builds the helper with `cargo` instead and reports `null`.

Output is generated under:

- `apps/desktop/src-tauri/target/release/bundle/`

Packaging is supported on macOS (Apple Silicon). Running `tauri build` directly skips steps 1 and 2 and fails if the frozen controller or the helper is missing.

## Check a bundle

```bash
scripts/smoke-test-app.sh "apps/desktop/src-tauri/target/release/bundle/dmg/<name>.dmg"
```

The script copies the app out of the disk image into a temporary directory, launches it with a temporary data directory (`DJAMP_HOME`), and passes when `http://127.0.0.1:8765/health` reports the app's version from the controller inside that app, the app contains a DJAMP Helper for the same architecture that this controller would install, and the controller exits once the app is gone. It inspects the helper but never runs or installs it. Quit any running DJAMP PRO first: the test needs port 8765, and it refuses to run while the DJAMP Helper is active.

```bash
scripts/check-caddy-download.sh
```

This one starts the frozen controller as on a Mac that has never run DJAMP PRO, lets it download Caddy (about 17 MB), and opens a project's address through it. Everything it downloads is deleted at the end. The release workflow runs it too.

## Releases

`.github/workflows/release.yml` builds the bundle on a `v*` tag, runs the check above, and only then publishes the `.dmg` and `SHA256SUMS.txt`. A build whose app cannot start its controller, has no helper to install, or does not match the tag's version fails before anything is published.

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
- The frozen controller adds a few dozen native libraries under `Contents/Resources/controller/`, each ad-hoc signed by PyInstaller. The helper in `Contents/Resources/helper/` carries the linker's ad-hoc signature. When Developer ID signing is added, every one of them and the helper have to be signed before the app is, or notarization will reject the bundle.
- Caddy, PostgreSQL, MySQL, and Redis are not bundled. DJAMP PRO downloads Caddy on first use when none is installed; the database servers come from the machine.
