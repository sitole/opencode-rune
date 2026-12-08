//! Whether this run uses the app's own local server ("This computer", `ServerKey::SIDECAR`) beside
//! the servers added to it: Settings › Servers' Disable local server
//! (`Settings::local_server_enabled`), or `--no-local-server` / `OPENCODE_NO_LOCAL_SERVER=1` for
//! one run. A marker file beside the database mirrors the setting: `run_native` starts the local
//! service and its first reads before the database loads.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicU8, Ordering};

use rune::Tx;

use crate::App;

/// The person's choice as this process knows it: read from the marker on first use, then
/// written by [`sync_setting`] and [`set_enabled`].
#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
enum Choice {
    Unread = 0,
    On = 1,
    Off = 2,
}

static CHOICE: AtomicU8 = AtomicU8::new(Choice::Unread as u8);

#[cfg(not(target_arch = "wasm32"))]
const MARKER: &str = "local-server-disabled";

/// What the run's arguments and environment decide, read once: `(overridden, forced_off)`.
/// Overridden: the run's own server is the one it was given (`--server`, `OPENCODE_SERVER_URL`),
/// a fixture, a demo, a headless run or the page's (web), so the setting doesn't apply to it.
fn run_flags() -> (bool, bool) {
    static FLAGS: OnceLock<(bool, bool)> = OnceLock::new();
    *FLAGS.get_or_init(|| {
        let env = |k: &str| std::env::var_os(k).and_then(|v| v.into_string().ok()).map(|v| v.trim().to_owned());
        let explicit = crate::arg("--server").is_some() || env("OPENCODE_SERVER_URL").is_some_and(|v| !v.is_empty());
        let overridden = cfg!(target_arch = "wasm32") || crate::headless() || explicit || crate::arg("--fixture").is_some() || crate::demo::requested();
        let forced_off = crate::flag("--no-local-server") || env("OPENCODE_NO_LOCAL_SERVER").is_some_and(|v| v == "1");
        (overridden, forced_off)
    })
}

/// Whether this run uses the app's own local server.
pub fn enabled() -> bool {
    let (overridden, forced_off) = run_flags();
    overridden || (!forced_off && chosen())
}

/// Whether the local server is turned off for this run (Home's card, Settings' Disabled badge).
pub fn disabled() -> bool {
    !enabled()
}

/// Whether Settings and Home may turn the local server on or off in this run.
pub fn toggleable() -> bool {
    let (overridden, forced_off) = run_flags();
    !overridden && !forced_off
}

fn chosen() -> bool {
    let read = CHOICE.load(Ordering::Acquire);
    if read != Choice::Unread as u8 {
        return read == Choice::On as u8;
    }
    let on = !marker_present();
    match CHOICE.compare_exchange(Choice::Unread as u8, code(on), Ordering::AcqRel, Ordering::Acquire) {
        Ok(_) => on,
        Err(now) => now == Choice::On as u8,
    }
}

fn code(on: bool) -> u8 {
    if on { Choice::On as u8 } else { Choice::Off as u8 }
}

/// Records the choice for this process and the next launch; true when it changed.
fn choose(on: bool) -> bool {
    let before = chosen();
    CHOICE.store(code(on), Ordering::Release);
    write_marker(on);
    before != on
}

#[cfg(not(target_arch = "wasm32"))]
fn marker_present() -> bool {
    crate::dirs::data().is_some_and(|d| d.join(MARKER).exists())
}

#[cfg(target_arch = "wasm32")]
fn marker_present() -> bool {
    false
}

#[cfg(not(target_arch = "wasm32"))]
fn write_marker(on: bool) {
    let Some(dir) = crate::dirs::data() else { return };
    let file = dir.join(MARKER);
    let result = if on {
        match std::fs::remove_file(&file) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            r => r,
        }
    } else {
        std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&file, b""))
    };
    if let Err(err) = result {
        eprintln!("opencode-rune: failed to record the local server setting: {err}");
    }
}

#[cfg(target_arch = "wasm32")]
fn write_marker(_on: bool) {}

/// The saved setting loaded (`App::load_live`): the marker follows it, and a local service the
/// launch already started stops when the setting says it's off.
pub fn sync_setting(on: bool) {
    if !toggleable() || !choose(on) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    if on {
        super::sidecar::restart();
    } else {
        super::sidecar::stop_managed();
    }
}

/// Turns the local server on or off from now on, for every window, and for the next launches.
pub fn set_enabled(s: &mut App, on: bool, tx: &mut Tx) {
    if !toggleable() {
        return;
    }
    tx.instant();
    s.change_settings(|x| x.local_server_enabled = on);
    if !choose(on) {
        return;
    }
    if on {
        #[cfg(not(target_arch = "wasm32"))]
        super::sidecar::restart();
        super::runtime::set_sidecar(&crate::launch::initial_server());
    } else {
        #[cfg(not(target_arch = "wasm32"))]
        super::sidecar::stop_managed();
        super::runtime::clear_sidecar();
    }
    super::changed();
    if !on
        && crate::projects::home::server(s).is_sidecar()
        && let Some(next) = super::registry::visible(s).into_iter().map(|e| e.key()).find(|k| !k.is_sidecar())
    {
        crate::projects::home::focus(s, &next);
    }
}

/// Whether the app's own server, as this run reaches it, is this machine: a fixture's or the
/// page's (web), or one on a loopback address. `--server https://…` makes it another machine.
pub fn own_on_this_machine() -> bool {
    cfg!(target_arch = "wasm32") || super::runtime::own_server().is_none_or(|own| own.is_local())
}
