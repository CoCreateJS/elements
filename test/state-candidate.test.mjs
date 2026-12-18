import assert from "node:assert/strict";
import test from "node:test";
import { createState } from "../src/state.js";

function fixture() {
    const records = new Map(), messages = [], snapshots = [], applied = [];
    const target = { id: "panel", getAttribute: () => null };
    const source = { id: "trigger", hasAttribute: key => key === "state-controls",
        getAttribute: key => key === "state-controls" ? "panel" : null, dispatchEvent() {} };
    const win = new EventTarget();
    Object.assign(win, {
        sessionStorage: { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) },
        location: { href: "https://example.test/" },
        history: { state: null, pushState(value) { this.state = value; snapshots.push(value); },
            replaceState(value) { this.state = value; snapshots.push(value); },
            back() { this.direction = "back"; }, forward() { this.direction = "forward"; } },
        navigator: { serviceWorker: Object.assign(new EventTarget(), { controller: { postMessage: value => messages.push(value) } }) },
        matchMedia: () => ({ matches: false }), CustomEvent: Event
    });
    const root = { title: "Page", querySelectorAll: () => [target], getElementById: id => id === "panel" ? target : null };
    let data = { hidden: false };
    const state = createState({ root, window: win, collect: async () => data,
        apply: async options => applied.push(options), query: () => [target] });
    return { state, win, source, target, records, messages, snapshots, applied, setData: value => { data = value; } };
}

test("state persists before assignment and publishes the session envelope", async () => {
    const f = fixture();
    await f.state.init();
    await f.state.activate(f.source);
    assert.deepEqual(JSON.parse(f.records.get("state")), { panel: { hidden: false } });
    assert.deepEqual(f.applied.at(-1), { elements: [f.target], data: { hidden: false } });
    assert.equal(f.messages.at(-1).action, "setActiveState");
    assert.equal(f.messages.at(-1).state, f.records.get("state"));
    assert.equal(f.snapshots.length, 2);
    f.state.dispose();
});

test("back and forward commands do not create new snapshots", async () => {
    const f = fixture();
    await f.state.init();
    for (const direction of ["back", "forward"]) {
        f.setData({ href: "$" + direction });
        await f.state.activate(f.source);
        assert.equal(f.win.history.direction, direction);
    }
    assert.equal(f.snapshots.length, 1);
    f.state.dispose();
});

test("popstate restores session snapshot and republishes it", async () => {
    const f = fixture();
    await f.state.init();
    await f.state.activate(f.source);
    const event = new Event("popstate");
    Object.defineProperty(event, "state", { value: { sessionState: '{"panel":{"hidden":true}}', title: "Previous" } });
    f.win.dispatchEvent(event);
    await Promise.resolve();
    assert.equal(f.records.get("state"), event.state.sessionState);
    assert.deepEqual(f.applied.at(-1).data, { hidden: true });
    assert.equal(f.messages.at(-1).state, event.state.sessionState);
    f.state.dispose();
});
