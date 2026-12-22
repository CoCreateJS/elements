import assert from "node:assert/strict";
import test from "node:test";
import { createState } from "../src/state.js";

function fixture() {
    const records = new Map(), messages = [], snapshots = [], applied = [];
    const attributes = new Map();
    const target = { id: "panel", getAttribute: key => attributes.get(key) ?? null,
        getAttributeAsync: async key => attributes.get(key) ?? null,
        setAttribute: (key, value) => attributes.set(key, String(value)),
        removeAttribute: key => attributes.delete(key) };
    const source = { id: "trigger", hasAttribute: key => key === "state-controls",
        getAttribute: key => key === "state-controls" ? "panel" : null,
        getAttributeAsync: async key => key === "state-controls" ? "panel" : null, dispatchEvent() {} };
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
        apply: async options => { applied.push(options); for (const element of options.elements) for (const [key, value] of Object.entries(options.data)) element.setAttribute(key, value); }, query: () => [target] });
    return { state, win, source, target, records, messages, snapshots, applied, setData: value => { data = value; } };
}

test("state persists before assignment and publishes the session envelope", async () => {
    const f = fixture();
    await f.state.init();
    await f.state.activate(f.source);
    assert.deepEqual(JSON.parse(f.records.get("state")), { panel: { hidden: false } });
    assert.deepEqual(f.applied.at(-1).elements, [f.target]);
    assert.deepEqual({ ...f.applied.at(-1).data }, { hidden: false });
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
    await new Promise(resolve => setImmediate(resolve));
    await Promise.resolve();
    assert.equal(f.records.get("state"), event.state.sessionState);
    assert.deepEqual({ ...f.applied.at(-1).data }, { hidden: true });
    assert.equal(f.messages.at(-1).state, event.state.sessionState);
    f.state.dispose();
});

test("unrelated writes do not replay existing destination operations", async () => {
    const f = fixture();
    await f.state.init();
    await f.state.activate(f.source);
    const count = f.applied.length;
    await f.state.write({ other: { title: "Other" } });
    assert.equal(f.applied.length, count);
    f.state.dispose();
});

test("unset restores original attribute presence", async () => {
    const f = fixture();
    f.target.setAttribute("title", "Original");
    await f.state.init();
    await f.state.write({ panel: { title: "Changed", custom: "new" } });
    await f.state.write({ panel: { $unset: ["title", "custom"] } });
    assert.equal(f.target.getAttribute("title"), "Original");
    assert.equal(f.target.getAttribute("custom"), null);
    assert.deepEqual(JSON.parse(f.records.get("state")).panel, {});
    f.state.dispose();
});

test("controls take precedence over legacy state-to", async () => {
    const f = fixture();
    const original = f.source.getAttribute;
    f.source.getAttributeAsync = async key => key === "state-to" ? "other" : original(key);
    await f.state.init();
    await f.state.activate(f.source);
    assert.deepEqual(Object.keys(JSON.parse(f.records.get("state"))), ["panel"]);
    f.state.dispose();
});

test("empty declarations do not create history entries", async () => {
    const f = fixture();
    await f.state.init();
    f.setData({});
    await f.state.activate(f.source);
    assert.equal(f.snapshots.length, 1);
    f.state.dispose();
});

test("initialization is idempotent and focus republishes state", async () => {
    const f = fixture();
    await f.state.init();
    await f.state.init();
    assert.equal(f.snapshots.length, 1);
    const count = f.messages.length;
    f.win.dispatchEvent(new Event("focus"));
    assert.equal(f.messages.length, count + 1);
    f.state.dispose();
    f.win.dispatchEvent(new Event("focus"));
    assert.equal(f.messages.length, count + 1);
});
