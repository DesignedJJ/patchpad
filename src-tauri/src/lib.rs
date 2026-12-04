pub mod local;
pub mod remote;
pub mod sshconfig;

use remote::Remote;
use serde::Serialize;
use tauri::{Manager, State};

fn run<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> impl std::future::Future<Output = T> {
    async move { tauri::async_runtime::spawn_blocking(f).await.expect("worker panicked") }
}

type R<T> = Result<T, serde_json::Value>;

fn e<E: Serialize>(err: E) -> serde_json::Value {
    serde_json::to_value(err).unwrap_or_default()
}

#[derive(Serialize)]
struct HostRow {
    alias: String,
    hostname: String,
    user: Option<String>,
    port: u16,
    proxy: Option<String>,
    connected: bool,
}

#[tauri::command]
async fn ssh_hosts(st: State<'_, std::sync::Arc<Remote>>) -> R<Vec<HostRow>> {
    let r = st.inner().clone();
    Ok(run(move || {
        r.hosts()
            .into_iter()
            .map(|h| HostRow {
                connected: r.is_connected(&h.alias),
                alias: h.alias,
                hostname: h.hostname,
                user: h.user,
                port: h.port,
                proxy: h.proxy,
            })
            .collect()
    })
    .await)
}

#[tauri::command]
async fn ssh_connect(st: State<'_, std::sync::Arc<Remote>>, alias: String, accept: Option<String>) -> R<remote::Connected> {
    let r = st.inner().clone();
    run(move || r.connect(&alias, accept.as_deref())).await.map_err(e)
}

#[tauri::command]
async fn ssh_disconnect(st: State<'_, std::sync::Arc<Remote>>, alias: String) -> R<()> {
    let r = st.inner().clone();
    run(move || r.disconnect(&alias)).await;
    Ok(())
}

#[tauri::command]
async fn sftp_list(st: State<'_, std::sync::Arc<Remote>>, alias: String, path: String) -> R<Vec<remote::Entry>> {
    let r = st.inner().clone();
    run(move || r.list(&alias, &path)).await.map_err(e)
}

#[tauri::command]
async fn sftp_read(st: State<'_, std::sync::Arc<Remote>>, alias: String, path: String) -> R<remote::RemoteFile> {
    let r = st.inner().clone();
    run(move || r.read(&alias, &path)).await.map_err(e)
}

#[tauri::command]
async fn sftp_write(
    st: State<'_, std::sync::Arc<Remote>>,
    alias: String,
    path: String,
    text: String,
    expect_mtime: Option<u64>,
    expect_size: Option<u64>,
    force: bool,
) -> R<remote::Saved> {
    let r = st.inner().clone();
    let expect = expect_mtime.zip(expect_size);
    run(move || r.write(&alias, &path, &text, expect, force)).await.map_err(e)
}

#[tauri::command]
async fn local_list(path: String, hidden: bool) -> R<Vec<local::Entry>> {
    run(move || local::list(&path, hidden)).await.map_err(e)
}

#[tauri::command]
async fn local_read(path: String) -> R<local::LocalFile> {
    run(move || local::read(&path)).await.map_err(e)
}

#[tauri::command]
async fn local_write(path: String, text: String, expect_mtime: Option<u64>, expect_size: Option<u64>, force: bool) -> R<local::Saved> {
    let expect = expect_mtime.zip(expect_size);
    run(move || local::write(&path, &text, expect, force)).await.map_err(e)
}

#[tauri::command]
async fn notes_list() -> R<Vec<local::Note>> {
    run(local::notes_list).await.map_err(e)
}

#[tauri::command]
async fn note_read(id: String) -> R<String> {
    run(move || local::note_read(&id)).await.map_err(e)
}

#[tauri::command]
async fn note_write(id: String, text: String) -> R<u64> {
    run(move || local::note_write(&id, &text)).await.map_err(e)
}

#[tauri::command]
async fn note_delete(id: String) -> R<()> {
    run(move || local::note_delete(&id)).await.map_err(e)
}

#[derive(Serialize)]
struct Env {
    home: String,
    notes_dir: String,
    args: Vec<String>,
    cwd: String,
}

#[tauri::command]
fn app_env() -> Env {
    let cwd = std::env::current_dir().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    // Files passed on the command line, as absolute paths.
    let args = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| {
            let p = std::path::Path::new(&a);
            if p.is_absolute() {
                a.clone()
            } else {
                std::path::Path::new(&cwd).join(p).to_string_lossy().to_string()
            }
        })
        .collect();
    Env {
        home: dirs::home_dir().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "/".into()),
        notes_dir: local::notes_dir().to_string_lossy().to_string(),
        args,
        cwd,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run_app() {
    // WebKitGTK shows a blank window on some GPU drivers (NVIDIA in
    // particular) with its DMA-BUF renderer; turning it off is harmless.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu).on_menu_event(|app, event| {
        if event.id() == "quit" {
            close_main(app);
        }
    });
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(std::sync::Arc::new(Remote::default()))
        .invoke_handler(tauri::generate_handler![
            ssh_hosts,
            ssh_connect,
            ssh_disconnect,
            sftp_list,
            sftp_read,
            sftp_write,
            local_list,
            local_read,
            local_write,
            notes_list,
            note_read,
            note_write,
            note_delete,
            app_env
        ])
        .build(tauri::generate_context!())
        .expect("error while building Patchpad")
        .run(|_app, _event| {
            // On macOS, Cmd+Q and Quit from the Dock ask the app to exit
            // without closing its window. Close the window instead, so the
            // unsaved-changes check runs; once it's gone the app exits.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::ExitRequested { api, code: None, .. } = &_event {
                if _app.get_webview_window("main").is_some() {
                    api.prevent_exit();
                    close_main(_app);
                }
            }
        });
}

/// Ask the main window to close. The front end checks for unsaved files first.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn close_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.close();
    }
}

/// The macOS menu bar. Edit holds only clipboard items, and there is no
/// Undo, Redo or Close Window item, so Cmd+Z, Cmd+Shift+Z and Cmd+W reach the
/// editor (undo history, close tab) instead of the system.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mac_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let quit = MenuItemBuilder::with_id("quit", "Quit Patchpad").accelerator("CmdOrCtrl+Q").build(app)?;
    let app_menu = SubmenuBuilder::new(app, "Patchpad")
        .about(None)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit").cut().copy().paste().select_all().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().fullscreen().build()?;
    MenuBuilder::new(app).items(&[&app_menu, &edit, &window]).build()
}
