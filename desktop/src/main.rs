#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
mod crash;
mod debug;
mod download;
#[cfg(target_os = "linux")]
mod drop;
mod notice;
mod scrub;
mod servers;
mod service;
mod shell_log;
mod signin;
mod theme;
mod tray;
mod updater;
mod wire;
mod zoom;

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

use servers::Servers;
use service::{Forward, Service};
use tauri::http::{header, HeaderValue, Method, Request, Response, StatusCode};
use tauri::webview::NewWindowResponse;
use tauri::{
    App, AppHandle, Manager, RunEvent, UriSchemeResponder, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use url::Url;

// Read by the URL scheme on its own thread, so it sits behind a plain mutex.
pub struct Shell {
    servers: Mutex<Servers>,
}

// Where a page opened from a link or a second launch goes.
#[derive(Clone, Copy)]
enum Target {
    Current,
    NewWindow,
}

// Labels for windows after the first. The first window is "main".
static NEXT: AtomicUsize = AtomicUsize::new(2);

// A web page can fire links repeatedly, so only one deep-link prompt is shown at a time.
static ASKING: AtomicBool = AtomicBool::new(false);

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // First of all: WebKit reads its environment when the first window is built.
    let args: Vec<String> = std::env::args().collect();
    debug::init(&args);
    // A panic in a windowed app has nowhere to print, so it goes to desktop.log too.
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        shell_log::write(&format!("panic: {info}"));
        default_hook(info);
    }));
    let builder = tauri::Builder::default()
        // Registered first, so a second launch is forwarded before anything else runs.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if !has_action(&argv) {
                // Hidden windows come back to the front instead of a new one.
                if tray::all_hidden(app) {
                    tray::reveal(app);
                } else if let Some(url) = first_server(app) {
                    show(app, Target::NewWindow, url);
                }
            }
            handle_args(app, Target::NewWindow, &argv)
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init());
    #[cfg(any(target_os = "macos", windows))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(menu)
        .on_menu_event(|app, event| menu_event(app, event.id().as_ref()));
    let app = builder
        .register_asynchronous_uri_scheme_protocol("lp-local", |ctx, request, responder| {
            let label = ctx.webview_label().to_string();
            serve(ctx.app_handle(), label, request, responder)
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => tray::close_requested(window, api),
            tauri::WindowEvent::Focused(true) => updater::on_focus(window.app_handle().clone()),
            _ => {}
        })
        .setup(setup)
        .build(tauri::generate_context!())?;
    #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
    app.run(|app, event| match event {
        RunEvent::Exit => service::stop(),
        // The Dock icon brings the app back when every window is hidden.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => tray::show_windows(app),
        _ => {}
    });
    Ok(())
}

fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    if let Ok(dir) = app.path().app_log_dir() {
        shell_log::init(dir);
    }
    // One line per launch, so a report says which WebKit and display it ran on.
    #[cfg(target_os = "linux")]
    shell_log::write(&format!(
        "librepaper-desktop {} on {}",
        env!("CARGO_PKG_VERSION"),
        crash::startup_line()
    ));
    debug::announce();
    let servers = Servers::load(app.handle())?;
    let first = servers
        .first()
        .ok_or("desktop.json lists no usable server")?;
    app.manage(Shell {
        servers: Mutex::new(servers),
    });
    app.manage(Service::new(&first));
    app.manage(zoom::Zoom::load(app.handle()));
    app.manage(theme::Theme::load(app.handle()));
    app.manage(tray::CloseChoice::load(app.handle()));
    app.manage(download::Downloads::default());
    app.manage(signin::SignIns::default());
    theme::watch_system(app.handle());
    #[cfg(target_os = "linux")]
    app.manage(drop::Dropped::default());
    tray::build(app.handle());

    // Starts the local service before the page asks for it.
    let warm = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        warm.state::<Service>().warm().await;
    });
    let watcher = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        watcher.state::<Service>().watch(watcher.clone()).await;
    });

    open_window(app.handle(), first)?;

    if cfg!(any(target_os = "linux", windows)) && !built_in_place() {
        // A Nix build must not take over the librepaper:// handler. The Nix package
        // installs its own handler, and this binary only runs correctly through its
        // wrapper. Any handler an earlier version left behind is removed here.
        let exe = std::env::current_exe().unwrap_or_default();
        if in_nix_store(&exe) {
            if let Err(err) = app.deep_link().unregister("librepaper") {
                shell_log::write(&format!(
                    "could not remove the librepaper:// handler: {err}"
                ));
            }
        } else if let Err(err) = app.deep_link().register_all() {
            shell_log::write(&format!(
                "could not register the librepaper:// scheme: {err}"
            ));
        }
    }
    let links = app.handle().clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            deep_link(&links, Target::NewWindow, url.as_str());
        }
    });
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for url in urls {
            deep_link(app.handle(), Target::Current, url.as_str());
        }
    }

    let args: Vec<String> = std::env::args().collect();
    handle_args(app.handle(), Target::Current, &args);
    updater::spawn(app.handle().clone());
    Ok(())
}

// The page reads its base URL before any script of its own runs. The
// new-window shortcut is added after that line. `zoom` is the level the
// window opens at; later changes arrive as a `librepaper:zoom` event. `close`
// is the current close choice. `protocol` is the helper wire this shell speaks.
fn desktop_script(zoom: f64, close: tray::Close) -> String {
    let base = if cfg!(windows) {
        "http://lp-local.localhost/"
    } else {
        "lp-local://localhost/"
    };
    let mut shortcut = NEW_WINDOW_SCRIPT.replace("{base}", base);
    if cfg!(target_os = "linux") {
        shortcut.push('\n');
        shortcut.push_str(&DROP_SCRIPT.replace("{base}", base));
        shortcut.push('\n');
        shortcut.push_str(NO_VIEW_TRANSITION_SCRIPT);
    }
    format!(
        "window.__LIBREPAPER_DESKTOP__ = Object.freeze({{ base: \"{base}\", version: \"{}\", zoom: {zoom}, close: \"{}\", protocol: {{ oldest: {}, current: \"{}\" }} }});\n{shortcut}",
        env!("CARGO_PKG_VERSION"),
        close.as_str(),
        wire::OLDEST_MAJOR,
        wire::VERSION
    )
}

// Ctrl or Cmd+N asks the shell for a new window, Ctrl or Cmd+W closes this
// one, and Ctrl or Cmd+, opens Settings. Ctrl or Cmd with =, - or 0 zooms
// every window. Only the top frame sends them.
const NEW_WINDOW_SCRIPT: &str = r#"if (window.top === window) {
  window.addEventListener("keydown", (event) => {
    const mod = /Mac/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
    if (event.defaultPrevented || !mod || event.altKey) return;
    const key = event.key.toLowerCase();
    if (event.shiftKey && key !== "+") return;
    if (key === "=" || key === "+") {
      event.preventDefault();
      fetch("{base}shell/zoom-in", { method: "POST" }).catch(() => {});
    } else if (key === "-") {
      event.preventDefault();
      fetch("{base}shell/zoom-out", { method: "POST" }).catch(() => {});
    } else if (key === "0") {
      event.preventDefault();
      fetch("{base}shell/zoom-reset", { method: "POST" }).catch(() => {});
    } else if (key === "n") {
      event.preventDefault();
      fetch("{base}shell/new-window", { method: "POST" }).catch(() => {});
    } else if (key === "w") {
      event.preventDefault();
      fetch("{base}shell/close-window", { method: "POST" }).catch(() => {});
    } else if (key === ",") {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent("librepaper:open-settings"));
    }
  });
  // A link to another site, or one asking for a new window, goes to
  // window.open, which the shell sends to the system browser or a new app
  // window. Followed in place, it would replace the app with that site.
  // WebKitGTK also never reports target="_blank" clicks.
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element && event.target.closest("a[href], area[href]");
    if (!link || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link.hasAttribute("download")) return;
    let url;
    try {
      url = new URL(link.href, document.baseURI);
    } catch {
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    if (link.target !== "_blank" && url.origin === location.origin) return;
    event.preventDefault();
    window.open(url.href, "_blank");
  });
}"#;

// WebKitGTK hides dropped files from the page, so the shell takes the drop and
// calls these two functions. The drag events carry an empty placeholder file so
// the page treats them as a file drag. The drop fetches the real files from the
// shell and hands them over in an expando on the DataTransfer, with their
// relative paths and the dropped folders.
const DROP_SCRIPT: &str = r#"if (window.top === window) {
  let last = null;
  const fire = (type, target, x, y, dataTransfer) =>
    target.dispatchEvent(new DragEvent(type, {
      bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer,
    }));
  const placeholder = () => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([], ""));
    return transfer;
  };
  window.__librepaperDrag = (kind, x, y) => {
    if (kind === "leave") {
      if (last) fire("dragleave", last, 0, 0, placeholder());
      last = null;
      return;
    }
    const target = document.elementFromPoint(x, y) || document.body;
    const transfer = placeholder();
    if (target !== last) {
      if (last) fire("dragleave", last, x, y, transfer);
      fire("dragenter", target, x, y, transfer);
      last = target;
    }
    fire("dragover", target, x, y, transfer);
  };
  window.__librepaperDrop = async (token, x, y, listing) => {
    last = null;
    try {
      const files = await Promise.all(listing.files.map(async (entry) => {
        const response = await fetch(`{base}shell/dropped/${token}/${entry.index}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const name = entry.path.split("/").pop();
        return { file: new File([await response.blob()], name), path: entry.path };
      }));
      const transfer = new DataTransfer();
      for (const { file } of files) transfer.items.add(file);
      transfer.librepaperDropped = { files, folders: listing.folders };
      fire("drop", document.elementFromPoint(x, y) || document.body, x, y, transfer);
    } catch (err) {
      console.error("could not read the dropped files", err);
    }
  };
}"#;

// On WebKitGTK without compositing (X11 with NVIDIA, or WEBKIT_DISABLE_DMABUF_RENDERER=1),
// the first cross-document view transition aborts the web process, and the window is
// left on the crash page. The app's stylesheet asks for those transitions, so this turns
// them off on Linux. The animation is cosmetic, and browsers keep it. The rule goes at
// the end of head so it comes after the app's stylesheet and wins.
const NO_VIEW_TRANSITION_SCRIPT: &str = r#"if (window.top === window) {
  document.addEventListener("DOMContentLoaded", () => {
    if (!document.head) return;
    const style = document.createElement("style");
    style.textContent = "@view-transition { navigation: none; }";
    document.head.appendChild(style);
  });
}"#;

fn open_window(app: &AppHandle, url: Url) -> tauri::Result<tauri::WebviewWindow> {
    let label = if app.get_webview_window("main").is_none() {
        "main".to_string()
    } else {
        format!("window-{}", NEXT.fetch_add(1, Ordering::Relaxed))
    };
    let opener = app.clone();
    let downloader = app.clone();
    let checked = url.clone();
    let theme = app.state::<theme::Theme>();
    let choice = theme.choice();
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title("LibrePaper")
        .theme(theme.tauri_theme(choice))
        .background_color(theme::background(choice, theme.system_dark(app)))
        .inner_size(1280.0, 860.0)
        // With the devtools feature on, Tauri would otherwise enable the inspector in every build.
        .devtools(debug::enabled())
        .initialization_script(desktop_script(
            app.state::<zoom::Zoom>().get(),
            app.state::<tray::CloseChoice>().get(),
        ))
        .on_new_window(move |url, _features| {
            let origin = url.origin().ascii_serialization();
            if trusted(&opener, &origin) {
                let app = opener.clone();
                if let Err(err) =
                    opener.run_on_main_thread(move || show(&app, Target::NewWindow, url))
                {
                    shell_log::write(&format!("could not open a window: {err}"));
                }
            } else if matches!(url.scheme(), "http" | "https") {
                if let Err(err) = opener.opener().open_url(url.as_str(), None::<&str>) {
                    shell_log::write(&format!("could not open the browser: {err}"));
                }
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_webview, event| download::handle(&downloader, event));
    // Tauri's own drop handler swallows file drops, so the page's HTML drop
    // events (the file explorer upload) never fire without this. Windows and
    // macOS pass the files to the page. WebKitGTK hides dropped files from the
    // page, so on Linux the handler stays on and drop.rs hands the files over.
    #[cfg(not(target_os = "linux"))]
    let builder = builder.disable_drag_drop_handler();
    let window = builder.build()?;
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        window.on_window_event(move |event| drop::handle(&target, event));
        crash::watch(&window);
        crash::disable_page_cache(&window);
    }
    #[cfg(target_os = "macos")]
    mark_scheme_secure(&window);
    // New windows open at the saved zoom.
    let _ = window.set_zoom(app.state::<zoom::Zoom>().get());
    debug::open_inspector(&window);
    check_server(app, window.label().to_string(), checked);
    Ok(window)
}

// WebKit treats lp-local as insecure, so an https page's fetch to it is
// blocked as mixed content before the request reaches the shell, unless the
// scheme is registered as secure. Only a private WebKit method does that; a
// macOS without it leaves the scheme as it was and the log says so.
#[cfg(target_os = "macos")]
fn mark_scheme_secure(window: &tauri::WebviewWindow) {
    let result = window.with_webview(|webview| unsafe {
        use objc2::runtime::{AnyObject, Sel};
        use objc2::{msg_send, sel};
        let view = webview.inner() as *mut AnyObject;
        let config: *mut AnyObject = msg_send![view, configuration];
        let pool: *mut AnyObject = msg_send![config, processPool];
        let register: Sel = sel!(_registerURLSchemeAsSecure:);
        let available: bool = msg_send![pool, respondsToSelector: register];
        if !available {
            shell_log::write("this macOS cannot mark lp-local as secure; https pages may not reach the local service");
            return;
        }
        let scheme = objc2_foundation::NSString::from_str("lp-local");
        let _: () = msg_send![pool, _registerURLSchemeAsSecure: &*scheme];
    });
    if let Err(err) = result {
        shell_log::write(&format!("could not mark lp-local as secure: {err}"));
    }
}

// Shows a URL in the focused window, or in a new window.
fn show(app: &AppHandle, target: Target, url: Url) {
    match target {
        Target::Current => {
            let Some(window) = focused_window(app) else {
                if let Err(err) = open_window(app, url) {
                    shell_log::write(&format!("could not open a window: {err}"));
                }
                return;
            };
            match window.navigate(url) {
                Ok(()) => {
                    // The window may be hidden in the tray.
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                Err(err) => shell_log::write(&format!("navigation failed: {err}")),
            }
        }
        Target::NewWindow => match open_window(app, url) {
            Ok(window) => {
                if let Err(err) = window.set_focus() {
                    shell_log::write(&format!("could not focus the window: {err}"));
                }
            }
            Err(err) => shell_log::write(&format!("could not open a window: {err}")),
        },
    }
}

// A librepaper:// link counts, though the deep-link plugin opens it: at
// startup and on a second launch alike.
fn has_action(args: &[String]) -> bool {
    args.iter().any(|arg| {
        matches!(
            arg.as_str(),
            "--open" | "--settings" | "--server" | "--debug"
        ) || arg.starts_with("librepaper://")
    })
}

// A build run from a Cargo target directory is a dev or demo build. It leaves
// the librepaper:// handler to the installed app.
fn built_in_place() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent()?.parent().map(|dir| dir.ends_with("target")))
        .unwrap_or(false)
}

// Whether the executable comes from the Nix store, where the package installs
// its own librepaper:// handler.
fn in_nix_store(exe: &std::path::Path) -> bool {
    exe.starts_with("/nix/store")
}

fn handle_args(app: &AppHandle, target: Target, args: &[String]) {
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--open" => {
                if let Some(raw) = args.next() {
                    open(app, target, raw);
                }
            }
            "--settings" => {
                if let Some(mut url) = first_server(app) {
                    url.set_fragment(Some("settings=local"));
                    show(app, target, url);
                }
            }
            "--server" => {
                if let Some(url) = args.next().and_then(|raw| servers::accepted(raw)) {
                    add_server(app, target, url);
                }
            }
            // The inspector only turns on at launch, so a second launch can only say so.
            "--debug" => {
                if matches!(target, Target::NewWindow) {
                    shell_log::write(
                        "--debug needs a fresh start: quit LibrePaper and run it again",
                    );
                    notice::show(
                        app,
                        "To use --debug, quit LibrePaper and start it again from the terminal.",
                        8000,
                    );
                }
            }
            _ => {}
        }
    }
}

// Only librepaper://open?url=<URL> and
// librepaper://signin?origin=<O>&code=<C>&attempt=<A> are accepted. Every other
// link is ignored. A sign-in link never goes through the server prompt: it only
// completes a sign-in this shell started.
fn deep_link(app: &AppHandle, target: Target, raw: &str) {
    if let Some((origin, code, attempt)) = signin::parse_link(raw) {
        finish_sign_in(app, &origin, &code, &attempt);
        return;
    }
    let Ok(link) = Url::parse(raw) else {
        return;
    };
    if link.scheme() != "librepaper" || link.host_str() != Some("open") {
        return;
    }
    if let Some((_, url)) = link.query_pairs().find(|pair| pair.0 == "url") {
        open(app, target, &url);
    }
}

// Takes the window a sign-in was started from to the finish page. If that window
// is gone, the focused window or a new one takes it. The waiting sign-in is
// removed only once the page has been handed over, so a failed navigation can
// be retried from the app. The link must name the waiting attempt by its
// challenge; a link for an earlier attempt is ignored and nothing is removed.
fn finish_sign_in(app: &AppHandle, origin: &str, code: &str, attempt: &str) {
    let signins = app.state::<signin::SignIns>();
    let Some(pending) = signins.peek(origin) else {
        shell_log::write(&format!(
            "ignored a sign-in link for {origin}: no sign-in is waiting"
        ));
        return;
    };
    if signin::challenge(&pending.verifier) != attempt {
        shell_log::write(&format!(
            "ignored a sign-in link for an earlier attempt at {origin}"
        ));
        return;
    }
    let Some(url) = signin::finish_url(origin, code, &pending.verifier, &pending.next) else {
        shell_log::write("could not build the sign-in finish address");
        return;
    };
    match app.get_webview_window(&pending.label) {
        Some(window) => {
            if let Err(err) = window.navigate(url) {
                shell_log::write(&format!("navigation failed: {err}"));
                return;
            }
            signins.remove(origin);
            let _ = window.show();
            let _ = window.set_focus();
        }
        None => {
            show(app, Target::Current, url);
            signins.remove(origin);
        }
    }
}

// A link to a server that is not listed asks first. If the user allows it, the
// server becomes the default and the linked document opens.
fn open(app: &AppHandle, target: Target, raw: &str) {
    let Some(url) = servers::accepted(raw) else {
        return;
    };
    let origin = url.origin().ascii_serialization();
    if trusted(app, &origin) {
        show(app, target, url);
        return;
    }
    shell_log::write(&format!(
        "a link asks for {origin}, which is not a listed server"
    ));
    if ASKING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        shell_log::write(&format!(
            "ignored a link to {origin}: a server prompt is already open"
        ));
        return;
    }
    let Ok(root) = Url::parse(&format!("{origin}/")) else {
        ASKING.store(false, Ordering::SeqCst);
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let intro = "A link asks to open a document on another server.";
        if confirm_server(&app, &root, Some(intro)).await {
            app.state::<Service>().switch(&root).await;
            let main = app.clone();
            let result = app.run_on_main_thread(move || show(&main, target, url));
            if let Err(err) = result {
                shell_log::write(&format!("could not open a window: {err}"));
            }
        } else {
            notice::show(
                &app,
                &format!("{origin} is not one of your servers, so the link was not opened."),
                8000,
            );
        }
        ASKING.store(false, Ordering::SeqCst);
    });
}

// Asks before a new server is used, then makes it the default. The caller starts
// the local service for it, since the service accepts one site.
async fn confirm_server(app: &AppHandle, root: &Url, intro: Option<&str>) -> bool {
    let shown = root.origin().ascii_serialization();
    let question = format!(
        "Use {shown} as your LibrePaper server?\n\nThe app opens {shown} now and every time it starts. That server can use this computer's tools through the app, so only choose a server you trust."
    );
    let message = match intro {
        Some(intro) => format!("{intro}\n\n{question}"),
        None => question,
    };
    let asked = app.clone();
    let allowed = tauri::async_runtime::spawn_blocking(move || {
        asked
            .dialog()
            .message(message)
            .title("Use another server")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Use this server".into(),
                "Cancel".into(),
            ))
            .blocking_show()
    })
    .await
    .unwrap_or(false);
    if !allowed {
        return false;
    }
    remember_default(app, root);
    true
}

// Makes the server the default and saves it, so the app opens it from now on.
fn remember_default(app: &AppHandle, root: &Url) {
    let shell = app.state::<Shell>();
    let mut servers = shell.servers.lock().expect("server list lock");
    servers.make_default(root);
    if let Err(err) = servers.save(app) {
        shell_log::write(&format!("could not save desktop.json: {err}"));
    }
}

// The dialog blocks, so it runs off the main thread.
fn add_server(app: &AppHandle, target: Target, url: Url) {
    let origin = url.origin().ascii_serialization();
    if trusted(app, &origin) {
        show(app, target, url);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let question = format!(
            "Allow {origin} to use this computer's tools through the LibrePaper desktop app?"
        );
        let allowed = app
            .dialog()
            .message(question)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Allow".into(),
                "Cancel".into(),
            ))
            .blocking_show();
        if !allowed {
            return;
        }
        {
            let shell = app.state::<Shell>();
            let mut servers = shell.servers.lock().expect("server list lock");
            servers.add(&url);
            if let Err(err) = servers.save(&app) {
                shell_log::write(&format!("could not save desktop.json: {err}"));
            }
        }
        show(&app, target, url);
    });
}

fn first_server(app: &AppHandle) -> Option<Url> {
    let shell = app.state::<Shell>();
    let servers = shell.servers.lock().expect("server list lock");
    servers.first()
}

fn trusted(app: &AppHandle, origin: &str) -> bool {
    let shell = app.state::<Shell>();
    let servers = shell.servers.lock().expect("server list lock");
    servers.trusted(origin)
}

// The origin of the page the window shows, which decides what the page may ask.
fn page_origin(app: &AppHandle, label: &str) -> Option<String> {
    let window = app.get_webview_window(label)?;
    Some(window.url().ok()?.origin().ascii_serialization())
}

// The page polls the shell, so a refusal would repeat every few seconds. Each
// distinct line is written once per run.
static REFUSALS: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn log_refusal(line: String) {
    if let Ok(mut seen) = REFUSALS.lock() {
        if seen.contains(&line) {
            return;
        }
        seen.push(line.clone());
    }
    shell_log::write(&line);
}

fn serve(app: &AppHandle, label: String, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let Some(origin) = serve_origin(app, &label) else {
        log_refusal(format!(
            "refused an lp-local request from window {label}: it has no page"
        ));
        return responder.respond(forbidden());
    };
    // The offline page may ask for one route only: the server switch.
    let bundled = origin == app_origin();
    if !trusted(app, &origin) && !(bundled && request.uri().path() == "/shell/server") {
        log_refusal(format!(
            "refused {origin}: it is not a trusted server; trusted servers are listed in desktop.json"
        ));
        return responder.respond(with_origin(forbidden(), &origin));
    }

    // Documents render in cross-origin frames inside the trusted page, so a
    // request must name the trusted origin itself. Frame and image loads send
    // no Origin, and only GET and HEAD may pass without one.
    let allowed = match request.headers().get(header::ORIGIN) {
        Some(sent) => sent.to_str().is_ok_and(|sent| sent == origin),
        None => matches!(*request.method(), Method::GET | Method::HEAD),
    };
    if !allowed {
        let sent = request
            .headers()
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("none");
        log_refusal(format!(
            "refused a {} {} request from {origin}: its Origin header was {sent}",
            request.method(),
            request.uri().path()
        ));
        return responder.respond(with_origin(forbidden(), &origin));
    }

    if request.method() == Method::OPTIONS {
        let mut res = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .body(Vec::new())
            .expect("an empty response is valid");
        res.headers_mut().insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, POST, PUT, DELETE"),
        );
        res.headers_mut().insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("content-type, if-none-match"),
        );
        return responder.respond(with_origin(res, &origin));
    }

    // The shortcut in the page asks for a new window. Windows are built on
    // the main thread, so the request is handed over.
    if request.method() == Method::POST && request.uri().path() == "/shell/new-window" {
        let main = app.clone();
        if let Err(err) = app.run_on_main_thread(move || {
            if let Some(url) = first_server(&main) {
                show(&main, Target::NewWindow, url);
            }
        }) {
            shell_log::write(&format!("could not open a window: {err}"));
        }
        let res = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .body(Vec::new())
            .expect("an empty response is valid");
        return responder.respond(with_origin(res, &origin));
    }

    // The shortcut in the page closes its own window. Windows are closed on
    // the main thread, like the ones it opens.
    if request.method() == Method::POST && request.uri().path() == "/shell/close-window" {
        let main = app.clone();
        let label = label.clone();
        if let Err(err) = app.run_on_main_thread(move || {
            if let Some(window) = main.get_webview_window(&label) {
                let _ = window.close();
            }
        }) {
            shell_log::write(&format!("could not close a window: {err}"));
        }
        let res = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .body(Vec::new())
            .expect("an empty response is valid");
        return responder.respond(with_origin(res, &origin));
    }

    // The File menu's Quit in the page quits the whole app. RunEvent::Exit stops the service.
    if request.method() == Method::POST && request.uri().path() == "/shell/quit" {
        let main = app.clone();
        if let Err(err) = app.run_on_main_thread(move || main.exit(0)) {
            shell_log::write(&format!("could not quit: {err}"));
        }
        let res = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .body(Vec::new())
            .expect("an empty response is valid");
        return responder.respond(with_origin(res, &origin));
    }

    // Linux only: a file the shell took from a drop. The request must name the
    // trusted origin, because a frame or image load must not read local files.
    #[cfg(target_os = "linux")]
    if request.method() == Method::GET {
        if let Some(rest) = request.uri().path().strip_prefix("/shell/dropped/") {
            if request.headers().get(header::ORIGIN).is_none() {
                return responder.respond(forbidden());
            }
            let path = rest.split_once('/').and_then(|(token, index)| {
                let token = token.parse::<u64>().ok()?;
                let index = index.parse::<usize>().ok()?;
                app.state::<drop::Dropped>().take(token, index)
            });
            let Some(path) = path else {
                let res = json_error(StatusCode::NOT_FOUND, "no such file");
                return responder.respond(with_origin(res, &origin));
            };
            tauri::async_runtime::spawn_blocking(move || {
                let res = match std::fs::read(&path) {
                    Ok(bytes) => Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "application/octet-stream")
                        .body(bytes)
                        .expect("the file response is valid"),
                    Err(err) => {
                        shell_log::write(&format!("could not read a dropped file: {err}"));
                        json_error(StatusCode::INTERNAL_SERVER_ERROR, "could not read the file")
                    }
                };
                responder.respond(with_origin(res, &origin));
            });
            return;
        }
    }

    // The zoom shortcuts in the page. Every window takes the new level.
    let zoom_step = match request.uri().path() {
        "/shell/zoom-in" => Some(zoom::Step::In),
        "/shell/zoom-out" => Some(zoom::Step::Out),
        "/shell/zoom-reset" => Some(zoom::Step::Reset),
        _ => None,
    };
    if let Some(step) = zoom_step.filter(|_| request.method() == Method::POST) {
        let main = app.clone();
        if let Err(err) =
            app.run_on_main_thread(move || main.state::<zoom::Zoom>().apply(&main, step))
        {
            shell_log::write(&format!("could not zoom: {err}"));
        }
        let res = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .body(Vec::new())
            .expect("an empty response is valid");
        return responder.respond(with_origin(res, &origin));
    }

    // The level now. The init script carries the level the window opened at,
    // which is stale for a page loaded after a later zoom.
    if request.method() == Method::GET && request.uri().path() == "/shell/zoom" {
        let body = serde_json::json!({ "zoom": app.state::<zoom::Zoom>().get() })
            .to_string()
            .into_bytes();
        let res = Response::builder()
            .header(header::CONTENT_TYPE, "application/json")
            .body(body)
            .expect("the zoom response is valid");
        return responder.respond(with_origin(res, &origin));
    }

    // Copies the report to the clipboard. The page only learns that it was copied.
    if request.method() == Method::POST && request.uri().path() == "/shell/diagnostics" {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let res = match copy_diagnostics(&app).await {
                Ok(()) => no_content(),
                Err(err) => {
                    let error = format!("Could not copy the diagnostics: {err}");
                    json_error(StatusCode::INTERNAL_SERVER_ERROR, &error)
                }
            };
            responder.respond(with_origin(res, &origin));
        });
        return;
    }

    // Builds the report the page shows, with the desktop part scrubbed.
    if request.method() == Method::POST && request.uri().path() == "/shell/diagnostics-report" {
        tauri::async_runtime::spawn(async move {
            let res = match diagnostics_text().await {
                Ok(text) => {
                    let body = serde_json::json!({ "text": text }).to_string().into_bytes();
                    Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(body)
                        .expect("the report response is valid")
                }
                Err(err) => {
                    let error = format!("Could not build the diagnostics: {err}");
                    json_error(StatusCode::INTERNAL_SERVER_ERROR, &error)
                }
            };
            responder.respond(with_origin(res, &origin));
        });
        return;
    }

    // The page's theme choice, sent at start and on every change. Every window
    // takes it so the title bar matches the page.
    if request.method() == Method::POST && request.uri().path() == "/shell/theme" {
        let choice = serde_json::from_slice::<serde_json::Value>(request.body())
            .ok()
            .and_then(|body| body["theme"].as_str()?.parse::<theme::Choice>().ok());
        let Some(choice) = choice else {
            let res = json_error(
                StatusCode::BAD_REQUEST,
                "The theme must be system, light or dark.",
            );
            return responder.respond(with_origin(res, &origin));
        };
        let main = app.clone();
        if let Err(err) =
            app.run_on_main_thread(move || main.state::<theme::Theme>().set(&main, choice))
        {
            shell_log::write(&format!("could not set the theme: {err}"));
        }
        return responder.respond(with_origin(no_content(), &origin));
    }
    // The page's choice for what closing the last window does.
    if request.method() == Method::POST && request.uri().path() == "/shell/close" {
        let choice = serde_json::from_slice::<serde_json::Value>(request.body())
            .ok()
            .and_then(|body| body["close"].as_str()?.parse::<tray::Close>().ok());
        let Some(choice) = choice else {
            let res = json_error(
                StatusCode::BAD_REQUEST,
                "The close choice must be quit or tray.",
            );
            return responder.respond(with_origin(res, &origin));
        };
        app.state::<tray::CloseChoice>().set(app, choice);
        return responder.respond(with_origin(no_content(), &origin));
    }
    // The page's Update now button. A self-updating install runs the check
    // here. Other installs get the way to update, which the page shows.
    if request.method() == Method::POST && request.uri().path() == "/shell/check-update" {
        let via = updater::via();
        if via == updater::Via::Updater {
            updater::check_now(app.clone());
        }
        let body = serde_json::json!({ "via": via.as_str() })
            .to_string()
            .into_bytes();
        let res = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .body(body)
            .expect("the update response is valid");
        return responder.respond(with_origin(res, &origin));
    }
    // A system notification from the page, such as automatic Git sync pausing.
    if request.method() == Method::POST && request.uri().path() == "/shell/notify" {
        let payload = serde_json::from_slice::<serde_json::Value>(request.body()).ok();
        let fields = payload
            .as_ref()
            .and_then(|body| Some((body["title"].as_str()?, body["body"].as_str()?)));
        let valid = fields.filter(|(title, text)| {
            !title.trim().is_empty() && title.chars().count() <= 120 && text.chars().count() <= 400
        });
        let Some((title, text)) = valid else {
            let res = json_error(
                StatusCode::BAD_REQUEST,
                "A notification needs a title of at most 120 characters and a body of at most 400.",
            );
            return responder.respond(with_origin(res, &origin));
        };
        let (title, text) = (title.to_string(), text.to_string());
        let main = app.clone();
        if let Err(err) = app.run_on_main_thread(move || {
            if let Err(err) = main.notification().builder().title(title).body(text).show() {
                shell_log::write(&format!("could not show a notification: {err}"));
            }
        }) {
            shell_log::write(&format!("could not show a notification: {err}"));
        }
        return responder.respond(with_origin(no_content(), &origin));
    }
    // Opens the service's log folder in the file manager.
    if request.method() == Method::POST && request.uri().path() == "/shell/open-logs" {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let opened: Result<(), String> = match service::diagnostics(&["--log-dir"]).await {
                Ok(out) => app
                    .opener()
                    .open_path(out.trim(), None::<&str>)
                    .map_err(|err| err.to_string()),
                Err(err) => Err(err),
            };
            let res = match opened {
                Ok(()) => no_content(),
                Err(err) => {
                    let error = format!("Could not open the log folder: {err}");
                    json_error(StatusCode::INTERNAL_SERVER_ERROR, &error)
                }
            };
            responder.respond(with_origin(res, &origin));
        });
        return;
    }

    // Saves the compiled PDF the page posts to a stable file in the cache, and
    // opens it with the system viewer when open=1. Later compiles post open=0
    // and only rewrite the file, so a viewer that watches the file reloads it.
    if request.method() == Method::POST && request.uri().path() == "/shell/open-pdf" {
        let mut name = None;
        let mut open = false;
        for pair in request.uri().query().unwrap_or("").split('&') {
            match pair.split_once('=') {
                Some(("name", value)) => name = Some(value.to_string()),
                Some(("open", value)) => open = value == "1",
                _ => {}
            }
        }
        let valid_name = name.filter(|name| {
            (1..=80).contains(&name.chars().count())
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        });
        let Some(name) = valid_name else {
            let res = json_error(
                StatusCode::BAD_REQUEST,
                "The PDF name must be 1 to 80 letters, digits, underscores or hyphens.",
            );
            return responder.respond(with_origin(res, &origin));
        };
        if !request.body().starts_with(b"%PDF-") || request.body().len() > 512 * 1024 * 1024 {
            let res = json_error(
                StatusCode::BAD_REQUEST,
                "The body must be a PDF of at most 512 MiB.",
            );
            return responder.respond(with_origin(res, &origin));
        }
        let body = request.into_body();
        let app = app.clone();
        // Writing a large PDF blocks, so it runs off the async workers.
        tauri::async_runtime::spawn_blocking(move || {
            let res = match save_pdf(&app, &name, &body, open) {
                Ok(()) => no_content(),
                Err(res) => res,
            };
            responder.respond(with_origin(res, &origin));
        });
        return;
    }

    // The servers the switch dialog lists, with the one the app opens first.
    if request.method() == Method::GET && request.uri().path() == "/shell/servers" {
        let body = {
            let shell = app.state::<Shell>();
            let servers = shell.servers.lock().expect("server list lock");
            let current = servers
                .first()
                .map(|url| url.origin().ascii_serialization());
            serde_json::json!({ "current": current, "servers": servers.listed() })
                .to_string()
                .into_bytes()
        };
        let res = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .body(body)
            .expect("the servers response is valid");
        return responder.respond(with_origin(res, &origin));
    }

    // Switches the app to another server, after a native confirmation.
    if request.method() == Method::POST && request.uri().path() == "/shell/server" {
        let Ok(choice) = serde_json::from_slice::<ServerChoice>(request.body()) else {
            let res = json_error(StatusCode::BAD_REQUEST, "The body must be JSON.");
            return responder.respond(with_origin(res, &origin));
        };
        let url = servers::accepted(choice.url.trim())
            .and_then(|url| Url::parse(&format!("{}/", url.origin().ascii_serialization())).ok());
        let Some(url) = url else {
            let res = json_error(
                StatusCode::BAD_REQUEST,
                "Enter the server's address, starting with https://",
            );
            return responder.respond(with_origin(res, &origin));
        };
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if trusted(&app, &url.origin().ascii_serialization()) {
                // A listed server was already trusted, so it is not asked about again.
                remember_default(&app, &url);
            } else if !confirm_server(&app, &url, None).await {
                let res = json_error(StatusCode::FORBIDDEN, "The server was not changed.");
                return responder.respond(with_origin(res, &origin));
            }
            responder.respond(with_origin(no_content(), &origin));
            // The service accepts one site, so it is started for the new server.
            app.state::<Service>().switch(&url).await;
            // The window that asked is moved to the new server.
            let nav = app.clone();
            let result = app.run_on_main_thread(move || {
                if let Some(window) = nav.get_webview_window(&label) {
                    if let Err(err) = window.navigate(url) {
                        shell_log::write(&format!("navigation failed: {err}"));
                    }
                }
            });
            if let Err(err) = result {
                shell_log::write(&format!("navigation failed: {err}"));
            }
        });
        return;
    }

    // Every other route is for trusted servers. The offline page stops here.
    if bundled {
        return responder.respond(forbidden());
    }

    // The page's provider sign-in starts. The shell registers the attempt for
    // this origin and answers with its challenge. The browser is not opened
    // here: the page opens it on the next call, once it has registered the
    // attempt with the server.
    if request.method() == Method::POST && request.uri().path() == "/shell/sign-in" {
        let start = serde_json::from_slice::<SignInStart>(request.body()).ok();
        let Some(start) = start.filter(|start| signin::valid_provider(&start.provider)) else {
            let res = json_error(
                StatusCode::BAD_REQUEST,
                "The sign-in needs a provider id and a next path.",
            );
            return responder.respond(with_origin(res, &origin));
        };
        let next = signin::clean_next(&start.next);
        let challenge =
            app.state::<signin::SignIns>()
                .begin(&origin, &label, &start.provider, &next);
        let body = serde_json::json!({ "challenge": challenge })
            .to_string()
            .into_bytes();
        let res = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .body(body)
            .expect("the challenge response is valid");
        return responder.respond(with_origin(res, &origin));
    }
    // The page opens the system browser at the login page for the waiting
    // sign-in. Opening it again uses the same verifier and challenge.
    if request.method() == Method::POST && request.uri().path() == "/shell/sign-in/open" {
        // Only the window that started the sign-in may reopen or finish it; a
        // newer start from another window has taken its place.
        let pending = app
            .state::<signin::SignIns>()
            .peek(&origin)
            .filter(|pending| pending.label == label);
        let Some(pending) = pending else {
            let res = json_error(StatusCode::CONFLICT, "No sign-in is waiting.");
            return responder.respond(with_origin(res, &origin));
        };
        let started = signin::start_url(
            &origin,
            &pending.provider,
            &pending.next,
            &signin::challenge(&pending.verifier),
        );
        let opened = match started {
            Some(url) => app
                .opener()
                .open_url(url.as_str(), None::<&str>)
                .map_err(|err| err.to_string()),
            None => Err("the sign-in address could not be built".to_string()),
        };
        if let Err(err) = opened {
            shell_log::write(&format!("could not start the sign-in: {err}"));
            let res = json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not open the browser.",
            );
            return responder.respond(with_origin(res, &origin));
        }
        return responder.respond(with_origin(no_content(), &origin));
    }
    // The page's sign-in finished in the browser, which handed back a code.
    // The requesting window is taken to the finish page, and the reply waits
    // for that navigation. The pending sign-in is removed only after it worked.
    if request.method() == Method::POST && request.uri().path() == "/shell/sign-in/finish" {
        let finish = serde_json::from_slice::<SignInFinish>(request.body()).ok();
        let Some(finish) = finish.filter(|finish| signin::valid_code(&finish.code)) else {
            let res = json_error(
                StatusCode::BAD_REQUEST,
                "The sign-in code must be 64 lowercase hex characters.",
            );
            return responder.respond(with_origin(res, &origin));
        };
        let pending = app
            .state::<signin::SignIns>()
            .peek(&origin)
            .filter(|pending| pending.label == label);
        let Some(pending) = pending else {
            let res = json_error(StatusCode::CONFLICT, "No sign-in is waiting.");
            return responder.respond(with_origin(res, &origin));
        };
        let Some(url) = signin::finish_url(&origin, &finish.code, &pending.verifier, &pending.next)
        else {
            let res = json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not finish the sign-in.",
            );
            return responder.respond(with_origin(res, &origin));
        };
        // The wait runs on its own thread. This handler is called from the
        // webview's callback, which runs on the main thread on the desktop
        // platforms, and the navigation itself has to run on the main thread,
        // so blocking here would stop it from ever running.
        let app = app.clone();
        std::thread::spawn(move || {
            let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
            let main = app.clone();
            let queued = app.run_on_main_thread(move || {
                let result = match main.get_webview_window(&label) {
                    Some(window) => window.navigate(url).map_err(|err| err.to_string()),
                    None => Err("the window that started the sign-in is gone".to_string()),
                };
                let _ = tx.send(result);
            });
            let result = match queued {
                Err(err) => Err(err.to_string()),
                Ok(()) => rx
                    .recv_timeout(std::time::Duration::from_secs(10))
                    .unwrap_or_else(|err| Err(err.to_string())),
            };
            let res = match result {
                Ok(()) => {
                    app.state::<signin::SignIns>().remove(&origin);
                    no_content()
                }
                Err(err) => {
                    shell_log::write(&format!("navigation failed: {err}"));
                    json_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Could not finish the sign-in.",
                    )
                }
            };
            responder.respond(with_origin(res, &origin));
        });
        return;
    }
    // The page gave up on its sign-in. Only the window that started it may drop it.
    if request.method() == Method::POST && request.uri().path() == "/shell/sign-in/cancel" {
        app.state::<signin::SignIns>().cancel(&origin, &label);
        return responder.respond(with_origin(no_content(), &origin));
    }

    let (parts, body) = request.into_parts();
    let prompt = match prompt_for(&origin, &parts.method, parts.uri.path(), &body) {
        Ok(prompt) => prompt,
        Err(res) => return responder.respond(with_origin(*res, &origin)),
    };
    let forward = Forward {
        method: parts.method,
        path: parts
            .uri
            .path_and_query()
            .map_or("/", |path| path.as_str())
            .to_string(),
        origin: origin.clone(),
        content_type: parts.headers.get(header::CONTENT_TYPE).cloned(),
        body,
        shell_answer: None,
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // The page is a remote site, so the shell asks before it lets the page
        // choose which command renders a document, or adds an agent that
        // LibrePaper runs.
        if let Some(Prompt {
            title,
            message,
            refused,
        }) = prompt
        {
            let asked = app.clone();
            let allowed = tauri::async_runtime::spawn_blocking(move || {
                asked
                    .dialog()
                    .message(message)
                    .title(title)
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        "Allow".into(),
                        "Cancel".into(),
                    ))
                    .blocking_show()
            })
            .await
            .unwrap_or(false);
            if !allowed {
                let res = json_error(StatusCode::FORBIDDEN, refused);
                return responder.respond(with_origin(res, &origin));
            }
        }
        let res = match forward_asking(&app, forward).await {
            Ok(res) => res,
            Err(detail) => unavailable(&detail),
        };
        responder.respond(with_origin(res, &origin));
    });
}

// The helper refuses a Git remote the person has not allowed yet with a 403
// "ask". This shell shows that question in a dialog and, on Allow, sends the
// same request once more with the id as X-LibrePaper-Shell-Answer. The page
// cannot answer for the person, because only the shell can add that header, so
// the "ask" body is never relayed to the page. One dialog is open at a time,
// and an "ask" answer to the retry is relayed as a refusal.
static ASK_OPEN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn forward_asking(
    app: &AppHandle,
    mut forward: Forward,
) -> Result<Response<Vec<u8>>, String> {
    let service = app.state::<Service>();
    let first = service.forward(&forward).await?;
    let Some((ask, question)) = ask_of(&first) else {
        return Ok(first);
    };
    let Ok(_open) = ASK_OPEN.try_lock() else {
        return Ok(json_error(
            StatusCode::CONFLICT,
            "A dialog is already open on this computer.",
        ));
    };
    let asked = app.clone();
    let allowed = tauri::async_runtime::spawn_blocking(move || {
        asked
            .dialog()
            .message(question)
            .title("LibrePaper")
            .kind(MessageDialogKind::Info)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Allow".into(),
                "Cancel".into(),
            ))
            .blocking_show()
    })
    .await
    .unwrap_or(false);
    if !allowed {
        return Ok(remote_refused_response());
    }
    forward.shell_answer = Some(ask);
    let second = service.forward(&forward).await?;
    if ask_of(&second).is_some() {
        return Ok(remote_refused_response());
    }
    Ok(second)
}

// The id and question of a 403 "ask" answer from the helper, or None.
fn ask_of(res: &Response<Vec<u8>>) -> Option<(String, String)> {
    if res.status() != StatusCode::FORBIDDEN {
        return None;
    }
    let body: serde_json::Value = serde_json::from_slice(res.body()).ok()?;
    if body["reason"].as_str() != Some("ask") {
        return None;
    }
    Some((
        body["ask"].as_str()?.to_owned(),
        body["question"].as_str()?.to_owned(),
    ))
}

// The refusal the page gets when the person does not allow the Git remote.
fn remote_refused_response() -> Response<Vec<u8>> {
    let body = serde_json::json!({
        "reason": "remote-not-allowed",
        "error": "The Git remote was not allowed on this computer.",
    })
    .to_string()
    .into_bytes();
    Response::builder()
        .status(StatusCode::FORBIDDEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(body)
        .expect("the refusal response is valid")
}

#[derive(serde::Deserialize)]
struct ServerChoice {
    url: String,
}

#[derive(serde::Deserialize)]
struct SignInStart {
    provider: String,
    next: String,
}

#[derive(serde::Deserialize)]
struct SignInFinish {
    code: String,
}

// The body of `PUT renderers/<format>.<output>`: a whole command and the
// file it leaves behind, or a reset to the built-in default. The service
// reads the same shape and refuses a reset that also carries a command.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct RendererChange {
    command: Option<Vec<String>>,
    result: Option<String>,
    #[serde(default)]
    reset: bool,
}

#[derive(serde::Deserialize)]
struct AgentDeclaration {
    label: String,
    #[serde(default)]
    command: Vec<String>,
}

// A confirmation's title and message, and the refusal sent when the person cancels.
struct Prompt {
    title: String,
    message: String,
    refused: &'static str,
}

// Returns the confirmation a request needs, or None for any request that
// does not change a render command or add an agent.
fn prompt_for(
    origin: &str,
    method: &Method,
    path: &str,
    body: &[u8],
) -> Result<Option<Prompt>, Box<Response<Vec<u8>>>> {
    if path.contains('\\') {
        return Err(Box::new(json_error(
            StatusCode::BAD_REQUEST,
            "backslashes are not allowed in paths",
        )));
    }
    let local = route(path, "/librepaper/local");
    if *method == Method::PUT && local.first() == Some(&"renderers") {
        return renderer_prompt(origin, &local, body);
    }
    let api = route(path, "/companion/api");
    if *method == Method::POST && api == ["agents"] {
        return agent_prompt(origin, body).map(Some);
    }
    Ok(None)
}

// Splits the path the way the local service routes it, empty segments
// dropped, so a doubled slash cannot reach a route without the prompt.
fn route<'a>(path: &'a str, prefix: &str) -> Vec<&'a str> {
    path.strip_prefix(prefix)
        .map(|rest| {
            rest.split('/')
                .filter(|segment| !segment.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

// A reset needs no confirmation: it returns the command to the built-in
// default. Anything that sets a command shows the whole of it first.
fn renderer_prompt(
    origin: &str,
    route: &[&str],
    body: &[u8],
) -> Result<Option<Prompt>, Box<Response<Vec<u8>>>> {
    let key = if route.len() == 2 { route[1] } else { "" };
    if key.is_empty() {
        return Err(Box::new(json_error(
            StatusCode::BAD_REQUEST,
            "unknown renderer",
        )));
    }
    let Ok(change) = serde_json::from_slice::<RendererChange>(body) else {
        return Err(Box::new(json_error(
            StatusCode::BAD_REQUEST,
            "the body must be JSON",
        )));
    };
    if change.reset {
        if change.command.is_some() || change.result.is_some() {
            return Err(Box::new(json_error(
                StatusCode::BAD_REQUEST,
                "a reset carries no command",
            )));
        }
        return Ok(None);
    }
    let (Some(command), Some(result)) = (change.command, change.result) else {
        return Err(Box::new(json_error(
            StatusCode::BAD_REQUEST,
            "a renderer needs a command and a result",
        )));
    };
    let command = command
        .iter()
        .map(|argument| display_argument(argument))
        .collect::<Vec<_>>()
        .join(" ");
    Ok(Some(Prompt {
        title: format!("Change the {key} command"),
        message: format!(
            "{origin} wants LibrePaper to render {key} by running:\n\n{command}\n\nIt reads the result from {result}. Only allow this if you asked for it."
        ),
        refused: "The command was not changed.",
    }))
}

// One argument as the person should read it: quoted when it is empty or
// holds whitespace or a quote, so the boundaries between arguments stay
// visible.
fn display_argument(argument: &str) -> String {
    if argument.is_empty()
        || argument.contains(|c: char| c.is_whitespace() || c == '"' || c == '\'')
    {
        format!(
            "\"{}\"",
            argument.replace('\\', "\\\\").replace('"', "\\\"")
        )
    } else {
        argument.to_string()
    }
}

fn agent_prompt(origin: &str, body: &[u8]) -> Result<Prompt, Box<Response<Vec<u8>>>> {
    let Ok(AgentDeclaration { label, command }) = serde_json::from_slice::<AgentDeclaration>(body)
    else {
        return Err(Box::new(json_error(
            StatusCode::BAD_REQUEST,
            "the body must be JSON",
        )));
    };
    let command = command.join(" ");
    let message = format!(
        "{origin} wants to add an agent named \"{label}\" that runs:\n\n{command}\n\nLibrePaper runs this program on your computer whenever the agent starts. Only allow this if you asked for it."
    );
    Ok(Prompt {
        title: "Add an agent".to_string(),
        message,
        refused: "The agent was not added.",
    })
}

// Numbers the part files so each request writes its own part file, and
// overlapping requests never share one.
static PART: AtomicU64 = AtomicU64::new(0);

// Writes the PDF to a part file and renames it into place, so a viewer never
// reads a half-written file. Each request writes its own part file, so
// overlapping requests never share one. Viewers that lock an open file make the
// rename fail, which the page is told to resolve by closing the file in that viewer.
fn save_pdf(app: &AppHandle, name: &str, body: &[u8], open: bool) -> Result<(), Response<Vec<u8>>> {
    let dir = app
        .path()
        .app_cache_dir()
        .map(|dir| dir.join("previews"))
        .map_err(|err| {
            shell_log::write(&format!("could not find the cache folder: {err}"));
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not find the cache folder.",
            )
        })?;
    std::fs::create_dir_all(&dir).map_err(|err| {
        shell_log::write(&format!("could not create {}: {err}", dir.display()));
        json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not create the preview folder.",
        )
    })?;
    let part = dir.join(format!(
        "{name}.{}.pdf.part",
        PART.fetch_add(1, Ordering::Relaxed)
    ));
    let pdf = dir.join(format!("{name}.pdf"));
    std::fs::write(&part, body).map_err(|err| {
        shell_log::write(&format!("could not write {}: {err}", part.display()));
        json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not write the PDF.",
        )
    })?;
    if let Err(err) = std::fs::rename(&part, &pdf) {
        shell_log::write(&format!("could not replace {}: {err}", pdf.display()));
        let _ = std::fs::remove_file(&part);
        return Err(if err.kind() == std::io::ErrorKind::PermissionDenied {
            json_error(
                StatusCode::CONFLICT,
                "The PDF is open in another program that locks it. Close it there and try again.",
            )
        } else {
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not replace the PDF.",
            )
        });
    }
    if open {
        app.opener()
            .open_path(pdf.to_string_lossy().into_owned(), None::<&str>)
            .map_err(|err| {
                shell_log::write(&format!("could not open {}: {err}", pdf.display()));
                let error = format!("Could not open the PDF: {err}");
                json_error(StatusCode::INTERNAL_SERVER_ERROR, &error)
            })?;
    }
    Ok(())
}

fn with_origin(mut res: Response<Vec<u8>>, origin: &str) -> Response<Vec<u8>> {
    if let Ok(value) = HeaderValue::from_str(origin) {
        res.headers_mut()
            .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
    }
    res.headers_mut()
        .insert(header::VARY, HeaderValue::from_static("Origin"));
    res
}

fn no_content() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .body(Vec::new())
        .expect("an empty response is valid")
}

fn forbidden() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::FORBIDDEN)
        .body(Vec::new())
        .expect("an empty response is valid")
}

fn json_error(status: StatusCode, error: &str) -> Response<Vec<u8>> {
    let body = serde_json::json!({ "error": error })
        .to_string()
        .into_bytes();
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .body(body)
        .expect("the error response is valid")
}

fn unavailable(detail: &str) -> Response<Vec<u8>> {
    let body = serde_json::json!({ "error": "local service unavailable", "detail": detail })
        .to_string()
        .into_bytes();
    Response::builder()
        .status(StatusCode::BAD_GATEWAY)
        .header(header::CONTENT_TYPE, "application/json")
        .body(body)
        .expect("the error response is valid")
}

// The diagnostics report, with the home folder and the user name removed.
async fn diagnostics_text() -> Result<String, String> {
    let report = service::diagnostics(&[]).await?;
    let text = format!(
        "LibrePaper desktop app {}\n\n{report}\nDesktop log ({}), last 100 lines:\n{}\n",
        env!("CARGO_PKG_VERSION"),
        shell_log::location(),
        shell_log::tail(100)
    );
    Ok(scrub::scrub_here(&text))
}

// Copies the diagnostics report to the clipboard. The page only learns whether it worked.
async fn copy_diagnostics(app: &AppHandle) -> Result<(), String> {
    let text = diagnostics_text().await?;
    app.clipboard()
        .write_text(text)
        .map_err(|err| err.to_string())
}

// The macOS menu bar holds only the app menu, Edit and Window. Edit stays
// because macOS needs its items for the clipboard and undo shortcuts to reach
// the page. Everything else is in the page's own menu bar, so the two bars do
// not repeat each other. Windows and Linux windows keep no menu bar: the same
// actions are in the page and on the keyboard.
#[cfg(target_os = "macos")]
fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{
        AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID,
    };
    let pkg_info = app.package_info();
    let config = app.config();
    let about_metadata = AboutMetadata {
        name: Some(pkg_info.name.clone()),
        version: Some(pkg_info.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config.bundle.publisher.clone().map(|p| vec![p]),
        ..Default::default()
    };

    let app_menu = Submenu::with_items(
        app,
        pkg_info.name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(about_metadata))?,
            &MenuItem::with_id(
                app,
                "updates",
                "Check for Updates…",
                updater::via() == updater::Via::Updater,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    // The id makes macOS treat this as the Window menu.
    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu])
}

#[cfg(target_os = "macos")]
fn menu_event(app: &AppHandle, id: &str) {
    match id {
        "settings" => {
            if let Some(window) = focused_window(app) {
                let _ = window
                    .eval("window.dispatchEvent(new CustomEvent(\"librepaper:open-settings\"))");
            }
        }
        "updates" => crate::updater::check_now(app.clone()),
        _ => {}
    }
}

// The window the person is using, or the first one.
fn focused_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|window| window.is_focused().unwrap_or(false))
        .cloned()
        .or_else(|| windows.get("main").cloned())
        .or_else(|| windows.values().next().cloned())
}

// Where the bundled pages (frontendDist) are served from.
fn app_origin() -> &'static str {
    if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    }
}

// Opens the offline page in a window whose server did not answer. The
// webview's own error page says nothing useful.
fn check_server(app: &AppHandle, label: String, server: Url) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Err(why) = probe(&server).await else {
            return;
        };
        // The offline page looks the same whether the name did not resolve,
        // the connection was refused or the certificate was bad. The log says which.
        shell_log::write(&format!(
            "{} did not answer: {why}",
            server.origin().ascii_serialization()
        ));
        let Ok(mut page) = Url::parse(&format!("{}/offline.html", app_origin())) else {
            return;
        };
        page.query_pairs_mut()
            .append_pair("server", server.as_str());
        let nav = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = nav.get_webview_window(&label) {
                if let Err(err) = window.navigate(page) {
                    shell_log::write(&format!("could not show the offline page: {err}"));
                }
            }
        });
    });
}

// Any HTTP answer counts: the server is there, whatever it says, and a redirect
// is an answer too, so redirects are not followed. Without one, the error says
// why.
async fn probe(server: &Url) -> Result<(), String> {
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
    else {
        return Ok(());
    };
    match client.get(server.clone()).send().await {
        Ok(_) => Ok(()),
        // The log line already names the server.
        Err(err) => Err(causes(&err.without_url())),
    }
}

// An error's message, then the message of each error under it. reqwest's own
// message stops at "error sending request"; the failed lookup, refused
// connection or rejected certificate is further down the chain.
fn causes(err: &dyn std::error::Error) -> String {
    let mut text = err.to_string();
    let mut source = err.source();
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = cause.source();
    }
    text
}

// The origin a request from the window's page carries. A bundled page has an
// opaque origin in the url crate ("null"), so it gets the origin its requests
// send instead.
fn serve_origin(app: &AppHandle, label: &str) -> Option<String> {
    let url = app.get_webview_window(label)?.url().ok()?;
    if url.as_str().starts_with(&format!("{}/", app_origin())) {
        return Some(app_origin().to_string());
    }
    page_origin(app, label)
}

#[cfg(test)]
mod tests {
    use super::{causes, in_nix_store, prompt_for};
    use std::path::Path;
    use tauri::http::Method;

    const ORIGIN: &str = "https://librepaper.example";
    const AGENT: &[u8] = br#"{"label":"Quarto helper","command":["quarto-agent","--stdio"]}"#;

    #[test]
    fn adding_an_agent_asks_and_names_the_command() {
        let prompt = prompt_for(ORIGIN, &Method::POST, "/companion/api/agents", AGENT)
            .ok()
            .flatten()
            .expect("a prompt");
        assert_eq!(prompt.title, "Add an agent");
        assert!(prompt.message.contains("quarto-agent --stdio"));
        assert_eq!(prompt.refused, "The agent was not added.");
    }

    #[test]
    fn a_doubled_slash_still_asks() {
        let prompt = prompt_for(ORIGIN, &Method::POST, "/companion/api//agents", AGENT)
            .ok()
            .flatten();
        assert!(prompt.is_some());
    }

    #[test]
    fn listing_agents_asks_nothing() {
        assert!(matches!(
            prompt_for(ORIGIN, &Method::GET, "/companion/api/agents", &[]),
            Ok(None)
        ));
    }

    #[test]
    fn deleting_an_agent_asks_nothing() {
        assert!(matches!(
            prompt_for(ORIGIN, &Method::DELETE, "/companion/api/agents/x", &[]),
            Ok(None)
        ));
    }

    const RENDERER: &[u8] =
        br#"{"command":["latexmk","-pdf","my paper.tex"],"result":"my paper.pdf"}"#;

    #[test]
    fn setting_a_renderer_asks_and_shows_the_whole_command() {
        let prompt = prompt_for(
            ORIGIN,
            &Method::PUT,
            "/librepaper/local/renderers/latex.pdf",
            RENDERER,
        )
        .ok()
        .flatten()
        .expect("a prompt");
        assert!(prompt.message.contains("latexmk -pdf \"my paper.tex\""));
        assert!(prompt.message.contains("my paper.pdf"));
        assert_eq!(prompt.refused, "The command was not changed.");
    }

    #[test]
    fn a_doubled_slash_still_asks_for_a_renderer() {
        let prompt = prompt_for(
            ORIGIN,
            &Method::PUT,
            "/librepaper/local//renderers/latex.pdf",
            RENDERER,
        )
        .ok()
        .flatten();
        assert!(prompt.is_some());
    }

    #[test]
    fn a_backslash_path_is_rejected_before_forwarding() {
        let path = "/librepaper/local\\renderers/latex.pdf";
        assert!(prompt_for(ORIGIN, &Method::PUT, path, RENDERER).is_err());
    }

    #[test]
    fn resetting_a_renderer_asks_nothing() {
        assert!(matches!(
            prompt_for(
                ORIGIN,
                &Method::PUT,
                "/librepaper/local/renderers/latex.pdf",
                br#"{"reset":true}"#
            ),
            Ok(None)
        ));
    }

    #[test]
    fn a_reset_that_carries_a_command_is_refused() {
        assert!(prompt_for(
            ORIGIN,
            &Method::PUT,
            "/librepaper/local/renderers/latex.pdf",
            br#"{"reset":true,"command":["x"]}"#
        )
        .is_err());
    }

    #[test]
    fn an_agent_body_that_is_not_json_is_refused() {
        assert!(prompt_for(ORIGIN, &Method::POST, "/companion/api/agents", b"not json").is_err());
    }

    #[test]
    fn the_page_global_reports_the_wire_protocol() {
        let script = super::desktop_script(1.0, crate::tray::Close::Quit);
        let expected = format!(
            "protocol: {{ oldest: {}, current: \"{}\" }}",
            crate::wire::OLDEST_MAJOR,
            crate::wire::VERSION
        );
        assert!(script.contains(&expected), "{script}");
    }

    #[test]
    fn linux_turns_cross_document_view_transitions_off() {
        let script = super::desktop_script(1.0, crate::tray::Close::Quit);
        if cfg!(target_os = "linux") {
            assert!(
                script.contains("@view-transition { navigation: none; }"),
                "{script}"
            );
        }
    }

    #[test]
    fn only_whole_nix_store_paths_count_as_nix_store() {
        assert!(in_nix_store(Path::new(
            "/nix/store/abc-librepaper-0.0.107/bin/.librepaper-desktop-wrapped"
        )));
        assert!(!in_nix_store(Path::new("/usr/bin/librepaper-desktop")));
        assert!(!in_nix_store(Path::new(
            "/nix/store-backup/bin/librepaper-desktop"
        )));
    }

    #[test]
    fn causes_lists_every_error_in_the_chain() {
        #[derive(Debug)]
        struct Layer(&'static str, Option<Box<Layer>>);
        impl std::fmt::Display for Layer {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.0)
            }
        }
        impl std::error::Error for Layer {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                self.1.as_deref().map(|cause| cause as _)
            }
        }

        let lookup = Layer("dns error", None);
        let connect = Layer("client error (Connect)", Some(Box::new(lookup)));
        let request = Layer("error sending request", Some(Box::new(connect)));
        assert_eq!(
            causes(&request),
            "error sending request: client error (Connect): dns error"
        );
        assert_eq!(causes(&Layer("alone", None)), "alone");
    }
}
