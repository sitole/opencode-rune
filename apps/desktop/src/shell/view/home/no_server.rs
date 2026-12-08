//! Home while the window's server doesn't answer: the setup card for the local server (or the
//! address that didn't answer), and with the local server turned off and no other server, the
//! card to add one or turn the local server on again.

use super::*;
use crate::popup::MenuButton as _;
use crate::popup::{self, Item, Menu};
use opencode_i18n::t;

/// `--service` writes the server's address and password to `service.json`, where the app finds them;
/// a plain `opencode serve` (2.x) makes up a password the app can't know, and shows Signed out.
const SERVE_CMD: &str = "opencode serve --service";

pub(super) fn view(s: &App, p: &Pal) -> El {
    let card = if crate::servers::local::disabled() && crate::servers::runtime::active(s).is_sidecar() { no_servers(p) } else { setup(s, p) };
    // `connect-server`: a plain `overflow: auto` box's bar (`servers/connect/screen.css:5-7`).
    session_view::scroller::scroller("home").build::<App>(p, col().grow(1.0).w_full().clip_soft(0.0), col().key("home-content").w_full().center().px(24.0).pt(96.0).child(card))
}

fn frame(p: &Pal, key: &'static str, title: &str, description: String) -> El {
    col()
        .key(key)
        .w_full()
        .max_w(460.0)
        .padding(20.0)
        .gap(14.0)
        .radius(10.0)
        .fill(p.layer2)
        .box_shadow(Pal::ring_out(p.ring))
        .child(col().w_full().gap(6.0).child(text(title.to_owned()).font(H2).color(p.text)).child(text(description).font(PROMPT).color(p.muted).wrap()))
}

fn setup(s: &App, p: &Pal) -> El {
    let addr = match (&s.launch.story_addr, &*s.source) {
        (Some(a), _) => a.as_str(),
        (None, crate::Source::Live { server, .. }) => server.base.as_str(),
        (None, crate::Source::Fixture) => opencode_kit::client::DEFAULT_SERVER,
    };
    // Only the local default is a server to start; any other address is one to reach.
    let local = addr == opencode_kit::client::DEFAULT_SERVER;
    let checking = crate::launch::checking(s);
    let copy_key = "no-server-copy";
    let cmd_row = row()
        .key("no-server-cmd")
        .w_full()
        .h(36.0)
        .pl(12.0)
        .pr(6.0)
        .gap(8.0)
        .center_y()
        .radius(6.0)
        .fill(p.bg_base)
        .box_shadow(Pal::ring_out(p.ring))
        .child(text(SERVE_CMD).font(CODE).color(p.text).grow(1.0).shrink().truncate_fade())
        .child(
            row()
                .key(copy_key)
                .role("button")
                .label_static(t!("rune.home.noServer.copyCommand"))
                .help(t!("rune.home.noServer.copyCommand"))
                .size(24.0, 24.0)
                .center()
                .radius(4.0)
                .hover(p.hover)
                .press(p.pressed)
                .hover_motion(INSTANT, INSTANT)
                .on_press_tx(move |s: &mut App, tx: &mut Tx| {
                    tx.copy(SERVE_CMD);
                    s.mark_copied(copy_key, tx);
                })
                .child(crate::copied::glyph(s, copy_key, 14.0, p.icon_muted)),
        );

    let mut retry = row()
        .key("no-server-retry")
        .role("button")
        .label(if checking { t!("rune.home.noServer.checking") } else { t!("rune.home.noServer.retry") })
        .h(30.0)
        .px(12.0)
        .center()
        .radius(6.0)
        .fill(p.bg_base)
        .box_shadow(Pal::ring_out(p.ring))
        .hover(if checking { p.bg_base } else { p.hover })
        .hover_motion(INSTANT, INSTANT)
        .child(text(if checking { t!("error.page.action.checking") } else { t!("rune.home.noServer.retryShort") }).font(UI_MED).color(if checking { p.faint } else { p.text }));
    if !checking {
        retry = retry.press(p.pressed).on_press_tx(|s: &mut App, tx: &mut Tx| crate::launch::retry(s, tx));
    }
    // Someone without the CLI isn't held here: they can add a server or run without this one.
    let mut actions = row().w_full().gap(8.0).child(retry);
    if local {
        actions = actions.child(add_server(p));
        if crate::servers::local::toggleable() {
            actions = actions.child(button(p, "no-server-disable-local", t!("rune.server.menu.disableLocal")).on_press_tx(|s: &mut App, tx: &mut Tx| crate::servers::local::set_enabled(s, false, tx)));
        }
    }

    let (title, description) = if local {
        (t!("rune.home.noServer.title"), t!("rune.home.noServer.description").to_owned())
    } else {
        (t!("rune.home.noServer.remoteTitle"), t!("rune.home.noServer.remoteDescription", address = addr))
    };
    frame(p, "no-server", title, description).children(local.then_some(cmd_row)).child(actions)
}

/// The local server is turned off and no other server is listed.
fn no_servers(p: &Pal) -> El {
    let mut actions = row().w_full().gap(8.0).child(add_server(p));
    if crate::servers::local::toggleable() {
        actions = actions.child(button(p, "no-servers-enable-local", t!("rune.server.menu.enableLocal")).on_press_tx(|s: &mut App, tx: &mut Tx| crate::servers::local::set_enabled(s, true, tx)));
    }
    frame(p, "no-servers", t!("rune.home.noServers.title"), t!("rune.home.noServers.description").to_owned()).child(actions)
}

/// The card's outlined button, as its Retry.
fn button(p: &Pal, key: &'static str, label: &'static str) -> El {
    row()
        .key(key)
        .role("button")
        .label_static(label)
        .h(30.0)
        .px(12.0)
        .center()
        .radius(6.0)
        .fill(p.bg_base)
        .box_shadow(Pal::ring_out(p.ring))
        .hover(p.hover)
        .press(p.pressed)
        .hover_motion(INSTANT, INSTANT)
        .child(text(label).font(UI_MED).color(p.text))
}

/// Add server, as Settings › Servers' (`dialog.server.add.button`): with a plugin's ways to add
/// one (an SSH host), a menu of them.
fn add_server(p: &Pal) -> El {
    const ANCHOR: &str = "no-server-add";
    button(p, ANCHOR, t!("dialog.server.add.button")).menu_button(ANCHOR, |s: &mut App, tx: &mut Tx| {
        let items = crate::plugin_host::server_menu_items(s, "server.add");
        if items.is_empty() {
            return crate::servers::dialog::open(s, None, tx);
        }
        let menu = Menu::new(t!("dialog.server.add.button"))
            .gap(4.0)
            .min_width(160.0)
            .item(Item::new("add", t!("dialog.server.add.button")))
            .items(items.into_iter().map(|(key, title)| Item::new(key, title)));
        popup::open(s, menu, ANCHOR, tx, |s: &mut App, picked, tx| match picked {
            Some("add") => crate::servers::dialog::open(s, None, tx),
            Some(key) => crate::plugin_host::run_menu_item(s, key, "", tx),
            None => {}
        });
    })
}
