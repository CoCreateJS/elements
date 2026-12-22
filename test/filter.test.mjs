import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { test } from "node:test";

const observers = [];
globalThis.filterTest = { observers };
class Attributes {
    constructor(owner) { this.owner = owner; }
    *[Symbol.iterator]() { for (const [name, value] of Object.entries(this.owner.values)) yield { name, value: String(value) }; }
    getNamedItem(name) {
        return Object.hasOwn(this.owner.values, name) ? { name, value: this.owner.values[name] } : null;
    }
}
class Element {
    constructor(tag = "div", values = {}, document = globalThis.document) {
        this.nodeType = 1;
        this.tagName = tag.toUpperCase();
        this.values = { ...values };
        this.attributes = new Attributes(this);
        this.ownerDocument = document;
        this.parentElement = null;
        this.children = [];
        this.isConnected = true;
        this.listeners = new Map();
        this.value = "";
        this.id = values.id ?? "";
        if (document) document.elements.push(this);
    }
    hasAttribute(name) { return Object.hasOwn(this.values, name); }
    getAttribute(name) { return this.hasAttribute(name) ? String(this.values[name]) : null; }
    async getAttributeAsync(name) { return this.getAttribute(name); }
    setAttribute(name, value) { this.values[name] = String(value); if (name === "id") this.id = String(value); }
    removeAttribute(name) { delete this.values[name]; }
    matches(selector) {
        return selector.split(",").some(part => {
            const text = part.trim();
            const tag = text.match(/^[a-z][\w-]*/i)?.[0];
            const id = text.match(/#([\w-]+)/)?.[1];
            const attrs = [...text.matchAll(/\[([^\]]+)\]/g)].map(match => match[1]);
            return (!tag || this.tagName.toLowerCase() === tag.toLowerCase()) &&
                (!id || this.id === id) && attrs.every(name => this.hasAttribute(name));
        });
    }
    append(...children) {
        for (const child of children) { child.parentElement = this; this.children.push(child); }
    }
    querySelectorAll(selector) {
        const result = [];
        const visit = node => { for (const child of node.children) { if (child.matches(selector)) result.push(child); visit(child); } };
        visit(this);
        return result;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
    addEventListener(name, callback) { if (!this.listeners.has(name)) this.listeners.set(name, new Set()); this.listeners.get(name).add(callback); }
    removeEventListener(name, callback) { this.listeners.get(name)?.delete(callback); }
    listenerCount(name) { return this.listeners.get(name)?.size ?? 0; }
    dispatchInput(detail = {}, target = this) {
        for (const callback of this.listeners.get("input") ?? []) callback({ detail, target, currentTarget: this });
    }
    async getValue() { return this.value; }
}
class Document {
    constructor() { this.nodeType = 9; this.elements = []; this.defaultView = globalThis.window; }
    querySelectorAll(selector) { return this.elements.filter(element => element.isConnected && element.matches(selector)); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}
globalThis.window = {};
globalThis.document = new Document();
const utilsBrowser = import.meta.resolve("@cocreate/utils/browser");
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === "@cocreate/observer")
            return { url: "data:text/javascript," + encodeURIComponent("export default { init(configs) { globalThis.filterTest.observers.push(...configs); } }"), shortCircuit: true };
        if (specifier === "@cocreate/utils")
            return { url: "data:text/javascript," + encodeURIComponent(`export { queryElements, dotNotationToObject, getData } from ${JSON.stringify(utilsBrowser)};`), shortCircuit: true };
        return nextResolve(specifier, context);
    }
});
const filter = await import("../src/filter.js");
hooks.deregister();
const observer = name => observers.find(item => item.name === name);
const settle = () => new Promise(resolve => setImmediate(resolve));

test("declarative filter composition, values and cleanup", async () => {
    const control = new Element("input", {
        filter: JSON.stringify({
            query: { active: true, "profile.score.$gte": 2 },
            sort: [{ key: "name", direction: "desc" }, { key: "price", direction: "asc" }],
            group: [{ key: "region", limit: 2 }, { key: "category", limit: 0 }],
            search: [{ value: "seed", operator: "and", caseSensitive: false }],
            key: { score: 1 },
            limit: 30
        }),
        "filter.query.name.$regex": "^A", "filter.query.name.$options": "i",
        "filter-key": "search[1]", "filter.limit": "0"
    });
    control.value = { value: ["pine", "oak"], operator: "and", caseSensitive: true };
    await filter.initialize(control);
    const composed = control.filter.get();
    assert.equal(composed.query.active, true);
    assert.equal(composed.query.profile.score.$gte, 2);
    assert.equal(composed.query.name.$regex, "^A");
    assert.equal(composed.query.name.$options, "i");
    assert.equal(composed.key.score, 1);
    assert.deepEqual(composed.search, [
        { value: "seed", operator: "and", caseSensitive: false },
        { value: ["pine", "oak"], operator: "and", caseSensitive: true }
    ]);
    assert.deepEqual(composed.sort, [
        { key: "name", direction: "desc" }, { key: "price", direction: "asc" }
    ]);
    assert.deepEqual(composed.group, [
        { key: "region", limit: 2 }, { key: "category", limit: 0 }
    ]);
    assert.equal(composed.limit, 0);
    assert.equal(composed.index, 0);
    assert.equal(control.listenerCount("input"), 1);

    const same = control.filter.get();
    same.query.active = false;
    same.sort.reverse();
    assert.equal(control.filter.get().query.active, true, "get() must not mutate stored contributions");
    assert.equal(control.filter.get().sort[0].key, "name");

    control.removeAttribute("filter.query.name.$regex");
    control.removeAttribute("filter.query.name.$options");
    observer("filterAttributes").callback({ target: control, attributeName: "filter.query.name.$regex" });
    await settle();
    const withoutQuery = control.filter.get();
    assert.equal(Object.hasOwn(withoutQuery.query, "name"), false);
    assert.equal(withoutQuery.key.score, 1);

    control.isConnected = false;
    filter.remove(control);
    assert.equal(control.filter, undefined);
    assert.equal(control.listenerCount("input"), 0);
});

test("multiple controls associate by existing queryElements and coalesce stale async values", async () => {
    const targetA = new Element("div", { id: "target-a" });
    const targetB = new Element("div", { id: "target-b" });
    const reads = new Map([[targetA, 0], [targetB, 0]]);
    for (const target of [targetA, targetB]) target.read = () => { reads.set(target, reads.get(target) + 1); };
    const first = new Element("input", { "filter-query": "$document #target-a, $document #target-b", "filter-key": "query.active", "filter-value": "true" });
    await filter.initialize(first);
    assert.deepEqual([...targetA.filter.elements], [first]);
    assert.deepEqual([...targetB.filter.elements], [first]);

    const second = new Element("input", { "filter-query": "$document #target-a", "filter-key": "key.score", "filter-value": "8" });
    await filter.initialize(second);
    assert.deepEqual(targetA.filter.get().query, { active: "true" });
    assert.equal(targetA.filter.get().key.score, "8");
    assert.equal(targetB.filter.elements.size, 1);
    assert.equal(first.listenerCount("input"), 0, "explicit values do not need input listeners");
    assert.equal(second.listenerCount("input"), 0);

    first.setAttribute("filter-query", "$document #target-b");
    observer("filterAttributes").callback({ target: first, attributeName: "filter-query" });
    await settle();
    assert.equal(targetA.filter.elements.has(first), false, "changing the target selector releases the old association");
    assert.equal(targetB.filter.elements.has(first), true);
    assert.deepEqual([...first.filter.targets], [targetB]);
    first.setAttribute("filter-query", "$document #target-a, $document #target-b");
    observer("filterAttributes").callback({ target: first, attributeName: "filter-query" });
    await settle();
    assert.equal(targetA.filter.elements.has(first), true, "changing the selector back restores the association");

    let releaseOld, startedOld;
    const oldGate = new Promise(resolve => { releaseOld = resolve; });
    const oldStarted = new Promise(resolve => { startedOld = resolve; });
    let currentValue = "old";
    first.getValue = async () => {
        if (currentValue === "old") { startedOld(); await oldGate; }
        return currentValue;
    };
    first.removeAttribute("filter-value");
    first.setAttribute("filter-key", "query.name");
    first.value = "old";
    observer("filterAttributes").callback({ target: first, attributeName: "filter-key" });
    await oldStarted;
    currentValue = "new";
    first.value = "new";
    first.dispatchInput();
    await settle();
    releaseOld();
    await settle();
    await settle();
    assert.equal(targetA.filter.get().query.name, "new", "late async values must not replace newer contributions");
    assert.equal(targetB.filter.get().query.name, "new");

    const before = reads.get(targetA);
    first.dispatchInput({ skip: true });
    first.dispatchInput({}, targetA);
    await settle();
    assert.equal(reads.get(targetA), before, "programmatic and bubbled inputs do not recompose filters");

    first.isConnected = false;
    filter.remove(first);
    assert.equal(targetA.filter.elements.has(first), false);
    assert.equal(targetB.filter.elements.has(first), false);
    first.isConnected = true;
    first.setAttribute("filter-key", "query.active");
    await filter.initialize(first);
    assert.equal(first.filter.targets.size, 2, "a reinserted control rediscovers its existing targets");
    assert.equal(targetA.filter.elements.has(first), true);
    assert.equal(targetB.filter.elements.has(first), true);
    filter.remove(first);
    assert.equal(second.filter.targets.has(targetA), true);
    filter.remove(second);
    filter.remove(targetA);
    filter.remove(targetB);
});

test("Observer hooks cover inserted nodes, attribute updates and removals", async () => {
    assert.equal(typeof observer("filterAddedNodes").callback, "function");
    assert.equal(typeof observer("filterAttributes").callback, "function");
    assert.equal(typeof observer("filterRemovedNodes").callback, "function");
    const target = new Element("div", { id: "observed-target" });
    target.read = () => {};
    const control = new Element("input", { "filter-query": "$document #observed-target", "filter-key": "query.name", "filter-value": "Ada" });
    observer("filterAddedNodes").callback({ target: control });
    await settle();
    assert.equal(target.filter.elements.has(control), true);
    control.setAttribute("filter-query", "$document #missing-target");
    observer("filterAttributes").callback({ target: control, attributeName: "filter-query" });
    await settle();
    assert.equal(target.filter.elements.has(control), false);
    control.isConnected = false;
    observer("filterRemovedNodes").callback({ target: control });
    assert.equal(control.filter, undefined);
});

test("custom non-input controls can asynchronously contribute search values", async () => {
    const control = new Element("co-create-picker", {
        "filter-key": "search[]"
    });
    control.getValue = async () => ({ value: ["A", "B"], operator: "or", caseSensitive: false });
    await filter.initialize(control);
    assert.deepEqual(control.filter.get().search, [
        { value: ["A", "B"], operator: "or", caseSensitive: false }
    ]);
    assert.equal(control.listenerCount("input"), 1);
    control.isConnected = false;
    filter.remove(control);
    assert.equal(control.listenerCount("input"), 0);
});

test("integrated Filter does not require the removed standalone dependency", async () => {
    const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    assert.equal(packageJson.dependencies?.["@cocreate/filter"], undefined);
    assert.equal(packageJson.devDependencies?.["@cocreate/filter"], undefined);
});
