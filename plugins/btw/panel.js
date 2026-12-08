// A side question's tab (`panel.tsx`): each turn's question as a prompt with its agent, model and
// time, then its answer as a reply with Copy and its agent, model and duration; the latest turn
// shows Working while it runs, or why it failed with Retry. A composer under the thread asks a
// follow-up. Its label in the strip is the first question beside the comment icon.

const ui = require("@opencode/ui");
const machine = require("./machine");

const panel = {};

// `md:max-w-session`: the timeline's width.
const SESSION_W = 744;
// A prompt bubble's widest (`min(82%, 64ch)` at 14 pt Inter, as the timeline's).
const BUBBLE_MAX = 565;

function capitalize(s) {
    if (s == null || s === "") {
        return "";
    }
    return s.slice(0, 1).toUpperCase() + s.slice(1);
}

// The model's name in the catalog (else its id), with a variant other than default after it.
function modelLabel(env, m) {
    if (m == null) {
        return "";
    }
    const name = env.Models.Get(m.providerID, m.id).modelName || m.id;
    if (m.variant == null || m.variant === "" || m.variant === "default") {
        return name;
    }
    return env.I18n.T("modelVariant", { model: name, variant: capitalize(m.variant) });
}

const LABEL_ICON = Object.freeze({ size: 16, color: "text-muted" });
const LABEL_TEXT = Object.freeze({
    size: 13,
    weight: "regular",
    lineHeight: 20,
    color: "text-muted",
    truncate: true,
    shrink: true,
    minW: 0,
});

panel.label = function (env, view, props) {
    const id = props.instance ?? "";
    const title =
        machine.tab(env.state, env.saved(props.sessionId), props.sessionId, id) ??
        env.I18n.T("tab.title");
    // A label of its own keeps the trigger's ink, selected or not (`flex items-center gap-1.5`).
    const unread = env.unread(props.sessionId, id);
    return view.Memo(`btw-label-${id}`, unread ? `${title}\n` : title, () => {
        const children = [
            ui.icon("comment", LABEL_ICON),
            ui.text(title, LABEL_TEXT),
        ];
        if (unread) {
            // `size-1.5 shrink-0 rounded-full bg-v2-state-fg-info`, named for a reader.
            children.push(
                ui.box({
                    role: "img",
                    label: env.I18n.T("tab.unread"),
                    w: 6,
                    h: 6,
                    radius: 3,
                    fill: "status-info",
                })
            );
        }
        return ui.row({ shrink: true, minW: 0, gap: 6, align: "center" }, children);
    });
};

// Desktop's `IconButton size="normal" variant="ghost-muted"` with the copy glyph (a check once
// copied) at 14, its tooltip above.
const COPY = Object.freeze({
    role: "button",
    helpSide: "top",
    w: 24,
    h: 24,
    center: true,
    radius: 6,
    hover: "surface-hover",
    press: "surface-press",
    hoverTransition: "instant",
});
const COPY_ICON = Object.freeze({ size: 14, color: "icon-weak" });

// `COPY_FEEDBACK_MS`: how long the check and "Copied" stay after a press.
const COPIED_S = 2;
// Each mark's press, so a press again restarts its time.
const presses = {};

// Whether chat `id`'s Copy at `mark` (`${turn}:question` or `${turn}:answer`) shows it copied `text`.
function isCopied(env, id, mark, text) {
    const marks = env.copied[id];
    return marks != null && marks[mark] === text;
}

// Marks chat `id`'s Copy at `mark` as having copied `text` for `COPIED_S` (`createCopyFeedback`).
function markCopied(env, id, mark, text) {
    const m = env.copied[id] || {};
    m[mark] = text;
    env.copied[id] = m;
    const slot = `${id}:${mark}`;
    const press = (presses[slot] ?? 0) + 1;
    presses[slot] = press;
    env.refresh();
    task.delay(COPIED_S, () => {
        const now = env.copied[id];
        if (presses[slot] !== press || now == null) {
            return;
        }
        delete now[mark];
        env.refresh();
    });
}

function copyButton(key, copied, tip, onPress) {
    // `forceOpen`: "Copied" stays up while the check shows, though the press hid the tooltip.
    return ui.row(COPY, { key, label: tip, help: tip, helpOpen: copied, onPress }, [
        ui.icon(copied ? "check" : "outline-copy", COPY_ICON),
    ]);
}

// Props every use shares, frozen: the host decodes a frozen object once and copies the node.
const META = Object.freeze({
    size: 12,
    weight: "regular",
    lineHeight: 18,
    tracking: 0.05,
    color: "text-faint",
    noWrap: true,
});
const META_CUT = Object.freeze({
    size: 12,
    weight: "regular",
    lineHeight: 18,
    tracking: 0.05,
    color: "text-faint",
    noWrap: true,
    truncate: true,
    shrink: true,
    minW: 0,
});
const QUESTION = Object.freeze({
    size: 14,
    weight: "regular",
    lineHeight: 21,
    color: "text-chrome",
    wrap: true,
    selectable: true,
    // `user-message-text` is `dir="auto"`: a question in Arabic reads from the right.
    dir: "auto",
});

const PROMPT_ROW = Object.freeze({ w: "full", justify: "end" });
// Matches the timeline's user bubble container (`min(82%, 64ch)`, `message-part.css`).
const BUBBLE_SLOT = Object.freeze({ w: "82%", justify: "end" });
const PROMPT = Object.freeze({ w: "full", align: "end", hoverGroup: true });
const BUBBLE = Object.freeze({
    key: "btw-question",
    maxW: BUBBLE_MAX,
    shrink: true,
    px: 12,
    py: 8,
    radius: 10,
    fill: "surface-2",
});
const PROMPT_FOOTER = Object.freeze({
    key: "btw-question-footer",
    w: "full",
    h: 20,
    mt: 8,
    gap: 8,
    align: "center",
    revealOnHover: true,
});
const PROMPT_META = Object.freeze({ key: "btw-question-meta", minW: 0, shrink: true, align: "center" });
const ANSWER = Object.freeze({ key: "btw-answer", w: "full", mt: 24, hoverGroup: true });
const ANSWER_COPY = Object.freeze({ ml: -2 });
const ANSWER_FOOTER = Object.freeze({
    key: "btw-answer-footer",
    h: 20,
    mt: 8,
    gap: 4,
    align: "center",
    revealOnHover: true,
});
const PANEL = Object.freeze({ key: "session-btw-panel", w: "full", h: "full", fill: "bg-base" });
const SCROLL = Object.freeze({
    key: "btw-scroll",
    w: "full",
    grow: 1,
    minH: 0,
    scrollY: true,
    stickBottom: true,
    align: "center",
});
// Space between one turn's answer and the next question.
const TURN_GAP = 32;
const COMPOSER = Object.freeze({ key: "btw-composer", w: "full", align: "center" });
const COMPOSER_BAR = Object.freeze({
    key: "btw-composer-bar",
    w: "full",
    maxW: SESSION_W,
    px: 24,
    py: 12,
    gap: 8,
    align: "end",
});
const COMPOSER_ACTIONS = Object.freeze({ key: "btw-composer-actions", gap: 8, align: "center" });
// The field grows with its lines up to about eight, then scrolls.
const FIELD_MAX_H = 180;
const CONTENT = Object.freeze({ key: "btw-content", w: "full", maxW: SESSION_W, px: 24, pt: 24, pb: 32 });
const WORKING = Object.freeze({ key: "btw-working", role: "status", h: 36, pt: 12, align: "center" });
const WORKING_TEXT = Object.freeze({ size: 13, weight: "medium", lineHeight: 16 });

function meta(words, truncate) {
    return ui.text(words, truncate ? META_CUT : META);
}

// The question (`user-message`): its bubble at the end, and under it, while hovered, its agent,
// model and time with Copy message.
function prompt(env, view, id, n, question, agent, model, stamp, copied) {
    const I18n = env.I18n;
    const parts = [];
    for (const s of [agent, model]) {
        if (s !== "") {
            parts.push(s);
        }
    }
    const userMeta = parts.join("\u00a0\u00b7\u00a0");
    const line = [];
    if (userMeta !== "") {
        line.push(meta(userMeta, true));
    }
    if (userMeta !== "" && stamp !== "") {
        line.push(meta("\u00a0\u00b7\u00a0"));
    }
    if (stamp !== "") {
        line.push(meta(stamp));
    }
    const tip = I18n.T(copied ? "copied" : "copyMessage");
    // Column container lets wrapped text constrain along the cross axis (matching
    // `session-view`'s `user_bubble`), whereas a `row` keeps non-shrinking text on one line.
    return ui.col(PROMPT, { key: `btw-prompt-${id}-${n}` }, [
        ui.row(PROMPT_ROW, [
            ui.row(BUBBLE_SLOT, [
                ui.col(BUBBLE, [ui.text(question, QUESTION)]),
            ]),
        ]),
        ui.row(PROMPT_FOOTER, [
            ui.spacer(),
            ui.row(PROMPT_META, line),
            copyButton(
                `btw-copy-question-${n}`,
                copied,
                tip,
                () => {
                    env.System.CopyText(question);
                    markCopied(env, id, `${n}:question`, question);
                }
            ),
        ]),
    ]);
}

// The answer (`text-part`): Markdown at 14, and under it, while hovered, Copy answer with its
// agent, model and duration.
function answered(env, view, id, n, answer, agent, model, duration, copied) {
    const I18n = env.I18n;
    let dur = "";
    if (duration != null && duration >= 0) {
        const total = Math.round(duration / 1000);
        dur =
            total < 60
                ? I18n.T("duration.seconds", { count: I18n.Number(total) })
                : I18n.T("duration.minutesSeconds", {
                      minutes: I18n.Number(Math.floor(total / 60)),
                      seconds: I18n.Number(total % 60),
                  });
    }
    const parts = [];
    for (const s of [agent, model, dur]) {
        if (s !== "") {
            parts.push(s);
        }
    }
    const footer = [
        ui.box(ANSWER_COPY, [
            copyButton(
                `btw-copy-answer-${n}`,
                copied,
                I18n.T(copied ? "copied" : "copy"),
                () => {
                    env.System.CopyText(answer);
                    markCopied(env, id, `${n}:answer`, answer);
                }
            ),
        ]),
    ];
    if (parts.length > 0) {
        footer.push(meta(parts.join(" \u00b7 "), true));
    }
    return ui.col(ANSWER, [
        ui.markdown({ source: answer, lineHeight: 25.2, w: "full" }),
        ui.row(ANSWER_FOOTER, footer),
    ]);
}

// Why it failed, and Retry (`flex flex-col items-start gap-3 pt-4`).
function failed(env, view, session, id, failure) {
    const I18n = env.I18n;
    let detail = null;
    if (failure.reason === "empty") {
        detail = I18n.T("error.empty");
    } else if (failure.reason === "error") {
        detail = failure.message;
    }
    const words = [
        ui.text(I18n.T("error"), { size: 13, weight: "regular", lineHeight: 19.5, color: "text-weak" }),
    ];
    if (detail) {
        words.push(
            ui.text(detail, { size: 12, weight: "regular", lineHeight: 18, color: "text-weak", wrap: true })
        );
    }
    return ui.col({ key: "btw-failed", w: "full", gap: 12, pt: 16 }, [
        ui.col({ gap: 4 }, words),
        ui.row({}, [
            ui.button({
                key: "btw-retry",
                text: I18n.T("retry"),
                variant: "outline",
                size: "small",
                onPress: () => {
                    env.retry(session, id);
                },
            }),
        ]),
    ]);
}

// One turn: its question, then its answer, or for the latest turn Working or why it failed.
function turn(env, view, session, id, chat, n, look) {
    const t = chat.turns[n];
    const latest = n === chat.turns.length - 1;
    // While Start session runs, the latest turn shows what it showed before.
    const status = chat.status.kind === "promoting" ? chat.status.prior : chat.status;
    const agent = capitalize(t.agent);
    const model = modelLabel(env, t.model);
    const stamp = t.created != null ? env.I18n.Date(t.created, "time") : "";
    // The question and the answer are each built again only when what they show changes:
    // copying one keeps the other.
    const asked = isCopied(env, id, `${n}:question`, t.question);
    const parts = [
        view.Memo(`btw-prompt-${id}-${n}`, `${t.question}:${agent}:${model}:${stamp}:${asked}:${look}`, () => {
            return prompt(env, view, id, n, t.question, agent, model, stamp, asked);
        }),
    ];
    if (t.answer != null) {
        const took = isCopied(env, id, `${n}:answer`, t.answer);
        parts.push(
            view.Memo(`btw-answer-${id}-${n}`, `${t.answer}:${agent}:${model}:${t.duration}:${took}:${look}`, () => {
                return answered(env, view, id, n, t.answer, agent, model, t.duration, took);
            })
        );
    } else if (latest && status.kind === "running") {
        parts.push(ui.row(WORKING, [ui.shimmer(env.I18n.T("working"), WORKING_TEXT)]));
    } else if (latest && status.kind === "failed") {
        parts.push(failed(env, view, session, id, status.failure));
    }
    return ui.col({ key: `btw-turn-${n}`, w: "full", mt: n === 0 ? 0 : TURN_GAP }, parts);
}

// The follow-up composer under the thread: a field that grows, and Start session and Send beside
// it. Start session shows from the start, off until a turn is answered, so the bar keeps its shape.
function composer(env, session, id, chat) {
    const editor = env.editor(session, id);
    const promoting = chat.status.kind === "promoting";
    const busy = chat.status.kind === "running" || promoting;
    const send = () => {
        env.followUp(session, id);
    };
    return ui.col(COMPOSER, [
        ui.divider({ key: "btw-composer-rule" }),
        ui.row(COMPOSER_BAR, [
            ui.field({
                key: "btw-follow-up",
                editor,
                multiline: true,
                placeholder: env.I18n.T("followUp.placeholder"),
                label: env.I18n.T("followUp.placeholder"),
                grow: 1,
                minW: 0,
                maxH: FIELD_MAX_H,
                onSubmit: send,
            }),
            ui.row(COMPOSER_ACTIONS, [
                ui.button({
                    key: "btw-start-session",
                    text: env.I18n.T(promoting ? "startingSession" : "startSession"),
                    variant: "outline",
                    size: "small",
                    disabled: !env.canPromote(session, id) || !env.canWrite(),
                    onPress: () => {
                        env.startSession(session, id);
                    },
                }),
                ui.button({
                    key: "btw-send",
                    text: env.I18n.T("send"),
                    variant: "primary",
                    size: "small",
                    disabled: busy || editor.Text().trim() === "",
                    onPress: send,
                }),
            ]),
        ]),
    ]);
}

panel.render = function (env, view, props) {
    const session = props.sessionId;
    const id = props.instance ?? "";
    const chat = machine.view(env.state, env.saved(session), session, id);
    const body = [];
    const children = [];
    if (chat) {
        const look = `${env.Theme.Current().id}:${env.Theme.IsDark()}:${env.I18n.Locale().id}`;
        for (let n = 0; n < chat.turns.length; n++) {
            body.push(turn(env, view, session, id, chat, n, look));
        }
    }
    children.push(ui.col(SCROLL, [ui.col(CONTENT, body)]));
    if (chat) {
        children.push(composer(env, session, id, chat));
    }
    return ui.col(PANEL, children);
};

module.exports = panel;
