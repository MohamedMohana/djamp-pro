use once_cell::sync::{Lazy, OnceCell};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::Mutex;
use std::time::Instant;
use tokio::time::{sleep, Duration};

const SIDECAR_BASE: &str = "http://127.0.0.1:8765";
// The controller reads its version from services/controller/pyproject.toml,
// which the release process bumps in lockstep with this crate's Cargo.toml.
const EXPECTED_SIDECAR_VERSION: &str = env!("CARGO_PKG_VERSION");
// Where a packaged app keeps its frozen controller, relative to the app's
// resource directory. scripts/build-controller.sh produces the directory and
// tauri.conf.json (bundle.macOS.files) copies it into the bundle.
const BUNDLED_CONTROLLER_DIR: &str = "controller";
const BUNDLED_CONTROLLER_NAME: &str = if cfg!(target_os = "windows") {
    "djamp-controller.exe"
} else {
    "djamp-controller"
};
// The first start of a freshly installed app is slow: macOS checks every
// binary of the frozen controller the first time it runs. Later starts take
// well under a second, and the wait ends early if the controller exits.
const SIDECAR_STARTUP_TIMEOUT: Duration = Duration::from_secs(30);
// For work that takes as long as the project needs: a first start downloads
// Python and packages, and migrations and tests run the project's own code. If the
// controller goes away, the request fails at once whatever the limit is.
const SLOW_REQUEST_TIMEOUT: Duration = Duration::from_secs(30 * 60);
static SIDECAR_PROCESS: Lazy<Mutex<Option<Child>>> = Lazy::new(|| Mutex::new(None));
static RESOURCE_DIR: OnceCell<Option<PathBuf>> = OnceCell::new();
static HTTP_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .expect("failed to build reqwest client")
});
static HEALTH_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(700))
        .timeout(Duration::from_millis(1200))
        .build()
        .expect("failed to build healthcheck client")
});

/// Records the app's resource directory, where a packaged build keeps its
/// controller. Called once from the Tauri setup hook, before any command runs.
pub fn set_resource_dir(resource_dir: Option<PathBuf>) {
    let _ = RESOURCE_DIR.set(resource_dir);
}

/// How the controller is started.
#[derive(Debug, PartialEq, Eq)]
enum ControllerLaunch {
    /// The frozen controller shipped inside the app bundle. It needs no
    /// Python on the machine.
    Bundled { executable: PathBuf },
    /// `run_service.py` in the checkout this binary was compiled from, run
    /// with the checkout's virtualenv or a Python found on `PATH`.
    SourceTree { repo: PathBuf },
}

/// One way to start the controller; several are tried in order.
#[derive(Debug, PartialEq, Eq)]
struct LaunchCommand {
    program: OsString,
    args: Vec<OsString>,
    workdir: PathBuf,
}

/// The checkout this binary was compiled from, for dev builds only. A release
/// build has no such path compiled in: it would point at the machine that
/// built it, which is how a published app once looked for its controller
/// under a CI runner's home directory.
#[cfg(any(debug_assertions, dev))]
fn compiled_source_root() -> Option<PathBuf> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    // Keep the unresolved path when the checkout has moved, so the error can
    // still say where the controller was expected.
    Some(root.canonicalize().unwrap_or(root))
}

#[cfg(not(any(debug_assertions, dev)))]
fn compiled_source_root() -> Option<PathBuf> {
    None
}

fn bundled_controller_path(resource_dir: &Path) -> PathBuf {
    resource_dir
        .join(BUNDLED_CONTROLLER_DIR)
        .join(BUNDLED_CONTROLLER_NAME)
}

fn source_tree_script(repo: &Path) -> PathBuf {
    repo.join("services/controller/run_service.py")
}

/// Decides where the controller comes from.
///
/// `resource_dir` is the running app's resource directory. `source_root` is
/// the checkout the binary was compiled from and is only passed by dev
/// builds. `prefer_source` is set under `tauri dev`, where the checkout always
/// wins so the app runs the code being edited; any other build uses the
/// controller in its own bundle and falls back to the checkout only when a
/// dev build has no bundled copy.
fn resolve_controller(
    resource_dir: Option<&Path>,
    source_root: Option<&Path>,
    prefer_source: bool,
) -> Result<ControllerLaunch, String> {
    let source = source_root.filter(|repo| source_tree_script(repo).is_file());
    let bundled = resource_dir
        .map(bundled_controller_path)
        .filter(|path| path.is_file());

    if prefer_source {
        if let Some(repo) = source {
            return Ok(ControllerLaunch::SourceTree {
                repo: repo.to_path_buf(),
            });
        }
    }
    if let Some(executable) = bundled {
        return Ok(ControllerLaunch::Bundled { executable });
    }
    if let Some(repo) = source {
        return Ok(ControllerLaunch::SourceTree {
            repo: repo.to_path_buf(),
        });
    }

    let mut looked_in: Vec<String> = Vec::new();
    match resource_dir {
        Some(dir) => looked_in.push(format!(
            "{} in the app bundle",
            bundled_controller_path(dir).display()
        )),
        None => looked_in.push("the app bundle (its resource directory is unknown)".to_string()),
    }
    if let Some(repo) = source_root {
        looked_in.push(format!(
            "{} in the source tree",
            source_tree_script(repo).display()
        ));
    }
    Err(format!(
        "controller not found; looked for {}",
        looked_in.join(" and ")
    ))
}

/// The commands to try, in order, for a resolved controller.
fn launch_commands(launch: &ControllerLaunch) -> Vec<LaunchCommand> {
    match launch {
        ControllerLaunch::Bundled { executable } => {
            // Run from the controller's own directory, as the source-tree
            // launch does, so the two behave alike.
            let workdir = executable
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("."));
            vec![LaunchCommand {
                program: executable.clone().into_os_string(),
                args: Vec::new(),
                workdir,
            }]
        }
        ControllerLaunch::SourceTree { repo } => {
            let script = source_tree_script(repo);
            let workdir = repo.join("services/controller");
            let mut interpreters: Vec<(OsString, Vec<OsString>)> = Vec::new();

            if cfg!(target_os = "windows") {
                let venv_python = repo.join("services/controller/.venv/Scripts/python.exe");
                if venv_python.exists() {
                    interpreters.push((venv_python.into_os_string(), Vec::new()));
                }
                interpreters.push(("py".into(), vec!["-3".into()]));
                interpreters.push(("python".into(), Vec::new()));
                interpreters.push(("python3".into(), Vec::new()));
            } else {
                let venv_python = repo.join("services/controller/.venv/bin/python");
                if venv_python.exists() {
                    interpreters.push((venv_python.into_os_string(), Vec::new()));
                }
                interpreters.push(("python3".into(), Vec::new()));
                interpreters.push(("python".into(), Vec::new()));
            }

            interpreters
                .into_iter()
                .map(|(program, mut args)| {
                    args.push(script.clone().into_os_string());
                    LaunchCommand {
                        program,
                        args,
                        workdir: workdir.clone(),
                    }
                })
                .collect()
        }
    }
}

fn spawn_sidecar() -> Result<(), String> {
    let resource_dir = RESOURCE_DIR.get().cloned().flatten();
    let source_root = compiled_source_root();
    let launch = resolve_controller(
        resource_dir.as_deref(),
        source_root.as_deref(),
        tauri::is_dev(),
    )?;

    let mut last_error = String::new();
    for candidate in launch_commands(&launch) {
        let mut cmd = Command::new(&candidate.program);

        // stdin is a pipe whose write end lives in this process for as long as
        // the Child handle does. If we die without running any exit handler
        // (SIGKILL, crash, `tauri dev` rebuild), the OS closes the pipe and
        // run_service.py's watchdog shuts the controller down, so it never
        // outlives us holding port 8765.
        cmd.args(&candidate.args)
            .current_dir(&candidate.workdir)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .env("PYTHONUNBUFFERED", "1")
            .env("DJAMP_PARENT_WATCHDOG", "1");

        match cmd.spawn() {
            Ok(child) => {
                let mut guard = SIDECAR_PROCESS
                    .lock()
                    .map_err(|_| "failed to lock sidecar state".to_string())?;
                *guard = Some(child);
                return Ok(());
            }
            Err(err) => {
                last_error = format!("{}: {err}", candidate.program.to_string_lossy());
            }
        }
    }

    Err(format!("unable to spawn sidecar ({last_error})"))
}

async fn healthcheck() -> bool {
    sidecar_health_version().await.is_some()
}

/// `None` when nothing healthy answers on the controller port; otherwise the
/// `version` reported by `/health` (`None` inside for builds that predate it).
async fn sidecar_health_version() -> Option<Option<String>> {
    let resp = HEALTH_CLIENT
        .get(format!("{SIDECAR_BASE}/health"))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }

    let version = resp
        .json::<Value>()
        .await
        .ok()
        .and_then(|payload| payload.get("version").and_then(|v| v.as_str()).map(str::to_string));
    Some(version)
}

async fn sidecar_supports_required_routes() -> bool {
    let response = match HEALTH_CLIENT
        .get(format!("{SIDECAR_BASE}/openapi.json"))
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp,
        _ => return false,
    };

    let payload: Value = match response.json().await {
        Ok(value) => value,
        Err(_) => return false,
    };

    let Some(paths) = payload.get("paths").and_then(|v| v.as_object()) else {
        return false;
    };

    paths.contains_key("/api/databases/{project_id}/admin-url")
        && paths.contains_key("/api/databases/{project_id}/admin")
        && paths.contains_key("/api/services")
}

fn kill_stale_sidecar_listener_best_effort(force: bool) {
    if cfg!(target_os = "windows") {
        let ps = "Get-NetTCPConnection -LocalPort 8765 -State Listen | Select-Object -ExpandProperty OwningProcess -Unique";
        let output = match Command::new("powershell")
            .args(["-NoProfile", "-Command", ps])
            .output()
        {
            Ok(out) => out,
            Err(_) => return,
        };

        if !output.status.success() {
            return;
        }

        let pids = String::from_utf8_lossy(&output.stdout);
        for pid in pids.split_whitespace() {
            let _ = Command::new("taskkill").args(["/PID", pid, "/T", "/F"]).status();
        }
        return;
    }

    let output = match Command::new("lsof")
        .args(["-ti", "tcp:8765", "-sTCP:LISTEN"])
        .output()
    {
        Ok(out) => out,
        Err(_) => return,
    };

    if !output.status.success() {
        return;
    }

    let signal = if force { "-KILL" } else { "-TERM" };
    let pids = String::from_utf8_lossy(&output.stdout);
    for pid in pids.split_whitespace() {
        let _ = Command::new("kill").args([signal, pid]).status();
    }
}

/// State of the controller process this app spawned, if any.
enum SidecarChild {
    /// No controller was spawned by this app, or its exit was already seen.
    NotSpawned,
    Running,
    /// It exited since the last check; `None` when the status is unknown.
    Exited(Option<ExitStatus>),
}

fn sidecar_child_state() -> Result<SidecarChild, String> {
    let mut guard = SIDECAR_PROCESS
        .lock()
        .map_err(|_| "failed to lock sidecar state".to_string())?;

    let Some(child) = guard.as_mut() else {
        return Ok(SidecarChild::NotSpawned);
    };

    match child.try_wait() {
        Ok(Some(status)) => {
            *guard = None;
            Ok(SidecarChild::Exited(Some(status)))
        }
        Ok(None) => Ok(SidecarChild::Running),
        Err(_) => {
            *guard = None;
            Ok(SidecarChild::Exited(None))
        }
    }
}

fn sidecar_process_running() -> Result<bool, String> {
    Ok(matches!(sidecar_child_state()?, SidecarChild::Running))
}

async fn request_json(
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
    timeout: Option<Duration>,
) -> Result<Value, String> {
    let url = format!("{SIDECAR_BASE}{path}");
    let mut req = HTTP_CLIENT.request(method, url);
    if let Some(payload) = body {
        req = req.json(&payload);
    }
    if let Some(limit) = timeout {
        req = req.timeout(limit);
    }

    let resp = req.send().await.map_err(|err| format!("request failed: {err}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|err| format!("read response failed: {err}"))?;
    if !status.is_success() {
        return Err(if text.trim().is_empty() {
            format!("request failed with status {status}")
        } else {
            text
        });
    }

    if text.trim().is_empty() {
        return Ok(Value::Null);
    }

    serde_json::from_str::<Value>(&text).map_err(|err| format!("invalid json response: {err}"))
}

pub async fn ensure_sidecar_started() -> Result<(), String> {
    if let Some(reported_version) = sidecar_health_version().await {
        // A controller we spawned this run always serves current source. Any
        // other listener (an orphan of a previous run, an older install) is
        // only trusted if it reports the version this app was built against;
        // we deliberately don't version-gate our own child so a version drift
        // between Cargo.toml and pyproject.toml can't cause a respawn loop.
        let owned = sidecar_process_running()?;
        let version_ok = reported_version.as_deref() == Some(EXPECTED_SIDECAR_VERSION);
        if (owned || version_ok) && sidecar_supports_required_routes().await {
            return Ok(());
        }

        // Stale controller on 8765: replace it so the desktop app always
        // talks to the current API.
        if owned {
            stop_sidecar_best_effort();
        } else {
            kill_stale_sidecar_listener_best_effort(false);
            // Its graceful shutdown can take a few seconds; the port must be
            // free before a replacement can bind it.
            let mut released = false;
            for _ in 0..15 {
                if !healthcheck().await {
                    released = true;
                    break;
                }
                sleep(Duration::from_millis(200)).await;
            }
            if !released {
                kill_stale_sidecar_listener_best_effort(true);
                sleep(Duration::from_millis(500)).await;
            }
        }
    }

    if !sidecar_process_running()? {
        spawn_sidecar()?;
    }

    let deadline = Instant::now() + SIDECAR_STARTUP_TIMEOUT;
    loop {
        if healthcheck().await && sidecar_supports_required_routes().await {
            return Ok(());
        }
        // Report a controller that died right away instead of waiting out the
        // whole timeout for it. `NotSpawned` means another caller already saw
        // it exit; the next call spawns a fresh one.
        match sidecar_child_state()? {
            SidecarChild::Running => {}
            SidecarChild::Exited(Some(status)) => {
                return Err(format!("sidecar exited during startup ({status})"));
            }
            SidecarChild::Exited(None) | SidecarChild::NotSpawned => {
                return Err("sidecar exited during startup".to_string());
            }
        }
        if Instant::now() >= deadline {
            break;
        }
        sleep(Duration::from_millis(200)).await;
    }

    Err("sidecar did not become healthy on time".to_string())
}

pub async fn get_json<T: DeserializeOwned>(path: &str) -> Result<T, String> {
    ensure_sidecar_started().await?;
    let value = request_json(reqwest::Method::GET, path, None, None).await?;
    serde_json::from_value(value).map_err(|err| format!("response decode failed: {err}"))
}

pub async fn post_json<B: Serialize, T: DeserializeOwned>(path: &str, body: &B) -> Result<T, String> {
    post_json_within(path, body, None).await
}

/// `post_json` for calls that may take minutes to answer.
pub async fn post_json_slow<B: Serialize, T: DeserializeOwned>(path: &str, body: &B) -> Result<T, String> {
    post_json_within(path, body, Some(SLOW_REQUEST_TIMEOUT)).await
}

async fn post_json_within<B: Serialize, T: DeserializeOwned>(
    path: &str,
    body: &B,
    timeout: Option<Duration>,
) -> Result<T, String> {
    ensure_sidecar_started().await?;
    let payload = serde_json::to_value(body).map_err(|err| format!("encode body failed: {err}"))?;
    let value = request_json(reqwest::Method::POST, path, Some(payload), timeout).await?;
    serde_json::from_value(value).map_err(|err| format!("response decode failed: {err}"))
}

pub async fn patch_json<B: Serialize, T: DeserializeOwned>(path: &str, body: &B) -> Result<T, String> {
    ensure_sidecar_started().await?;
    let payload = serde_json::to_value(body).map_err(|err| format!("encode body failed: {err}"))?;
    let value = request_json(reqwest::Method::PATCH, path, Some(payload), None).await?;
    serde_json::from_value(value).map_err(|err| format!("response decode failed: {err}"))
}

pub async fn delete(path: &str) -> Result<(), String> {
    ensure_sidecar_started().await?;
    let _ = request_json(reqwest::Method::DELETE, path, None, None).await?;
    Ok(())
}

pub fn stop_sidecar_best_effort() {
    let mut guard = match SIDECAR_PROCESS.lock() {
        Ok(g) => g,
        Err(_) => return,
    };

    let mut child = match guard.take() {
        Some(c) => c,
        None => return,
    };

    // Closing the watchdog pipe asks run_service.py to exit even on platforms
    // where we don't send a signal below.
    drop(child.stdin.take());

    let pid = child.id();
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .arg("-TERM")
            .arg(pid.to_string())
            .status();
    }

    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(3) {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
            Err(_) => break,
        }
    }

    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A directory under the system temp dir, removed when dropped.
    struct TempTree(PathBuf);

    impl TempTree {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "djamp-sidecar-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }

        fn touch(&self, relative: &str) -> PathBuf {
            let file = self.0.join(relative);
            fs::create_dir_all(file.parent().expect("file has a parent")).expect("create parent");
            fs::write(&file, b"").expect("write file");
            file
        }
    }

    impl Drop for TempTree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// An app resource directory that contains a frozen controller.
    fn resources_with_controller() -> (TempTree, PathBuf) {
        let resources = TempTree::new();
        let executable =
            resources.touch(&format!("{BUNDLED_CONTROLLER_DIR}/{BUNDLED_CONTROLLER_NAME}"));
        (resources, executable)
    }

    /// A checkout that contains the controller source.
    fn checkout_with_controller() -> TempTree {
        let repo = TempTree::new();
        repo.touch("services/controller/run_service.py");
        repo
    }

    #[test]
    fn packaged_app_uses_the_controller_in_its_bundle() {
        let (resources, executable) = resources_with_controller();

        let launch = resolve_controller(Some(resources.path()), None, false);

        assert_eq!(launch, Ok(ControllerLaunch::Bundled { executable }));
    }

    #[test]
    fn packaged_app_without_a_controller_reports_where_it_looked() {
        let resources = TempTree::new();

        let error = resolve_controller(Some(resources.path()), None, false)
            .expect_err("a bundle without a controller must not resolve");

        let expected = bundled_controller_path(resources.path());
        assert!(
            error.contains(&expected.display().to_string()),
            "error should name the missing file: {error}"
        );
        assert!(!error.contains("source tree"), "{error}");
    }

    #[test]
    fn packaged_app_with_unknown_resource_dir_fails_instead_of_guessing() {
        let error = resolve_controller(None, None, false).expect_err("nothing to resolve");

        assert!(error.contains("resource directory is unknown"), "{error}");
    }

    #[test]
    fn a_directory_named_like_the_controller_is_not_a_controller() {
        let resources = TempTree::new();
        fs::create_dir_all(bundled_controller_path(resources.path())).expect("create dir");

        assert!(resolve_controller(Some(resources.path()), None, false).is_err());
    }

    #[test]
    fn tauri_dev_runs_the_checkout_even_when_a_bundled_copy_exists() {
        let (resources, _executable) = resources_with_controller();
        let repo = checkout_with_controller();

        let launch = resolve_controller(Some(resources.path()), Some(repo.path()), true);

        assert_eq!(
            launch,
            Ok(ControllerLaunch::SourceTree {
                repo: repo.path().to_path_buf()
            })
        );
    }

    #[test]
    fn debug_bundle_prefers_its_own_controller_over_the_checkout() {
        let (resources, executable) = resources_with_controller();
        let repo = checkout_with_controller();

        let launch = resolve_controller(Some(resources.path()), Some(repo.path()), false);

        assert_eq!(launch, Ok(ControllerLaunch::Bundled { executable }));
    }

    #[test]
    fn dev_build_without_a_bundled_controller_falls_back_to_the_checkout() {
        let resources = TempTree::new();
        let repo = checkout_with_controller();

        let launch = resolve_controller(Some(resources.path()), Some(repo.path()), false);

        assert_eq!(
            launch,
            Ok(ControllerLaunch::SourceTree {
                repo: repo.path().to_path_buf()
            })
        );
    }

    #[test]
    fn tauri_dev_with_a_moved_checkout_falls_back_to_the_bundle() {
        let (resources, executable) = resources_with_controller();
        let moved = TempTree::new();

        let launch = resolve_controller(Some(resources.path()), Some(moved.path()), true);

        assert_eq!(launch, Ok(ControllerLaunch::Bundled { executable }));
    }

    #[test]
    fn dev_build_with_nothing_to_run_names_both_locations() {
        let resources = TempTree::new();
        let moved = TempTree::new();

        let error = resolve_controller(Some(resources.path()), Some(moved.path()), true)
            .expect_err("nothing to resolve");

        assert!(error.contains("in the app bundle"), "{error}");
        assert!(error.contains("in the source tree"), "{error}");
        assert!(error.contains("run_service.py"), "{error}");
    }

    #[test]
    fn bundled_controller_is_run_directly_from_its_own_directory() {
        let (resources, executable) = resources_with_controller();

        let commands = launch_commands(&ControllerLaunch::Bundled {
            executable: executable.clone(),
        });

        assert_eq!(
            commands,
            vec![LaunchCommand {
                program: executable.into_os_string(),
                args: Vec::new(),
                workdir: resources.path().join(BUNDLED_CONTROLLER_DIR),
            }]
        );
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn checkout_is_run_with_its_virtualenv_first() {
        let repo = checkout_with_controller();
        let venv_python = repo.touch("services/controller/.venv/bin/python");
        let script = source_tree_script(repo.path()).into_os_string();
        let workdir = repo.path().join("services/controller");

        let commands = launch_commands(&ControllerLaunch::SourceTree {
            repo: repo.path().to_path_buf(),
        });

        let expected: Vec<LaunchCommand> = [
            venv_python.into_os_string(),
            OsString::from("python3"),
            OsString::from("python"),
        ]
        .into_iter()
        .map(|program| LaunchCommand {
            program,
            args: vec![script.clone()],
            workdir: workdir.clone(),
        })
        .collect();
        assert_eq!(commands, expected);
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn checkout_without_a_virtualenv_uses_python_from_path() {
        let repo = checkout_with_controller();

        let programs: Vec<OsString> = launch_commands(&ControllerLaunch::SourceTree {
            repo: repo.path().to_path_buf(),
        })
        .into_iter()
        .map(|command| command.program)
        .collect();

        assert_eq!(
            programs,
            vec![OsString::from("python3"), OsString::from("python")]
        );
    }

    #[cfg(any(debug_assertions, dev))]
    #[test]
    fn dev_build_knows_the_checkout_it_was_compiled_from() {
        let repo = compiled_source_root().expect("dev builds carry the checkout path");

        assert!(source_tree_script(&repo).is_file());
    }

    #[cfg(not(any(debug_assertions, dev)))]
    #[test]
    fn release_build_carries_no_checkout_path() {
        assert_eq!(compiled_source_root(), None);
    }

    /// The bundle config and this file must agree on where the frozen
    /// controller lives, or a packaged app ships it somewhere it never looks.
    #[test]
    fn bundle_config_places_the_controller_where_the_app_looks() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json is valid JSON");
        let files = config["bundle"]["macOS"]["files"]
            .as_object()
            .expect("bundle.macOS.files is set");

        // On macOS the resource directory is Contents/Resources, and the keys
        // of bundle.macOS.files are relative to Contents.
        let destination = format!("Resources/{BUNDLED_CONTROLLER_DIR}");
        let source = files
            .get(&destination)
            .and_then(Value::as_str)
            .unwrap_or_else(|| panic!("bundle.macOS.files has no `{destination}` entry"));
        assert_eq!(source, "../../../services/controller/dist/djamp-controller");

        if cfg!(target_os = "macos") {
            assert_eq!(BUNDLED_CONTROLLER_NAME, "djamp-controller");
        }
    }
}
