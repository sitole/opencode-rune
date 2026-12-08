// Desktop's built-in BTW plugin (`packages/gui-plugins/src/btw`): `/btw <question>` asks the
// session's model a side question (`POST /api/session/:id/generate`), without adding to the
// conversation, and shows it in a tab of its own: the question as a prompt, Working while it
// runs, then the answer as a reply, or why it failed with Retry. The tab's composer asks
// follow-ups with the thread so far, and Start session carries the answered thread into a new
// session of its own. Each tab's chat is kept in the session's store until the tab closes.

const plugin = require("@opencode/plugin");
const machine = require("./machine");
const panel = require("./panel");

const INSTRUCTIONS =
    "The user is asking a quick side question about the conversation so far. Answer directly and concisely in markdown from what you already know. Do not call any tools and do not take any actions.";
const FOLLOW_UP = "Continue the side-question conversation below.";
const PROMOTE_INTRO = "I asked these side questions about {session}, with their answers:";
const PROMOTE_DEFAULT = "Continue from here with this in mind.";

module.exports = plugin.defineWindow((ctx) => {
    const I18n = ctx.GetService("I18n");
    const Sessions = ctx.GetService("Sessions");
    const Server = ctx.GetService("Server");
    const Layout = ctx.GetService("Layout");
    const System = ctx.GetService("System");
    const Toast = ctx.GetService("Toast");
    const Tabs = ctx.GetService("Tabs");
    const Store = ctx.GetService("Store");
    const chats = Store.SessionValue("chats", { chats: [] });
    const state = machine.new();
    let handle = null;
    function refresh() {
        if (handle) handle.Refresh();
    }
    // Ids handed out by this window, so two asks in one millisecond differ.
    let counter = 0;
    function nextId(now) {
        counter += 1;
        return `${now.toString(16)}${counter.toString(16).padStart(4, "0")}`;
    }

    // Each open tab's follow-up composer, by `${session}\n${tab id}`, made as the tab first shows.
    const composers = {};
    function composer(session, id) {
        const key = `${session}\n${id}`;
        let c = composers[key];
        if (c == null) {
            const editor = ctx.CreateEditor("");
            c = { editor, empty: true, changed: null };
            // Send follows whether there is text, so only a change of that redraws.
            c.changed = editor.Changed.Connect((text) => {
                const empty = text.trim() === "";
                if (empty !== c.empty) {
                    c.empty = empty;
                    refresh();
                }
            });
            composers[key] = c;
        }
        return c;
    }

    function saved(session) {
        const v = chats.Get(session);
        return v && typeof v === "object" && Array.isArray(v.chats) ? v.chats : [];
    }

    function update(session, f) {
        const list = [...saved(session)];
        f(list);
        chats.Set(session, { chats: list });
    }

    // Tabs whose answer or failure arrived while they were open but not shown (`model.ts`'s
    // `unread`), by `${session}\n${tab id}`.
    const unread = {};

    // A request's answer or failure. A closed tab or a superseded retry no longer runs
    // this attempt, so only a current attempt marks its tab.
    function settle(session, id, attempt, event) {
        const chat = state.sessions[session] && state.sessions[session][id];
        const current = chat != null && chat.status.kind === "running" && chat.status.attempt === attempt;
        dispatch(session, event);
        if (current && Layout.PanelState(id, session) !== "visible") {
            unread[`${session}\n${id}`] = true;
            refresh();
        }
    }

    // The first question as Desktop sends it; a follow-up with the answered turns before it, since
    // the generate endpoint keeps no thread of its own.
    function promptOf(turns) {
        const latest = turns[turns.length - 1].question;
        if (turns.length === 1) {
            return `${INSTRUCTIONS}\n\n${latest}`;
        }
        const exchange = turns
            .slice(0, -1)
            .map((t) => `User: ${t.question}\n\nAssistant: ${t.answer ?? ""}`)
            .join("\n\n");
        return `${INSTRUCTIONS}\n\n${FOLLOW_UP}\n\nPrevious exchange:\n${exchange}\n\nFollow-up question:\n${latest}`;
    }

    function generate(session, id, attempt, turns) {
        // No client deadline: the server ends a stalled request with the provider's timeouts and
        // answers it as a failure (`packages/gui-plugins/src/btw/model.ts`, `opencode#67674`).
        task.spawn(async () => {
            const res = await Server.RequestAsync("POST", `/api/session/${session}/generate`, {
                prompt: promptOf(turns),
            });
            if (!res.ok) {
                const message = res.error ? res.error.trim() : null;
                settle(session, id, attempt, {
                    type: "failed",
                    session,
                    id,
                    attempt,
                    failure: { reason: "error", message: message === "" ? null : message },
                });
                return;
            }
            const json = res.json || {};
            const text =
                json.data && typeof json.data === "object" && typeof json.data.text === "string"
                    ? json.data.text
                    : json.text;
            settle(session, id, attempt, {
                type: "succeeded",
                session,
                id,
                attempt,
                text: typeof text === "string" ? text : "",
                now: System.Now(),
            });
        });
    }

    // The new session's first prompt: the parent session as a mention, the answered side
    // questions, then what the user typed in the follow-up field, if anything.
    function openingOf(session, turns, note) {
        const thread = turns
            .map((t) => {
                const quoted = t.question
                    .split("\n")
                    .map((line) => `> ${line}`)
                    .join("\n");
                return `${quoted}\n\n${t.answer}`;
            })
            .join("\n\n---\n\n");
        const ask = note !== "" ? note : PROMOTE_DEFAULT;
        return `${PROMOTE_INTRO.replace("{session}", `@session:${session}`)}\n\n${thread}\n\n---\n\n${ask}`;
    }

    function failPromote(session, id, attempt, message) {
        dispatch(session, { type: "promote-failed", session, id, attempt, message });
    }

    // Creates a session where the parent works, with its agent and model, then sends it the
    // opening prompt. A prompt the server refuses leaves no empty session behind.
    function promote(session, id, attempt, turns, parent, note) {
        const opts = parent.serverId ? { server: parent.serverId } : undefined;
        task.spawn(async () => {
            const createBody = { location: { directory: parent.directory } };
            if (parent.agent) createBody.agent = parent.agent;
            if (parent.providerId && parent.modelId) {
                createBody.model = { providerID: parent.providerId, id: parent.modelId };
                if (parent.variant && parent.variant !== "default") {
                    createBody.model.variant = parent.variant;
                }
            }
            const created = await Server.RequestAsync("POST", "/api/session", createBody, opts);
            const json = created.json || {};
            const newId = (json.data && json.data.id) || json.id || "";
            if (!created.ok || typeof newId !== "string" || newId === "") {
                failPromote(session, id, attempt, created.error);
                return;
            }
            const text = openingOf(session, turns, note);
            const sent = await Server.RequestAsync("POST", `/api/session/${newId}/prompt`, { text }, opts);
            if (!sent.ok) {
                const s = sent.status;
                if (s >= 400 && s < 500 && s !== 408 && s !== 409 && s !== 425 && s !== 429) {
                    await Server.RequestAsync("DELETE", `/api/session/${newId}`, undefined, opts);
                    failPromote(session, id, attempt, sent.error);
                    return;
                }
            }
            dispatch(session, {
                type: "promote-succeeded",
                session,
                id,
                attempt,
                server: parent.serverId || undefined,
                sessionId: newId,
                note,
            });
        });
    }

    function dispatch(session, event) {
        const before = state.sessions[session] && state.sessions[session][event.id];
        const effects = machine.step(state, event);
        if (before !== (state.sessions[session] && state.sessions[session][event.id])) {
            refresh();
        }
        for (const effect of effects) {
            if (effect.type === "persist-chat") {
                update(session, (list) => {
                    const at = list.findIndex((c) => c && c.id === effect.chat.id);
                    if (at < 0) {
                        list.push(effect.chat);
                    } else {
                        list[at] = effect.chat;
                    }
                });
            } else if (effect.type === "open-tab") {
                Layout.OpenPanel("main", { instance: effect.id });
            } else if (effect.type === "delete-chat") {
                update(session, (list) => {
                    for (let i = list.length - 1; i >= 0; i--) {
                        if (list[i].id === effect.id) {
                            list.splice(i, 1);
                        }
                    }
                });
            } else if (effect.type === "generate") {
                generate(session, effect.id, effect.attempt, effect.turns);
            } else if (effect.type === "promote") {
                promote(session, effect.id, effect.attempt, effect.turns, effect.parent, effect.note);
            } else if (effect.type === "promote-error") {
                const message = effect.message ? effect.message.trim() : "";
                Toast.Error(I18n.T("startSession.error"), message === "" ? undefined : message);
            } else if (effect.type === "open-session") {
                const c = composers[`${session}\n${effect.id}`];
                // Text typed while the session was being made stays.
                if (effect.note !== "" && c && c.editor.Text().trim() === effect.note) {
                    c.editor.SetText("");
                }
                Tabs.Open({ server: effect.server, sessionId: effect.sessionId, focus: true });
            }
        }
    }

    // The routed session's agent and model, as the app has them.
    function routed() {
        const s = Sessions.Routed();
        if (s == null || s.id === "") {
            return [null, null, null];
        }
        const model =
            s.modelId && s.modelId !== ""
                ? { providerID: s.providerId || "", id: s.modelId, variant: s.variant }
                : null;
        return [s, s.agent, model];
    }

    const env = {
        I18n,
        Models: ctx.GetService("Models"),
        Theme: ctx.GetService("Theme"),
        System,
        state,
        saved,
        copied: {},
        refresh,
        unread: (session, id) => unread[`${session}\n${id}`] === true,
        retry: (session, id) => {
            const [, agent, model] = routed();
            dispatch(session, {
                type: "retried",
                session,
                id,
                now: System.Now(),
                saved: machine.find(saved(session), id),
                agent,
                model,
            });
        },
        editor: (session, id) => composer(session, id).editor,
        canWrite: () => Server.CanWrite(),
        canPromote: (session, id) => machine.canPromote(state, saved(session), session, id),
        startSession: (session, id) => {
            if (!machine.canPromote(state, saved(session), session, id)) {
                return;
            }
            let parent = Sessions.Get(session);
            if (parent == null) {
                const r = Sessions.Routed();
                parent = r != null && r.id === session ? r : null;
            }
            if (parent == null || !parent.directory || !Server.CanWrite()) {
                Toast.Error(I18n.T("startSession.error"), I18n.T("startSession.unavailable"));
                return;
            }
            dispatch(session, {
                type: "promote-requested",
                session,
                id,
                saved: machine.find(saved(session), id),
                parent,
                note: composer(session, id).editor.Text(),
            });
        },
        followUp: (session, id) => {
            const chat = machine.view(state, saved(session), session, id);
            const editor = composer(session, id).editor;
            const question = editor.Text().trim();
            if (chat == null || chat.status.kind === "running" || chat.status.kind === "promoting" || question === "") {
                return;
            }
            const [, agent, model] = routed();
            const now = System.Now();
            editor.SetText("");
            dispatch(session, {
                type: "followed-up",
                session,
                id,
                saved: machine.find(saved(session), id),
                turn: { id: nextId(now), question, created: now, agent, model },
            });
        },
    };

    ctx.AddCommand({
        id: "ask",
        title: I18n.T("command.title"),
        description: I18n.T("command.description"),
        group: I18n.T("category.session"),
        section: "session",
        slash: { name: "btw", arguments: true },
        hidden: true,
        // Offered only while a session is open in a desktop-width window.
        requiresSession: true,
        enabled: () => !Layout.Narrow(),
        run: (input) => {
            const question = (input || "").trim();
            if (question === "") {
                Toast.Info(I18n.T("question.required"));
                return null;
            }
            const [session, agent, model] = routed();
            if (session == null) {
                return null;
            }
            const now = System.Now();
            const id = nextId(now);
            dispatch(session.id, {
                type: "asked",
                session: session.id,
                id,
                info: { question, created: now, agent, model },
            });
            return null;
        },
    });

    // One tab per question, titled by it.
    handle = ctx.AddPanel({
        id: "main",
        title: I18n.T("tab.title"),
        icon: "comment",
        transient: true,
        list: (session, open) => {
            const stored = saved(session);
            const tabs = [];
            for (const id of open) {
                const question = machine.tab(state, stored, session, id);
                if (question) {
                    tabs.push({ instance: id, title: question });
                }
            }
            return tabs;
        },
        render: (view, props) => {
            // Shown on screen, the tab's answer is read (`renderer.tsx`: `btw.seen` while the panel
            // is visible).
            const id = props.instance ?? "";
            const key = `${props.sessionId}\n${id}`;
            if (unread[key] && Layout.PanelState(id, props.sessionId) === "visible") {
                delete unread[key];
                task.defer(refresh);
            }
            return panel.render(env, view, props);
        },
        label: (view, props) => panel.label(env, view, props),
        onClose: (props) => {
            if (props.instance) {
                const key = `${props.sessionId}\n${props.instance}`;
                delete env.copied[props.instance];
                delete unread[key];
                if (composers[key]) {
                    composers[key].changed.Disconnect();
                    delete composers[key];
                }
                dispatch(props.sessionId, {
                    type: "removed",
                    session: props.sessionId,
                    id: props.instance,
                });
            }
        },
    });
});
