// Local GPU generation: installs a private Python runtime (via uv) into the app's local data folder,
// downloads the Hunyuan3D 2.1 shape weights, and runs the bundled generator only on demand.

use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const UV_VERSION: &str = "0.7.3";
const UV_ZIP_SHA256: &str = "20d3a420abbf2af9699cd9a02225d9325344046af8deb15563cc451e3c4fd059";
const PYTHON_VERSION: &str = "3.11";
const TORCH_INDEX: &str = "https://download.pytorch.org/whl/cu124";
const TORCH_PKGS: [&str; 2] = ["torch==2.6.0", "torchvision==0.21.0"];
const MIN_FREE_BYTES: u64 = 22 * 1024 * 1024 * 1024;

#[derive(Default)]
pub struct LocalState {
    server: Mutex<Option<Server>>,
    setup_child: Arc<Mutex<Option<Child>>>,
    setup_cancel: Arc<AtomicBool>,
    setup_running: Arc<AtomicBool>,
}

struct Server {
    child: Child,
    port: u16,
}

#[derive(Serialize, Clone)]
struct SetupEvent {
    kind: String, // "step" | "log" | "json" | "done" | "error"
    step: Option<u32>,
    total: Option<u32>,
    text: String,
}

#[derive(Serialize)]
pub struct LocalInfo {
    supported: bool,
    root: String,
    installed: bool,
    ready: Option<serde_json::Value>,
    running: bool,
    port: Option<u16>,
    free_bytes: Option<u64>,
    setup_running: bool,
}

fn root_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("local");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

fn resource_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("resources")
        .join("local");
    if d.join("forge_local.py").exists() {
        Ok(d)
    } else {
        Err(format!("bundled generator not found in {}", d.display()))
    }
}

fn venv_python(root: &Path) -> PathBuf {
    if cfg!(windows) {
        root.join("venv").join("Scripts").join("python.exe")
    } else {
        root.join("venv").join("bin").join("python")
    }
}

fn uv_exe(root: &Path) -> PathBuf {
    root.join("uv").join(if cfg!(windows) { "uv.exe" } else { "uv" })
}

fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn uv_env(cmd: &mut Command, root: &Path) {
    cmd.env("UV_PYTHON_INSTALL_DIR", root.join("python"))
        .env("UV_CACHE_DIR", root.join("cache"))
        .env("UV_NO_PROGRESS", "1")
        .env("UV_LINK_MODE", "copy")
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8");
}

fn free_bytes(root: &Path) -> Option<u64> {
    #[cfg(windows)]
    {
        let script = format!(
            "[System.IO.DriveInfo]::new('{}').AvailableFreeSpace",
            root.display().to_string().replace('\'', "''")
        );
        let mut cmd = Command::new("powershell");
        hidden(&mut cmd).args(["-NoProfile", "-NonInteractive", "-Command", &script]);
        let out = cmd.output().ok()?;
        String::from_utf8_lossy(&out.stdout).trim().parse().ok()
    }
    #[cfg(not(windows))]
    {
        let _ = root;
        None
    }
}

fn server_alive(state: &LocalState) -> Option<u16> {
    let mut guard = state.server.lock().unwrap();
    if let Some(s) = guard.as_mut() {
        match s.child.try_wait() {
            Ok(None) => return Some(s.port),
            _ => {
                *guard = None;
            }
        }
    }
    None
}

#[tauri::command]
pub fn local_info(app: AppHandle, state: State<'_, LocalState>) -> Result<LocalInfo, String> {
    let root = root_dir(&app)?;
    let ready_path = root.join("ready.json");
    let ready = std::fs::read_to_string(&ready_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());
    let installed = ready.is_some() && venv_python(&root).exists();
    let port = server_alive(&state);
    Ok(LocalInfo {
        supported: cfg!(windows),
        root: root.display().to_string(),
        installed,
        ready,
        running: port.is_some(),
        port,
        free_bytes: free_bytes(&root),
        setup_running: state.setup_running.load(Ordering::SeqCst),
    })
}

fn emit(app: &AppHandle, ev: SetupEvent) {
    let _ = app.emit("local-setup", ev);
}

fn run_step(
    app: &AppHandle,
    child_slot: &Arc<Mutex<Option<Child>>>,
    cancel: &Arc<AtomicBool>,
    mut cmd: Command,
) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    hidden(&mut cmd).stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("could not start {:?}: {e}", cmd.get_program()))?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    *child_slot.lock().unwrap() = Some(child);

    let app2 = app.clone();
    let err_thread = std::thread::spawn(move || {
        let mut last = Vec::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let line = line.trim_end().to_string();
            if line.is_empty() {
                continue;
            }
            last.push(line.clone());
            if last.len() > 15 {
                last.remove(0);
            }
            emit(&app2, SetupEvent { kind: "log".into(), step: None, total: None, text: line });
        }
        last
    });
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        let line = line.trim_end();
        if let Some(j) = line.strip_prefix("@@ ") {
            emit(app, SetupEvent { kind: "json".into(), step: None, total: None, text: j.to_string() });
        } else if !line.is_empty() {
            emit(app, SetupEvent { kind: "log".into(), step: None, total: None, text: line.to_string() });
        }
    }
    let status = loop {
        let mut g = child_slot.lock().unwrap();
        match g.as_mut() {
            Some(c) => match c.try_wait() {
                Ok(Some(s)) => break Some(s),
                Ok(None) => {}
                Err(_) => break None,
            },
            None => break None,
        }
        drop(g);
        std::thread::sleep(Duration::from_millis(100));
    };
    *child_slot.lock().unwrap() = None;
    let tail = err_thread.join().unwrap_or_default();
    if cancel.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    match status {
        Some(s) if s.success() => Ok(()),
        Some(s) => Err(format!(
            "step failed (exit code {}).\n{}",
            s.code().map(|c| c.to_string()).unwrap_or_else(|| "?".into()),
            tail.join("\n")
        )),
        None => Err("step stopped unexpectedly".into()),
    }
}

#[tauri::command]
pub async fn local_setup(app: AppHandle, state: State<'_, LocalState>) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("Local generation is only available in the Windows app.".into());
    }
    if state.setup_running.swap(true, Ordering::SeqCst) {
        return Err("Setup is already running.".into());
    }
    state.setup_cancel.store(false, Ordering::SeqCst);
    let child_slot = state.setup_child.clone();
    let cancel = state.setup_cancel.clone();
    let running = state.setup_running.clone();
    let app2 = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let r = do_setup(&app2, &child_slot, &cancel);
        running.store(false, Ordering::SeqCst);
        r
    })
    .await
    .map_err(|e| e.to_string())?;
    match &result {
        Ok(()) => emit(&app, SetupEvent { kind: "done".into(), step: None, total: None, text: String::new() }),
        Err(e) => emit(&app, SetupEvent { kind: "error".into(), step: None, total: None, text: e.clone() }),
    }
    result
}

fn do_setup(app: &AppHandle, slot: &Arc<Mutex<Option<Child>>>, cancel: &Arc<AtomicBool>) -> Result<(), String> {
    let root = root_dir(app)?;
    let res = resource_dir(app)?;
    let total = 7u32;
    let step = |n: u32, text: &str| {
        emit(app, SetupEvent { kind: "step".into(), step: Some(n), total: Some(total), text: text.into() })
    };

    step(1, "Checking free disk space");
    let weights_done = root
        .join("models/tencent/Hunyuan3D-2.1/hunyuan3d-dit-v2-1/model.fp16.ckpt")
        .exists();
    if let Some(free) = free_bytes(&root) {
        let need = if weights_done { MIN_FREE_BYTES / 3 } else { MIN_FREE_BYTES };
        if free < need {
            return Err(format!(
                "Not enough free disk space: {:.1} GB free, about {:.0} GB needed on the drive that holds {}.",
                free as f64 / 1e9,
                need as f64 / 1e9,
                root.display()
            ));
        }
    }

    step(2, "Downloading the uv package manager");
    let uv = uv_exe(&root);
    if !uv.exists() {
        let zip = root.join("uv.zip");
        let url = format!(
            "https://github.com/astral-sh/uv/releases/download/{UV_VERSION}/uv-x86_64-pc-windows-msvc.zip"
        );
        let script = format!(
            "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; \
             [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; \
             Invoke-WebRequest -UseBasicParsing -Uri '{url}' -OutFile '{zip}'; \
             $h = (Get-FileHash -Algorithm SHA256 '{zip}').Hash.ToLower(); \
             if ($h -ne '{UV_ZIP_SHA256}') {{ Remove-Item '{zip}'; Write-Error 'uv download checksum mismatch'; exit 3 }}; \
             Expand-Archive -Force -Path '{zip}' -DestinationPath '{dest}'; Remove-Item '{zip}'",
            zip = zip.display(),
            dest = root.join("uv").display()
        );
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script]);
        run_step(app, slot, cancel, cmd)?;
        if !uv.exists() {
            return Err("uv.exe was not found after extracting the download.".into());
        }
    }

    step(3, "Installing a private copy of Python 3.11");
    let mut cmd = Command::new(&uv);
    uv_env(&mut cmd, &root);
    cmd.args(["python", "install", PYTHON_VERSION]);
    run_step(app, slot, cancel, cmd)?;

    let py = venv_python(&root);
    if !py.exists() {
        let mut cmd = Command::new(&uv);
        uv_env(&mut cmd, &root);
        cmd.arg("venv").arg(root.join("venv")).args(["--python", PYTHON_VERSION]);
        run_step(app, slot, cancel, cmd)?;
    }

    step(4, "Installing PyTorch with CUDA (about 2.5 GB download)");
    let mut cmd = Command::new(&uv);
    uv_env(&mut cmd, &root);
    cmd.args(["pip", "install", "--python"]).arg(&py).args(TORCH_PKGS).args(["--index-url", TORCH_INDEX]);
    run_step(app, slot, cancel, cmd)?;

    step(5, "Installing the generator's libraries");
    let mut cmd = Command::new(&uv);
    uv_env(&mut cmd, &root);
    cmd.args(["pip", "install", "--python"]).arg(&py).arg("-r").arg(res.join("requirements.txt"));
    run_step(app, slot, cancel, cmd)?;

    step(6, "Downloading Hunyuan3D 2.1 shape model (7.4 GB) and checking your GPU");
    let mut cmd = Command::new(&py);
    uv_env(&mut cmd, &root);
    cmd.arg(res.join("forge_local.py")).arg("--root").arg(&root).arg("--setup");
    run_step(app, slot, cancel, cmd)?;

    step(7, "Cleaning up installer cache");
    let mut cmd = Command::new(&uv);
    uv_env(&mut cmd, &root);
    cmd.args(["cache", "clean"]);
    let _ = run_step(app, slot, cancel, cmd);
    Ok(())
}

#[tauri::command]
pub fn local_setup_cancel(state: State<'_, LocalState>) -> Result<(), String> {
    state.setup_cancel.store(true, Ordering::SeqCst);
    if let Some(c) = state.setup_child.lock().unwrap().as_mut() {
        kill_tree(c);
    }
    Ok(())
}

fn kill_tree(c: &mut Child) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        hidden(&mut cmd).args(["/PID", &c.id().to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null());
        let _ = cmd.status();
    }
    let _ = c.kill();
    let _ = c.wait();
}

#[tauri::command]
pub async fn local_start(app: AppHandle, state: State<'_, LocalState>) -> Result<u16, String> {
    if let Some(port) = server_alive(&state) {
        return Ok(port);
    }
    let root = root_dir(&app)?;
    let res = resource_dir(&app)?;
    let py = venv_python(&root);
    if !py.exists() || !root.join("ready.json").exists() {
        return Err("Local generation is not set up yet. Open Settings → This PC and run setup.".into());
    }
    let mut cmd = Command::new(&py);
    uv_env(&mut cmd, &root);
    cmd.arg(res.join("forge_local.py"))
        .arg("--root")
        .arg(&root)
        .args(["--serve", "--port", "0"]);
    hidden(&mut cmd).stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("could not start the local generator: {e}"))?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();

    let log_path = root.join("generator.log");
    std::thread::spawn(move || {
        use std::io::Write;
        let mut f = std::fs::File::create(log_path).ok();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Some(f) = f.as_mut() {
                let _ = writeln!(f, "{line}");
            }
        }
    });

    let (tx, rx) = std::sync::mpsc::channel::<Result<u16, String>>();
    let app2 = app.clone();
    std::thread::spawn(move || {
        let mut sent = false;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(j) = line.strip_prefix("@@ ") {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(j) {
                    if !sent {
                        if v["type"] == "listening" {
                            if let Some(p) = v["port"].as_u64() {
                                let _ = tx.send(Ok(p as u16));
                                sent = true;
                            }
                        } else if v["type"] == "error" {
                            let _ = tx.send(Err(v["message"].as_str().unwrap_or("error").to_string()));
                            sent = true;
                        }
                    }
                    let _ = app2.emit("local-server", v);
                }
            }
        }
        if !sent {
            let _ = tx.send(Err("The local generator exited during startup. See generator.log in the local data folder.".into()));
        }
    });

    let started = Instant::now();
    let port = loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(Ok(p)) => break p,
            Ok(Err(e)) => {
                kill_tree(&mut child);
                return Err(e);
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if started.elapsed() > Duration::from_secs(120) {
                    kill_tree(&mut child);
                    return Err("The local generator did not start within 2 minutes.".into());
                }
            }
            Err(_) => {
                kill_tree(&mut child);
                return Err("The local generator exited during startup.".into());
            }
        }
    };
    *state.server.lock().unwrap() = Some(Server { child, port });
    Ok(port)
}

#[tauri::command]
pub fn local_stop(state: State<'_, LocalState>) -> Result<(), String> {
    if let Some(mut s) = state.server.lock().unwrap().take() {
        kill_tree(&mut s.child);
    }
    Ok(())
}

#[tauri::command]
pub fn local_open_folder(app: AppHandle) -> Result<(), String> {
    let root = root_dir(&app)?;
    #[cfg(windows)]
    {
        Command::new("explorer").arg(&root).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    {
        let _ = root;
    }
    Ok(())
}

pub fn kill_all(state: &LocalState) {
    if let Some(mut s) = state.server.lock().unwrap().take() {
        kill_tree(&mut s.child);
    }
    state.setup_cancel.store(true, Ordering::SeqCst);
    if let Some(c) = state.setup_child.lock().unwrap().as_mut() {
        kill_tree(c);
    }
}
