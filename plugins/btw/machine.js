// The side questions of every session (`machine.ts`): one chat per tab, a thread of turns asked one
// after another, the latest retried on demand. `step` takes an event and returns the effects to run
// against the server and the session store; chats this window never touched are read from the
// store.
//
// A chat is `{ turns, status }`. Every turn but the latest has an answer; `status` is the latest
// turn's: `idle` (answered, ready for a follow-up), `running` or `failed`, or `promoting` while
// Start session creates a session from the answered turns (`prior` is the status it returns to).

const machine = {};

machine.new = function () {
    return { issued: 0, sessions: {} };
};

function live(state, session, id) {
    const chats = state.sessions[session];
    return chats ? (chats[id] ?? null) : null;
}

function put(state, session, id, chat) {
    const chats = state.sessions[session] || {};
    chats[id] = chat;
    state.sessions[session] = chats;
}

function trim(s) {
    return (s || "").trim();
}

function turnOf(t) {
    const turn = { id: t.id, question: t.question, created: t.created, agent: t.agent, model: t.model };
    if (t.answer != null) {
        turn.answer = t.answer;
        turn.duration = t.duration;
    }
    return turn;
}

// A stored chat as `{ id, turns }`; builds before follow-ups stored one question with its answer.
function normalize(s) {
    if (s == null || typeof s !== "object") {
        return null;
    }
    if (Array.isArray(s.turns)) {
        const turns = s.turns.filter((t) => t && typeof t === "object" && typeof t.question === "string");
        return turns.length > 0 ? { id: s.id, turns: turns.map(turnOf) } : null;
    }
    if (typeof s.question !== "string") {
        return null;
    }
    return { id: s.id, turns: [turnOf({ ...s, id: s.id })] };
}

function find(saved, id) {
    for (const s of saved) {
        if (s && s.id === id) {
            return normalize(s);
        }
    }
    return null;
}

machine.find = find;

// A stored chat as a live one: its latest turn without an answer was cut off by a reload.
function restore(stored) {
    const last = stored.turns[stored.turns.length - 1];
    if (last.answer == null) {
        return { turns: stored.turns, status: { kind: "failed", failure: { reason: "interrupted" } } };
    }
    // Builds before this machine stored a blank reply as the answer.
    if (trim(last.answer) === "") {
        const turns = [...stored.turns.slice(0, -1), turnOf({ ...last, answer: null })];
        return { turns, status: { kind: "failed", failure: { reason: "empty" } } };
    }
    return { turns: stored.turns, status: { kind: "idle" } };
}

// The live chat `id`, else the stored one restored; null when it has neither.
function current(state, saved, session, id) {
    const c = live(state, session, id);
    if (c) {
        return c;
    }
    const s = find(saved || [], id);
    return s ? restore(s) : null;
}

// The running chat of `attempt`, if it still is.
function running(state, session, id, attempt) {
    const c = live(state, session, id);
    if (c && c.status.kind === "running" && c.status.attempt === attempt) {
        return c;
    }
    return null;
}

// The promoting chat of `attempt`, if it still is.
function promoting(state, session, id, attempt) {
    const c = live(state, session, id);
    if (c && c.status.kind === "promoting" && c.status.attempt === attempt) {
        return c;
    }
    return null;
}

function answered(turns) {
    return turns.filter((t) => t.answer != null && trim(t.answer) !== "");
}

function persist(id, turns) {
    return { type: "persist-chat", chat: { id, turns } };
}

function start(state, session, id, turns, started) {
    state.issued += 1;
    const attempt = state.issued;
    put(state, session, id, { turns, status: { kind: "running", attempt, started } });
    return { type: "generate", id, attempt, turns };
}

machine.step = function (state, event) {
    if (event.type === "asked") {
        const question = trim(event.info.question);
        if (question === "" || live(state, event.session, event.id)) {
            return [];
        }
        const turns = [turnOf({ ...event.info, id: event.id, question })];
        const generate = start(state, event.session, event.id, turns, event.info.created ?? 0);
        return [persist(event.id, turns), { type: "open-tab", id: event.id }, generate];
    } else if (event.type === "followed-up") {
        const question = trim(event.turn.question);
        const c = current(state, event.saved ? [event.saved] : [], event.session, event.id);
        if (question === "" || c == null || c.status.kind === "running" || c.status.kind === "promoting") {
            return [];
        }
        // A follow-up after a failure takes the unanswered turn's place.
        const kept = c.status.kind === "failed" ? c.turns.slice(0, -1) : c.turns;
        const turns = [...kept, turnOf({ ...event.turn, question })];
        const generate = start(state, event.session, event.id, turns, event.turn.created ?? 0);
        return [persist(event.id, turns), generate];
    } else if (event.type === "retried") {
        // A stored chat this window never asked (one restored after a reload) is retryable too.
        const c = current(state, event.saved ? [event.saved] : [], event.session, event.id);
        if (c == null || c.status.kind !== "failed") {
            return [];
        }
        const last = { ...c.turns[c.turns.length - 1] };
        if (event.agent && event.agent !== "") {
            last.agent = event.agent;
        }
        last.model = event.model ?? last.model;
        const turns = [...c.turns.slice(0, -1), last];
        return [start(state, event.session, event.id, turns, event.now)];
    } else if (event.type === "succeeded") {
        const c = running(state, event.session, event.id, event.attempt);
        if (c == null) {
            return [];
        }
        const answer = trim(event.text);
        // A reply without visible text is a failure the user can retry, not an empty answer.
        if (answer === "") {
            put(state, event.session, event.id, {
                turns: c.turns,
                status: { kind: "failed", failure: { reason: "empty" } },
            });
            return [];
        }
        const duration = Math.max(event.now - c.status.started, 0);
        const last = c.turns[c.turns.length - 1];
        const turns = [...c.turns.slice(0, -1), { ...last, answer, duration }];
        put(state, event.session, event.id, { turns, status: { kind: "idle" } });
        return [persist(event.id, turns)];
    } else if (event.type === "failed") {
        const c = running(state, event.session, event.id, event.attempt);
        if (c) {
            put(state, event.session, event.id, {
                turns: c.turns,
                status: { kind: "failed", failure: event.failure },
            });
        }
        return [];
    } else if (event.type === "promote-requested") {
        const c = current(state, event.saved ? [event.saved] : [], event.session, event.id);
        if (c == null || c.status.kind === "running" || c.status.kind === "promoting") {
            return [];
        }
        const turns = answered(c.turns);
        if (turns.length === 0) {
            return [];
        }
        state.issued += 1;
        const attempt = state.issued;
        put(state, event.session, event.id, {
            turns: c.turns,
            status: { kind: "promoting", attempt, prior: c.status },
        });
        return [{ type: "promote", id: event.id, attempt, turns, parent: event.parent, note: trim(event.note) }];
    } else if (event.type === "promote-succeeded" || event.type === "promote-failed") {
        // A closed tab no longer promotes, so its late completion opens nothing.
        const c = promoting(state, event.session, event.id, event.attempt);
        if (c == null) {
            return [];
        }
        put(state, event.session, event.id, { turns: c.turns, status: c.status.prior });
        if (event.type === "promote-failed") {
            return [{ type: "promote-error", message: event.message ?? null }];
        }
        return [{ type: "open-session", id: event.id, server: event.server, sessionId: event.sessionId, note: event.note }];
    }
    // A request still running answers into no chat (its attempt is gone), so it needs no abort.
    const chats = state.sessions[event.session];
    if (chats) {
        delete chats[event.id];
        if (Object.keys(chats).length === 0) {
            delete state.sessions[event.session];
        }
    }
    return [{ type: "delete-chat", id: event.id }];
};

// The question `id`'s tab shows (its first turn's): the live chat's, else the stored one's; null
// when it has none.
machine.tab = function (state, saved, session, id) {
    const c = current(state, saved, session, id);
    return c ? c.turns[0].question : null;
};

// What `id`'s panel shows: its turns and the latest turn's status; null when it has no chat.
machine.view = function (state, saved, session, id) {
    return current(state, saved, session, id);
};

// Whether `id` can start a session: it has an answered turn and neither runs nor promotes.
machine.canPromote = function (state, saved, session, id) {
    const c = current(state, saved, session, id);
    return (
        c != null && c.status.kind !== "running" && c.status.kind !== "promoting" && answered(c.turns).length > 0
    );
};

module.exports = machine;
