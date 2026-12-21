# -*- mode: python ; coding: utf-8 -*-
#
# PyInstaller spec for the controller that ships inside the desktop app.
#
# The release build freezes run_service.py into a self-contained directory
# (an executable plus its `_internal` runtime) so the packaged app needs no
# Python on the user's machine. Build it with scripts/build-controller.sh; the
# desktop bundle picks the result up from services/controller/dist/.
#
# One-directory mode is deliberate. One-file mode unpacks the whole runtime to
# a temporary directory on every launch and runs the controller as a child of
# an unpacking stub, which slows startup, leaves the unpacked copy behind when
# the stub is killed, and changes which process the desktop app signals.

from pathlib import Path

controller_dir = Path(SPECPATH)

a = Analysis(
    [str(controller_dir / "run_service.py")],
    pathex=[str(controller_dir)],
    binaries=[],
    # djamp_controller.main reads its version from the pyproject.toml that sits
    # one level above the package. Shipping the file at the same relative
    # location keeps /health reporting the release version, which the desktop
    # app compares against its own before it trusts a controller.
    datas=[(str(controller_dir / "pyproject.toml"), ".")],
    hiddenimports=[],
    hookspath=[],
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="djamp-controller",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    # The desktop app talks to the controller over stdin (parent watchdog) and
    # signals, so it must stay a plain console program, not a windowed app.
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="djamp-controller",
)
