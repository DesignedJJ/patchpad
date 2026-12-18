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
        // Remember the window's size, position and maximized state between launches.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .setup(|app| {
            if let Some(w) = app.get_webview_window("main") {
                fit_to_screen(&w);
                let _ = w.show();
                let _ = w.set_focus();
            }
            Ok(())
        })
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

/// The window opens at 1280x820 (or its saved size). On a small or scaled
/// laptop screen that is bigger than the desktop, so the bottom edge and
/// the status bar end up off screen and the window can't be resized from
/// there. Shrink it to fit the monitor's work area and center it.
fn fit_to_screen(w: &tauri::WebviewWindow) {
    // The window-state plugin has already asked for the saved size, but a
    // hidden window still reports its old size, so read the saved one here.
    let saved = saved_window(w);
    if saved.map(|s| s.2).unwrap_or(false) || w.is_maximized().unwrap_or(false) || w.is_fullscreen().unwrap_or(false) {
        return;
    }
    let monitor = match w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten()) {
        Some(m) => m,
        None => return,
    };
    let (Ok(outer), Ok(inner)) = (w.outer_size(), w.inner_size()) else { return };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    // The window isn't shown yet, so it may have no frame to measure. Then
    // allow for a typical title bar.
    let frame = if outer.width >= inner.width && outer.height >= inner.height && outer.height > 0 {
        (outer.width - inner.width, outer.height - inner.height)
    } else {
        (0, (40.0 * scale) as u32)
    };
    let inner = match saved {
        Some((sw, sh, _)) => tauri::PhysicalSize::new(sw, sh),
        None => inner,
    };
    let outer = (inner.width + frame.0, inner.height + frame.1);
    let min = ((640.0 * scale) as u32, (400.0 * scale) as u32);
    if let Some((iw, ih)) = fitted_inner_size(outer, frame, (area.size.width, area.size.height), min) {
        let _ = w.set_size(tauri::PhysicalSize::new(iw, ih));
        let x = area.position.x + (area.size.width.saturating_sub(iw + frame.0) / 2) as i32;
        let y = area.position.y + (area.size.height.saturating_sub(ih + frame.1) / 2) as i32;
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

/// The main window's saved inner size and maximized flag, if there is one.
fn saved_window(w: &tauri::WebviewWindow) -> Option<(u32, u32, bool)> {
    let path = w.app_handle().path().app_config_dir().ok()?.join(tauri_plugin_window_state::DEFAULT_FILENAME);
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let m = v.get(w.label())?;
    let width = m.get("width")?.as_u64()? as u32;
    let height = m.get("height")?.as_u64()? as u32;
    if width == 0 || height == 0 {
        return None;
    }
    Some((width, height, m.get("maximized").and_then(|x| x.as_bool()).unwrap_or(false)))
}

/// The inner size that makes a window of `outer` size (with a `frame` of
/// title bar and borders) fit in `area`, or None when it already fits. The
/// window keeps a small margin and never goes below `min`.
fn fitted_inner_size(outer: (u32, u32), frame: (u32, u32), area: (u32, u32), min: (u32, u32)) -> Option<(u32, u32)> {
    if outer.0 <= area.0 && outer.1 <= area.1 {
        return None;
    }
    let fit = |o: u32, f: u32, a: u32, m: u32| -> u32 {
        let inner = o.saturating_sub(f);
        if o <= a {
            return inner;
        }
        let room = (a as f64 * 0.94) as u32;
        room.saturating_sub(f).max(m).min(inner)
    };
    Some((fit(outer.0, frame.0, area.0, min.0), fit(outer.1, frame.1, area.1, min.1)))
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

#[cfg(test)]
mod tests {
    use super::fitted_inner_size;

    #[test]
    fn fits_already() {
        assert_eq!(fitted_inner_size((1280, 850), (0, 30), (1920, 1050), (640, 400)), None);
    }

    #[test]
    fn shrinks_height_on_short_screen() {
        // 1366x768 laptop with a 32px top bar.
        let (w, h) = fitted_inner_size((1280, 850), (0, 30), (1366, 736), (640, 400)).unwrap();
        assert_eq!(w, 1280);
        assert!(h + 30 <= 736 && h >= 400, "h = {h}");
    }

    #[test]
    fn shrinks_both_on_scaled_screen() {
        // 1920x1080 at 150% is 1280x720 logical; sizes here are physical.
        let (w, h) = fitted_inner_size((1920, 1275), (0, 45), (1920, 1032), (960, 600)).unwrap();
        assert_eq!(w, 1920);
        assert!(h + 45 <= 1032, "h = {h}");
        let (w, _) = fitted_inner_size((2000, 1275), (0, 45), (1920, 1032), (960, 600)).unwrap();
        assert!(w <= 1920);
    }

    #[test]
    fn never_below_min() {
        assert_eq!(fitted_inner_size((1280, 850), (0, 30), (600, 380), (640, 400)), Some((640, 400)));
    }
}
