import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Isolate the draft from the legacy runtime and exercise its Observer
// callbacks, CRUD payloads and listener lifecycle through dependency doubles.
const observers = [];
const actions = [];
const listeners = new Map();
globalThis.awarenessTest = { observers, listeners, actions, attributeReads: 0, filterReads: 0 };
// Exercise the real Utils getData implementation while isolating the other
// browser dependencies. The override supports testing sibling dev checkouts.
const getDataUrl = process.env.COCREATE_GET_DATA_URL ??
    new URL("./modules/dom/getData.js", import.meta.resolve("@cocreate/utils/browser")).href;
const moduleSources = {
    "@cocreate/actions": "export default { init: configs => globalThis.awarenessTest.actions.push(...configs) };",
    "@cocreate/observer": "export default { init: configs => globalThis.awarenessTest.observers.push(...configs) }",
    "@cocreate/events/core": `
        const listeners = globalThis.awarenessTest.listeners;
        export function on(event, callback) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event).add(callback);
        }
        export function off(event, callback) {
            listeners.get(event)?.delete(callback);
            if (!listeners.get(event)?.size) listeners.delete(event);
        }
    `,
    "@cocreate/filter": `
        const filters = new Map();
        export default {
            filters,
            async init(element) {
                await Promise.resolve();
                const targets = element.filterTargets ?? (element.hasAttribute("filter-limit") ? [element] : []);
                for (const target of targets) {
                    if (!filters.has(target)) filters.set(target, {
                        limit: Number(target.getAttribute("filter-limit") ?? 20),
                        index: 0
                    });
                    target.getFilter ??= async () => {
                        globalThis.awarenessTest.filterReads++;
                        return filters.get(target);
                    };
                }
            }
        };
    `,
    "@cocreate/utils": `
        export { getData } from ${JSON.stringify(getDataUrl)};
        export { getValueFromObject } from ${JSON.stringify(new URL("../object/getValueFromObject.js", getDataUrl).href)};
        export const queryElements = ({ element }) => element.filterTargets ?? [element];
        export function setAttributeNames(attributes) {
            Object.assign(window.CoCreateConfig.attributes, attributes);
        }
        export function getAttributes(element) {
            globalThis.awarenessTest.attributeReads++;
            const result = {};
            for (const name of Object.keys(element.attributes)) {
                const variable = window.CoCreateConfig.attributes[name];
                if (variable) result[variable] = element.getAttribute(name);
            }
            return result;
        }
    `,
    "@cocreate/evaluate": "export const evaluateSync = options => globalThis.awarenessTest.evaluate?.(options) ?? options.executeAST;",
    "@cocreate/element-prototype": "export default {}"
};
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (Object.hasOwn(moduleSources, specifier))
            return { url: "data:text/javascript," + encodeURIComponent(moduleSources[specifier]), shortCircuit: true };
        return nextResolve(specifier, context);
    }
});

class Element {
    constructor(tag, attributes = {}, children = []) {
        this.tag = tag;
        this.attributes = { ...attributes };
        this.children = children;
        this.isConnected = true;
        this.events = new Map();
        for (const child of children) child.parent = this;
    }
    hasAttribute(key) { return Object.hasOwn(this.attributes, key); }
    getAttribute(key) { return this.attributes[key] ?? null; }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    matches(selector) {
        return selector.split(",").some(part => {
            const tag = part.trim().match(/^[a-z]+/i)?.[0];
            return (!tag || tag === this.tag) &&
                [...part.matchAll(/\[([^\]]+)\]/g)].every(match => this.hasAttribute(match[1]));
        });
    }
    closest(selector) {
        for (let element = this; element; element = element.parent)
            if (element.matches(selector)) return element;
        return null;
    }
    querySelectorAll(selector) {
        return this.children.flatMap(child => [
            ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)
        ]);
    }
    addEventListener(event, callback) {
        if (!this.events.has(event)) this.events.set(event, new Set());
        this.events.get(event).add(callback);
    }
    removeEventListener(event, callback) { this.events.get(event)?.delete(callback); }
    dispatchEvent(event) {
        this.lastEvent = event;
        for (const callback of this.events.get(event.type) ?? []) callback(event);
        return true;
    }
    async input(detail) {
        for (const callback of this.events.get("input") ?? [])
            await callback({ target: this, currentTarget: this, detail });
    }
    async setValue(value, skip) {
        this.value = value;
        await this.input({ skip });
    }
    async getValue() { return this.value; }
}

const requests = [];
const requestOptions = [];
let createdCount = 0;
let execute = async payload => {
    const [, type, operation] = payload.execute.split(".");
    return {
        ...payload,
        success: true,
        [type]: payload[type].map(record => ({
            name: "Frank", email: "frank@example.test", ...record,
            ...(operation === "create" ? { uuid: "created-" + ++createdCount } : {})
        }))
    };
};
globalThis.window = { CoCreateConfig: { attributes: { index: "index", updateName: "updateName", updatename: "updateName" } }, CoCreate: { db: { execute: (payload, options) => {
    requests.push(payload);
    requestOptions.push(options);
    return execute(payload);
} } } };

const name = new Element("h1", { key: "name" });
const email = new Element("input", { key: "email", realtime: "true" });
const form = new Element("form", { array: "contacts", object: "one", database: "app" }, [name, email]);
const standalone = new Element("div", { array: "contacts", object: "two", key: "name", contenteditable: "true" });
const elements = [form, name, email, standalone];
globalThis.document = { querySelectorAll: selector => elements.filter(element => element.matches(selector)) };
const { initialize, remove } = await import("../src/awareness.js");
hooks.deregister();

const settle = () => new Promise(resolve => setImmediate(resolve));
const mutate = (name, element) => observers.find(observer => observer.name === name).callback({ target: element });
const emit = async (event, response) => Promise.all([...listeners.get(event) ?? []].map(listener => listener(response)));
const updateCount = () => requests.filter(request => request.execute.endsWith(".update")).length;

test("isolated leaf awareness contract", async t => {
    await t.test("form owns inherited reads while standalone tags initialize independently", async () => {
        await settle();
        assert.ok(requests.some(request => request.execute === "db.object.read" && request.object[0].uuid === "one"));
        assert.ok(requests.some(request => request.execute === "db.object.read" && request.object[0].uuid === "two"));
        assert.equal(name.value, "Frank");
        assert.equal(email.value, "frank@example.test");
        assert.equal(standalone.value, "Frank");
        assert.ok(form.awareness);
        assert.equal(name.awareness, undefined);
        assert.equal(email.awareness, undefined);
        assert.equal(listeners.get("awareness.one").size, 1);
        assert.equal(requests.filter(request => request.execute === "db.object.read" && request.object[0].uuid === "one").length, 1);
        assert.equal(updateCount(), 0, "programmatic value changes must not save");
        for (const element of elements) {
            assert.equal(typeof element.read, "function");
            assert.equal(typeof element.save, "function");
        }
    });

    await t.test("inherited fields support explicit delegated read and individual save", async () => {
        await name.read();
        name.value = "Francisco";
        await name.save();
        assert.deepEqual(requests.at(-1), {
            execute: "db.object.update", database: "app", array: "contacts",
            object: [{ uuid: "one", name: "Francisco" }]
        });
    });

    await t.test("methods reuse initialized attributes and retain explicit transport options", async () => {
        standalone.attributes.broadcast = "false";
        standalone.attributes["broadcast-sender"] = "true";
        standalone.attributes.organizationid = "org";
        standalone.attributes.upsert = "true";
        standalone.attributes.title = "not a CRUD attribute";
        mutate("awarenessAttributes", standalone);
        await settle();
        const count = globalThis.awarenessTest.attributeReads;
        const read = await standalone.read();
        assert.equal(read.broadcast, false);
        assert.equal(read.broadcastSender, true);
        assert.equal(read.organizationId, "org");
        assert.equal(Object.hasOwn(read, "upsert"), false);
        assert.equal(Object.hasOwn(read, "broadcastClient"), false);
        assert.equal(Object.hasOwn(read, "title"), false);
        standalone.value = "Changed";
        await standalone.save();
        assert.deepEqual(requests.at(-1), {
            execute: "db.object.update", array: "contacts",
            organizationId: "org", broadcast: false, broadcastSender: true, upsert: true,
            object: [{ uuid: "two", name: "Changed" }]
        });
        assert.equal(globalThis.awarenessTest.attributeReads, count);
        delete standalone.attributes.broadcast;
        delete standalone.attributes.upsert;
        mutate("awarenessAttributes", standalone);
        await settle();
        await standalone.save();
        assert.equal(Object.hasOwn(requests.at(-1), "broadcast"), false);
        assert.equal(Object.hasOwn(requests.at(-1), "upsert"), false);
    });

    await t.test("form save aggregates only form-owned keyed fields", async () => {
        const independent = new Element("span", { array: "other", object: "three", key: "name" });
        independent.parent = form;
        form.children.push(independent);
        initialize(independent);
        await settle();
        await form.save();
        assert.deepEqual(requests.at(-1).object, [{ uuid: "one", name: "Francisco", email: "frank@example.test" }]);
        independent.isConnected = false;
        form.children = form.children.filter(child => child !== independent);
        remove(independent);
    });

    await t.test("realtime is optional and skips programmatic input", async () => {
        const count = updateCount();
        email.value = "new@example.test";
        await email.input();
        await settle();
        assert.equal(updateCount(), count + 1);
        assert.deepEqual(requests.at(-1).object, [{ uuid: "one", email: "new@example.test" }]);
        await name.input();
        await email.input({ skip: true });
        email.attributes.realtime = "false";
        await email.input();
        assert.equal(updateCount(), count + 1);
        email.attributes.realtime = "true";
    });

    await t.test("form awareness updates inherited fields but not unrelated bindings", async () => {
        const unrelatedValue = standalone.value;
        const count = updateCount();
        await emit("awareness.one", { success: true, execute: "db.object.update", array: "contacts",
            object: [{ uuid: "one", name: "Updated", email: "updated@example.test" }] });
        assert.equal(name.value, "Updated");
        assert.equal(email.value, "updated@example.test");
        assert.equal(standalone.value, unrelatedValue);
        assert.equal(updateCount(), count);
    });

    await t.test("awareness delivers matching resolved records without changing unmatched fields", async () => {
        const name = new Element("input", { array: "contacts", object: "update-target", key: "name" });
        const city = new Element("input", { array: "contacts", object: "update-target", key: "profile.city" });
        try {
            initialize(name);
            initialize(city);
            await settle();
            name.value = "local edit";
            city.value = "Lima";
            const response = { success: true, execute: "db.object.update", array: "contacts",
                object: [{ uuid: "other", profile: { city: "Rome" } },
                    { uuid: "update-target", profile: { city: "Paris" } }] };
            const original = JSON.stringify(response);
            const count = updateCount();
            await emit("awareness.update-target", response);
            assert.equal(name.value, "local edit");
            assert.equal(city.value, "Paris");
            assert.equal(JSON.stringify(response), original);
            await emit("awareness.update-target", { ...response,
                object: [{ uuid: "update-target", name: "" }] });
            assert.equal(name.value, "");
            assert.equal(city.value, "Paris");
            assert.equal(updateCount(), count);
        } finally { remove(name); remove(city); }
    });

    await t.test("form resource mutation rebinds children and delivers their data", async () => {
        const before = requests.length;
        name.value = "old name";
        email.value = "old email";
        form.attributes.object = "four";
        mutate("awarenessAttributes", form);
        mutate("awarenessAttributes", form);
        await settle();
        assert.ok(requests.slice(before).some(request => request.execute === "db.object.read" && request.object[0].uuid === "four"));
        assert.equal(name.value, "Frank");
        assert.equal(email.value, "frank@example.test");
        assert.equal(listeners.has("awareness.one"), false);
        assert.equal(listeners.get("awareness.four").size, 1);
        name.value = "New binding";
        await name.save();
        assert.equal(requests.at(-1).object[0].uuid, "four");
    });

    await t.test("late child delegates its read without overwriting siblings", async () => {
        const late = new Element("span", { key: "name" });
        late.parent = form;
        form.children.push(late);
        name.value = "unsaved sibling";
        const before = requests.length;
        mutate("awarenessAddedNodes", late);
        await settle();
        assert.ok(requests.slice(before).some(request => request.execute === "db.object.read" && request.object[0].uuid === "four"));
        assert.equal(late.value, "Frank");
        assert.equal(name.value, "unsaved sibling");
        late.isConnected = false;
        form.children = form.children.filter(child => child !== late);
        mutate("awarenessRemovedNodes", late);
        assert.equal(late.read, undefined);
        assert.equal(listeners.get("awareness.four").size, 1);
    });

    await t.test("storage, database and array resolve the deepest declared resource", async () => {
        const fixtures = [
            ["storage", { storage: "storage-id" }, {}],
            ["database", { storage: "production", database: "database-id" }, { storage: "production" }],
            ["array", { storage: "production", database: "app", array: "array-id" }, { storage: "production", database: "app" }]
        ];
        assert.equal(Object.hasOwn(window.CoCreateConfig.attributes, "index"), false);
        assert.equal(Object.hasOwn(window.CoCreateConfig.attributes, "updateName"), false);
        assert.equal(Object.hasOwn(window.CoCreateConfig.attributes, "updatename"), false);
        for (const [type, attributes, scope] of fixtures) {
            const field = new Element("h1", { ...attributes, key: "name", index: "ignored" });
            initialize(field);
            await settle();
            assert.deepEqual(requests.at(-1), {
                ...scope, execute: `db.${type}.read`, [type]: [{ uuid: type + "-id" }]
            });
            field.value = "Renamed";
            await field.save();
            assert.deepEqual(requests.at(-1), {
                ...scope, execute: `db.${type}.update`, [type]: [{ uuid: type + "-id", name: "Renamed" }]
            });
            await emit("awareness." + type + "-id", {
                success: true, execute: `db.${type}.update`, ...scope,
                [type]: [{ uuid: type + "-id", name: "Incoming" }]
            });
            assert.equal(field.value, "Incoming");
            remove(field);
        }
    });

    await t.test("empty resource creates once, adopts the UUID and subsequent saves update", async () => {
        const fixtures = [
            ["storage", {}, {}],
            ["database", { storage: "production" }, { storage: "production" }],
            ["array", { storage: "production", database: "app" }, { storage: "production", database: "app" }],
            ["object", { array: "contacts" }, { array: "contacts" }]
        ];
        for (const [type, attributes, scope] of fixtures) {
            const field = new Element("input", { ...attributes, [type]: "", key: "name", upsert: "true" });
            const count = requests.length;
            initialize(field);
            await settle();
            assert.equal(requests.length, count, "empty resource must not automatically read");
            assert.equal(field.awareness, undefined);
            assert.equal(typeof field.save, "function");
            field.value = "New";
            const [result] = await Promise.all([field.save(), field.save()]);
            const uuid = result[type][0].uuid;
            assert.equal(field.getAttribute(type), uuid);
            assert.deepEqual(requests[count], {
                ...scope, execute: `db.${type}.create`, [type]: [{ name: "New" }]
            });
            assert.equal(requests.slice(count).filter(request => request.execute.endsWith(".create")).length, 1);
            assert.equal(listeners.get("awareness." + uuid).size, 1);
            await settle();
            field.value = "Changed";
            await field.save();
            assert.deepEqual(requests.at(-1), {
                ...scope, execute: `db.${type}.update`, upsert: true, [type]: [{ uuid, name: "Changed" }]
            });
            remove(field);
        }
    });

    await t.test("new form owns creation and rebinds inherited fields", async () => {
        const first = new Element("input", { key: "name" });
        const second = new Element("input", { key: "email" });
        const fresh = new Element("form", { array: "contacts", object: "" }, [first, second]);
        const count = requests.length;
        for (const element of [fresh, first, second]) initialize(element);
        await settle();
        assert.equal(requests.length, count);
        first.value = "New name";
        second.value = "new@example.test";
        const result = await fresh.save();
        const uuid = result.object[0].uuid;
        assert.equal(fresh.getAttribute("object"), uuid);
        assert.deepEqual(requests[count], {
            execute: "db.object.create", array: "contacts",
            object: [{ name: "New name", email: "new@example.test" }]
        });
        await settle();
        assert.ok(requests.slice(count).some(request => request.execute === "db.object.read" && request.object[0].uuid === uuid));
        assert.equal(first.value, "Frank");
        assert.equal(second.value, "frank@example.test");
        assert.equal(listeners.get("awareness." + uuid).size, 1);
        assert.ok(fresh.awareness);
        assert.equal(first.awareness, undefined);
        assert.equal(second.awareness, undefined);
        second.value = "after@example.test";
        await second.save();
        assert.deepEqual(requests.at(-1).object, [{ uuid, email: "after@example.test" }]);
        for (const element of [fresh, first, second]) remove(element);
    });

    await t.test("save action completes after the create response and UUID adoption", async () => {
        const field = new Element("input", { key: "name" });
        const fresh = new Element("form", { array: "contacts", object: "" }, [field]);
        const previous = execute;
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        let started = false;
        let completion;
        try {
            initialize(fresh);
            initialize(field);
            field.value = "Pending";
            execute = async payload => {
                if (payload.execute === "db.object.create") {
                    started = true;
                    await gate;
                }
                return previous(payload);
            };
            const action = actions.find(action => action.name === "save");
            assert.equal(action.endEvent, "saved");
            const pending = action.callback({
                element: fresh,
                form: fresh,
                end: result => { completion = { result, uuid: fresh.getAttribute("object") }; },
                abort: error => { throw new Error(error.message); }
            });
            await settle();
            assert.equal(started, true);
            assert.equal(completion, undefined);
            assert.equal(fresh.getAttribute("object"), "");
            release();
            await pending;
            assert.ok(completion.uuid);
            assert.equal(completion.result.result[0].object[0].uuid, completion.uuid);
            await settle();
        } finally {
            release();
            execute = previous;
            remove(field);
            remove(fresh);
        }
    });

    await t.test("failed creation does not acquire an identity or subscription", async () => {
        const field = new Element("input", { array: "contacts", object: "", key: "name" });
        initialize(field);
        field.value = "Failed";
        const previous = execute;
        execute = async payload => ({ ...payload, success: false, error: ["create failed"] });
        try {
            assert.equal((await field.save()).success, false);
            assert.equal(field.getAttribute("object"), "");
            assert.equal(field.awareness, undefined);
        } finally {
            execute = previous;
            remove(field);
        }
    });

    await t.test("keyless filter target reads without requiring Render, subscribes to branch and refreshes locally", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter-limit": "3" });
        const previous = execute;
        let records = [];
        execute = async payload => ({
            ...payload, success: true, object: records, awareness: ["contacts-branch", ...records.map(record => record.uuid)],
            filter: { ...payload.filter, index: records.length, count: records.length }
        });
        try {
            const count = requests.length;
            await initialize(target);
            await settle();
            assert.equal(requests.length, count + 1);
            assert.deepEqual(requests.at(-1), {
                array: "contacts", object: [], execute: "db.object.read", filter: { limit: 3, index: 0 }
            });
            assert.equal(target.lastEvent.type, "fetchedData");
            assert.deepEqual(target.lastEvent.detail.object, []);
            assert.equal(target.value, undefined);
            assert.equal(listeners.get("awareness.contacts-branch").size, 1);
            const filterReads = globalThis.awarenessTest.filterReads;
            records = [{ uuid: "member", name: "New" }];
            await emit("awareness.contacts-branch", { success: true, execute: "db.object.create" });
            assert.deepEqual(requestOptions.at(-1), { localOnly: true });
            assert.equal(globalThis.awarenessTest.filterReads, filterReads);
            assert.equal(target.lastEvent.detail.object[0].uuid, "member");
            assert.equal(listeners.has("awareness.member"), false);
            await target.setFilter({ limit: 2, query: { name: "New" } });
            assert.deepEqual(requests.at(-1).filter, { limit: 2, query: { name: "New" } });
            const before = requests.length;
            await target.save();
            assert.equal(requests.length, before, "collection save must not create an object");
            await target.setFilter({ isFilter: false });
            assert.equal(listeners.has("awareness.contacts-branch"), false);
            assert.equal(requests.length, before);
        } finally { remove(target); execute = previous; }
    });

    await t.test("an external filter can activate a keyless target without a local filter-limit", async () => {
        const target = new Element("div", { array: "contacts", object: "" });
        const control = new Element("input", { "filter-query": "#target", "filter-query-key": "name" });
        control.filterTargets = [target];
        const previous = execute;
        execute = async payload => ({ ...payload, success: true, object: [], awareness: ["external-branch"] });
        try {
            initialize(target);
            assert.equal(target.read, undefined);
            await mutate("awarenessFilterControls", control);
            await settle();
            assert.equal(typeof target.read, "function");
            assert.equal(requests.at(-1).filter.limit, 20);
            assert.equal(listeners.get("awareness.external-branch").size, 1);
        } finally { remove(target); execute = previous; }
        assert.equal(listeners.has("awareness.external-branch"), false);
    });

    await t.test("Render is optional; filtered field and render consumers use the same read path", async () => {
        const field = new Element("span", { array: "contacts", object: "", key: "name", "filter-limit": "2" });
        const source = new Element("div", { array: "contacts", object: "", "filter-limit": "2", "render-query": "#rows" });
        source.renderData = async response => { source.renderedResponse = response; };
        const previous = execute;
        execute = async payload => ({
            ...payload, success: true, object: [{ uuid: "a", name: "Frank" }, { uuid: "b", name: "Ana" }],
            awareness: ["filter-branch", "a", "b"]
        });
        try {
            await initialize(field);
            await initialize(source);
            await settle();
            assert.deepEqual(field.value, ["Frank", "Ana"]);
            assert.equal(source.renderedResponse.object.length, 2);
            assert.equal(listeners.get("awareness.filter-branch").size, 2);
            assert.equal(listeners.has("awareness.a"), false);
        } finally { remove(field); remove(source); execute = previous; }
        assert.equal(listeners.has("awareness.filter-branch"), false);
    });

    await t.test("render consumers receive the complete response independently of sibling labels", async () => {
        const label = new Element("span", { array: "apps", object: "app-id", key: "name", read: "false" });
        const table = new Element("div", { array: "apps", object: "app-id", key: "fields", "render-query": "template" });
        label.value = "server-rendered label";
        const previous = execute;
        const record = { uuid: "app-id", name: "Cluster", fields: [{ key: "name", label: "Name" }] };
        let rendered;
        table.renderData = async response => { rendered = response; };
        execute = async payload => ({ ...payload, success: true, object: [record] });
        try {
            initialize(label);
            initialize(table);
            await settle();
            assert.equal(label.value, "server-rendered label");
            assert.equal(rendered.execute, "db.object.read");
            assert.deepEqual(rendered.object, [record]);
            assert.equal(table.value, undefined);
        } finally { remove(label); remove(table); execute = previous; }
    });

    await t.test("loaded window is element-owned; branch refresh uses its original offset and full length", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter-limit": "20", "filter-index": "10" });
        target.getFilter = async () => ({ index: 10, limit: 20 });
        target.renderData = async response => { target.renderedResponse = response; };
        const previous = execute;
        let records = Array.from({ length: 150 }, (_, index) => ({ uuid: "item-" + index, index }));
        execute = async payload => {
            const start = payload.filter.startingIndex ?? payload.filter.index ?? 0;
            const page = records.slice(start, payload.filter.limit ? start + payload.filter.limit : undefined);
            return { ...payload, success: true, object: page,
                awareness: ["pagination-branch", ...page.map(record => record.uuid)],
                filter: { ...payload.filter, startingIndex: start, index: start + page.length, count: records.length } };
        };
        try {
            await initialize(target);
            await settle();
            assert.equal(target.data.object.length, 20);
            assert.equal(target.data, target.awareness.response);
            for (let i = 0; i < 4; i++)
                await target.setFilter({ index: 999, limit: 20, loadMore: true });
            assert.equal(target.data.object.length, 100);
            assert.equal(target.data.filter.startingIndex, 10);
            assert.equal(target.data.filter.index, 110);
            assert.equal(target.data.filter.count, 150);
            assert.equal(target.awareness.data.filter.limit, 20);
            assert.equal(target.renderedResponse, target.data);
            records.splice(98, 0, { uuid: "inserted", index: 97.5 });
            await emit("awareness.pagination-branch", { success: true, execute: "db.object.create" });
            assert.deepEqual(requestOptions.at(-1), { localOnly: true });
            assert.equal(requests.at(-1).filter.startingIndex, 10);
            assert.equal(requests.at(-1).filter.index, 10);
            assert.equal(requests.at(-1).filter.limit, 100);
            assert.equal(target.data.object[88].uuid, "inserted");
            assert.equal(target.data.object.length, 100);
            assert.equal(target.data.filter.count, 151);
            assert.equal(target.renderedResponse, target.data);
            records[98] = { ...records[98], index: 98.25 };
            await emit("awareness.pagination-branch", { success: true, execute: "db.object.update" });
            assert.deepEqual(requestOptions.at(-1), { localOnly: true });
            assert.equal(target.renderedResponse.object[88].index, 98.25);
            records.splice(98, 1);
            await emit("awareness.pagination-branch", { success: true, execute: "db.object.delete" });
            assert.equal(target.data.object[88].uuid, "item-98");
            assert.equal(target.renderedResponse, target.data);
            assert.deepEqual(requestOptions.at(-1), { localOnly: true });
            assert.equal(target.data.object.length, 100);
            await target.setFilter({ index: 10, limit: 20, query: { other: true } });
            assert.equal(target.data.object.length, 20);
            assert.equal(target.data.filter.startingIndex, 10);
            assert.equal(target.data.filter.limit, 20);
        } finally { remove(target); execute = previous; }
        assert.equal(target.data, undefined);
    });

    await t.test("append deduplicates UUIDs without mutating the response and advances duplicate-only pages", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter-limit": "3" });
        const previous = execute;
        let response;
        let original;
        target.renderData = async data => { target.renderedResponse = data; };
        execute = async payload => {
            const start = payload.filter.startingIndex ?? payload.filter.index ?? 0;
            const ids = start === 0 ? ["a"] : start === 1 ? ["a", "b", "b"] : ["b"];
            response = { ...payload, success: true, object: ids.map(uuid => ({ uuid })),
                awareness: ["dedup-branch", ...ids],
                filter: { ...payload.filter, startingIndex: start, index: start + ids.length, count: 5 } };
            original = JSON.stringify(response);
            return response;
        };
        try {
            await initialize(target);
            await settle();
            await target.setFilter({ limit: 3, loadMore: true });
            assert.deepEqual(target.data.object.map(record => record.uuid), ["a", "b"]);
            assert.equal(target.data.filter.index, 4);
            assert.equal(JSON.stringify(response), original);
            await target.setFilter({ limit: 3, loadMore: true });
            assert.deepEqual(target.data.object.map(record => record.uuid), ["a", "b"]);
            assert.equal(target.data.filter.index, 5);
            assert.equal(target.renderedResponse, target.data);
            assert.equal(JSON.stringify(response), original);
            assert.equal(Object.hasOwn(target.data.filter, "loadMore"), false);
            assert.equal(Object.hasOwn(target.data.filter, "overwrite"), false);
        } finally { remove(target); execute = previous; }
    });

    await t.test("empty windows retain configured limit; native data and disabled data are handled safely", async () => {
        const target = new Element("object", { array: "contacts", object: "", "filter-limit": "3" });
        target.data = "native-url";
        const previous = execute;
        let records = [];
        execute = async payload => ({ ...payload, success: true, object: records,
            awareness: ["empty-window", ...records.map(record => record.uuid)],
            filter: { ...payload.filter, startingIndex: 0, index: records.length, count: records.length } });
        try {
            await initialize(target);
            await settle();
            assert.equal(target.data, "native-url");
            assert.deepEqual(target.awareness.response.object, []);
            records = [{ uuid: "first" }];
            await emit("awareness.empty-window", { success: true, execute: "db.object.create" });
            assert.equal(requests.at(-1).filter.limit, 3);
            assert.equal(target.awareness.response.object.length, 1);
            const count = requests.length;
            await target.setFilter({ index: 0, limit: 3, loadMore: true });
            assert.equal(requests.length, count, "end of collection must not re-read");
            await target.setFilter({ isFilter: false });
            assert.equal(target.awareness.response, undefined);
        } finally { remove(target); execute = previous; }
        assert.equal(target.data, "native-url");
    });

    await t.test("branch refresh waits for an in-flight append; failed refresh keeps the window", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter-limit": "2" });
        const previous = execute;
        let finishPage;
        let fail = false;
        execute = async payload => {
            const start = payload.filter.startingIndex ?? payload.filter.index ?? 0;
            if (start === 2) await new Promise(resolve => { finishPage = resolve; });
            const page = Array.from({ length: payload.filter.limit }, (_, i) => ({ uuid: "r" + (i + start) }));
            return { ...payload, success: !fail, object: page, awareness: ["pending-branch", ...page.map(record => record.uuid)],
                filter: { ...payload.filter, startingIndex: start, index: start + page.length, count: 9 } };
        };
        try {
            await initialize(target);
            await settle();
            const append = target.setFilter({ index: 2, limit: 2, loadMore: true });
            await settle();
            const refresh = emit("awareness.pending-branch", { success: true, execute: "db.object.update" });
            finishPage();
            await append;
            await refresh;
            assert.equal(target.data.object.length, 4);
            assert.equal(requests.at(-1).filter.limit, 4);
            const data = target.data;
            fail = true;
            await emit("awareness.pending-branch", { success: true, execute: "db.object.update" });
            assert.equal(target.data, data);
        } finally { remove(target); execute = previous; }
    });

    await t.test("shared getData builds nested creates and granular updates for the initialized resource", async () => {
        const fields = [
            new Element("input", { key: "address.country" }),
            new Element("input", { key: "roles[]" }),
            new Element("input", { key: "roles[]" }),
            new Element("input", { key: "secret", save: "false" }),
            new Element("input", { key: "hidden", "get-data": "false" }),
            new Element("input", { key: "uuid" }),
            new Element("input", { key: "$inc.balance" })
        ];
        const owner = new Element("form", { array: "contacts", object: "" }, fields);
        try {
            initialize(owner);
            for (const field of fields) initialize(field);
            await settle();
            [fields[0].value, fields[1].value, fields[2].value, fields[3].value,
                fields[4].value, fields[5].value, fields[6].value] =
                ["Costa Rica", "admin", "developer", "secret", "hidden", "untrusted", 3];
            const before = requests.length;
            await owner.save();
            const create = requests.slice(before).find(request => request.execute === "db.object.create");
            assert.deepEqual(create.object, [{ address: { country: "Costa Rica" },
                roles: ["admin", "developer"] }]);
            await settle();
            [fields[0].value, fields[1].value, fields[2].value, fields[3].value,
                fields[4].value, fields[5].value, fields[6].value] =
                ["Costa Rica", "admin", "developer", "secret", "hidden", "untrusted", 3];
            await owner.save();
            assert.equal(requests.at(-1).execute, "db.object.update");
            assert.deepEqual(requests.at(-1).object, [{
                uuid: owner.getAttribute("object"), "address.country": "Costa Rica",
                "$each.roles": ["admin", "developer"], "$inc.balance": 3
            }]);
        } finally { for (const field of fields) remove(field); remove(owner); }
    });

    await t.test("one generic save handles resource metadata and native rename without changing the cached payload", async () => {
        const target = new Element("input", { storage: "storage-id", key: "$rename.firstName" });
        try {
            initialize(target);
            await settle();
            target.value = "first.name";
            const cached = target.awareness.binding.data;
            await target.save();
            assert.deepEqual(requests.at(-1), {
                execute: "db.storage.update", storage: [{ uuid: "storage-id", "$rename.firstName": "first.name" }]
            });
            assert.deepEqual(cached.storage, [{ uuid: "storage-id" }]);
        } finally { remove(target); }
    });

    await t.test("unresolved operator bindings preserve their values; document and response bindings resolve from scope", async () => {
        const keys = ["$inc.balance", "balance", "roles[0]", "roles.length", "{}", "$object", "$object[0].balance",
            "$data", "$data.execute", "$length", "$record.balance"];
        const fields = keys.map(key => new Element("span", { key, save: "false" }));
        fields[0].attributes.save = "true";
        fields[0].value = 1;
        const owner = new Element("form", { array: "contacts", object: "resolution-id" }, fields);
        const previous = execute;
        const record = { uuid: "resolution-id", balance: 500, roles: ["admin", "developer"] };
        execute = async payload => ({ ...payload, success: true, object: [record] });
        globalThis.awarenessTest.evaluate = ({ executeAST, sandbox }) =>
            executeAST === "$record.balance" ? sandbox.record.balance : executeAST;
        try {
            initialize(owner);
            for (const field of fields) initialize(field);
            await settle();
            assert.equal(fields[0].value, 1);
            assert.equal(fields[1].value, 500);
            assert.equal(fields[2].value, "admin");
            assert.equal(fields[3].value, 2);
            assert.deepEqual(fields[4].value, record);
            assert.deepEqual(fields[5].value, [record]);
            assert.equal(fields[6].value, 500);
            assert.equal(fields[7].value.execute, "db.object.read");
            assert.equal(fields[8].value, "db.object.read");
            assert.equal(fields[9].value, undefined);
            assert.equal(fields[10].value, 500);
            await emit("awareness.resolution-id", { success: true, execute: "db.object.update", array: "contacts",
                object: [{ ...record, balance: 501 }, { uuid: "another", balance: 999 }] });
            assert.equal(fields[0].value, 1);
            assert.equal(fields[1].value, 501);
            assert.equal(fields[6].value, 501);
            assert.equal(fields[8].value, "db.object.update");
            assert.equal(fields[9].value, undefined);
            await fields[0].save();
            assert.deepEqual(requests.at(-1).object, [{ uuid: "resolution-id", "$inc.balance": 1 }]);
        } finally {
            delete globalThis.awarenessTest.evaluate;
            for (const field of fields) remove(field);
            remove(owner); execute = previous;
        }
    });

    await t.test("filtered reads preserve unresolved expressions, flatten arrays and resolve response metadata", async () => {
        const keys = ["$inc.balance", "$sum.balance", "$length", "roles", "$data.filter.count", "$object[1].balance"];
        const targets = keys.map(key => new Element("span", { array: "contacts", object: "", key, "filter-limit": "2" }));
        targets[0].value = 1;
        const previous = execute;
        const records = [{ uuid: "a", balance: 3, roles: ["admin"] }, { uuid: "b", balance: 4, roles: ["developer"] }];
        execute = async payload => ({ ...payload, success: true, object: records,
            filter: { ...payload.filter, startingIndex: 0, index: 2, count: 10 } });
        try {
            for (const target of targets) await initialize(target);
            await settle();
            assert.equal(targets[0].value, 1);
            assert.equal(targets[1].value, undefined);
            assert.equal(targets[2].value, undefined);
            assert.deepEqual(targets[3].value, ["admin", "developer"]);
            assert.equal(targets[4].value, 10);
            assert.equal(targets[5].value, 4);
        } finally { for (const target of targets) remove(target); execute = previous; }
    });

    await t.test("whole-document create uses an object array without legacy subscription metadata", async () => {
        const target = new Element("textarea", { array: "files", object: "", key: "{}" });
        try {
            initialize(target);
            target.value = { name: "image.svg", variants: [{ name: "a.svg" }, { name: "b.svg" }] };
            const before = requests.length;
            await target.save();
            const request = requests.slice(before).find(request => request.execute === "db.object.create");
            assert.ok(request);
            assert.deepEqual(request.object, [{ name: "image.svg", variants: [{ name: "a.svg" }, { name: "b.svg" }] }]);
            assert.equal(Object.hasOwn(request, "subscription"), false);
            assert.equal(Object.hasOwn(request, "subscriptionKeys"), false);
            await settle();
        } finally { remove(target); }
    });

    await t.test("whole-document writes merge fields without letting a value override the target UUID", async () => {
        const target = new Element("textarea", { array: "contacts", object: "", key: "{}" });
        try {
            initialize(target);
            target.value = { uuid: "untrusted", name: "Frankie", "address.country": "Costa Rica" };
            const before = requests.length;
            await target.save();
            const create = requests.slice(before).find(request => request.execute === "db.object.create");
            assert.deepEqual(create.object, [{ name: "Frankie", address: { country: "Costa Rica" } }]);
            await settle();
            const uuid = target.getAttribute("object");
            target.value = { uuid: "untrusted", "address.country": "Panama" };
            await target.save();
            assert.deepEqual(requests.at(-1).object, [{ uuid, "address.country": "Panama" }]);
        } finally { remove(target); }
    });

    await t.test("late read cannot overwrite a replacement resource binding", async () => {
        const target = new Element("input", { array: "contacts", object: "old-read", key: "name" });
        const previous = execute;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        execute = async payload => {
            if (payload.object?.[0]?.uuid === "old-read") await pending;
            return { ...payload, success: true, object: [{ uuid: payload.object[0].uuid,
                name: payload.object[0].uuid === "old-read" ? "Old" : "New" }] };
        };
        try {
            initialize(target);
            await settle();
            assert.ok(requests.some(request => request.object?.[0]?.uuid === "old-read"));
            target.attributes.object = "new-read";
            mutate("awarenessAttributes", target);
            await settle();
            assert.equal(target.value, "New");
            release();
            await settle();
            assert.equal(target.value, "New");
            assert.equal(listeners.has("awareness.old-read"), false);
        } finally { release(); remove(target); execute = previous; }
    });

    await t.test("late creation cannot adopt a UUID into a replacement binding", async () => {
        const target = new Element("input", { array: "contacts", object: "", key: "name" });
        const previous = execute;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        execute = async payload => {
            if (payload.execute === "db.object.create") {
                await pending;
                return { ...payload, success: true, object: [{ uuid: "late-created", name: "Old" }] };
            }
            return { ...payload, success: true, object: [{ uuid: "replacement", name: "New" }] };
        };
        try {
            initialize(target);
            target.value = "Old";
            const before = requests.length;
            const saving = target.save();
            await settle();
            assert.equal(requests.slice(before).filter(request => request.execute === "db.object.create").length, 1);
            target.setAttribute("object", "replacement");
            mutate("awarenessAttributes", target);
            await settle();
            assert.equal(target.value, "New");
            release();
            assert.equal((await saving).success, true);
            assert.equal(target.getAttribute("object"), "replacement");
            assert.equal(target.value, "New");
            assert.equal(listeners.has("awareness.late-created"), false);
        } finally { release(); remove(target); execute = previous; }
    });

    await t.test("overlapping filtered reads deliver only the latest response and subscriptions", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter-limit": "2" });
        const previous = execute;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        target.renderData = async response => { target.renderedResponse = response; };
        execute = async payload => {
            const limit = payload.filter.limit;
            if (limit === 3) await pending;
            const uuid = "filtered-" + limit;
            return { ...payload, success: true, object: [{ uuid }],
                awareness: ["branch-" + uuid, uuid], filter: { ...payload.filter, index: 1, count: 1 } };
        };
        try {
            await initialize(target);
            await settle();
            const before = requests.length;
            const older = target.setFilter({ limit: 3 });
            await settle();
            assert.ok(requests.slice(before).some(request => request.filter?.limit === 3));
            await target.setFilter({ limit: 4 });
            assert.equal(target.data.object[0].uuid, "filtered-4");
            release();
            await older;
            assert.equal(target.data.object[0].uuid, "filtered-4");
            assert.equal(target.renderedResponse, target.data);
            assert.equal(listeners.has("awareness.branch-filtered-3"), false);
            assert.equal(listeners.get("awareness.branch-filtered-4")?.size, 1);
        } finally { release(); remove(target); execute = previous; }
    });

    await t.test("disconnected filtered target ignores a pending read and releases subscriptions", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter-limit": "2" });
        const previous = execute;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        let deliveries = 0;
        target.renderData = async () => { deliveries++; };
        execute = async payload => {
            const late = payload.filter.limit === 3;
            if (late) await pending;
            const uuid = late ? "detached-late" : "detached-initial";
            return { ...payload, success: true, object: [{ uuid }],
                awareness: ["branch-" + uuid, uuid], filter: { ...payload.filter, index: 1, count: 1 } };
        };
        try {
            await initialize(target);
            await settle();
            assert.equal(deliveries, 1);
            assert.equal(listeners.get("awareness.branch-detached-initial")?.size, 1);
            const before = requests.length;
            const reading = target.setFilter({ limit: 3 });
            await settle();
            assert.ok(requests.slice(before).some(request => request.filter?.limit === 3));
            target.isConnected = false;
            mutate("awarenessRemovedNodes", target);
            assert.equal(listeners.has("awareness.branch-detached-initial"), false);
            release();
            await reading;
            assert.equal(deliveries, 1);
            assert.equal(listeners.has("awareness.branch-detached-late"), false);
            for (const key of ["awareness", "data", "read", "save", "setFilter"])
                assert.equal(target[key], undefined);
        } finally { release(); remove(target); execute = previous; }
    });

    await t.test("disconnected creation target does not adopt a late UUID", async () => {
        const target = new Element("input", { array: "contacts", object: "", key: "name" });
        const previous = execute;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        execute = async payload => {
            await pending;
            return { ...payload, success: true, object: [{ uuid: "detached-created", name: "Saved" }] };
        };
        try {
            initialize(target);
            target.value = "Saved";
            const before = requests.length;
            const saving = target.save();
            await settle();
            assert.equal(requests.slice(before).filter(request => request.execute === "db.object.create").length, 1);
            target.isConnected = false;
            mutate("awarenessRemovedNodes", target);
            release();
            assert.equal((await saving).success, true);
            assert.equal(target.getAttribute("object"), "");
            assert.equal(target.awareness, undefined);
            assert.equal(target.save, undefined);
            assert.equal(listeners.has("awareness.detached-created"), false);
        } finally { release(); remove(target); execute = previous; }
    });

    await t.test("concurrent saves of a new form share one creation", async () => {
        const field = new Element("input", { key: "name" });
        const owner = new Element("form", { array: "contacts", object: "" }, [field]);
        const previous = execute;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        execute = async payload => {
            if (payload.execute === "db.object.create") {
                await pending;
                return { ...payload, success: true, object: [{ ...payload.object[0], uuid: "concurrent-create" }] };
            }
            return previous(payload);
        };
        try {
            initialize(owner);
            initialize(field);
            field.value = "Concurrent";
            const before = requests.length;
            const first = owner.save();
            const second = field.save();
            await settle();
            assert.equal(requests.slice(before).filter(request => request.execute === "db.object.create").length, 1);
            release();
            const results = await Promise.all([first, second]);
            assert.ok(results.every(result => result?.success === true));
            assert.equal(owner.getAttribute("object"), "concurrent-create");
            await settle();
            assert.equal(requests.slice(before).filter(request => request.execute === "db.object.create").length, 1);
        } finally { release(); remove(field); remove(owner); execute = previous; }
    });

    await t.test("delete action validates all targets and groups unique UUIDs by scope", async () => {
        const callback = actions.find(action => action.name === "delete").callback;
        const button = new Element("button", { "delete-query": "targets" });
        const target = (object, array = "contacts", extra = {}) =>
            new Element("div", { array, object, ...extra });
        const first = target("delete-one");
        const second = target("delete-two");
        const other = target("delete-three", "files");
        let ended, aborted;
        const action = { element: button, end: value => { ended = value; },
            abort: value => { aborted = value; } };
        for (const invalid of [target(""), target("pending"), target("id", ""), target("id", "contacts", { db: "false" })]) {
            ended = aborted = undefined;
            button.filterTargets = [first, invalid];
            const before = requests.length;
            await callback(action);
            assert.equal(requests.length, before);
            assert.equal(ended, undefined);
            assert.equal(aborted.code, "delete-failed");
        }
        ended = aborted = undefined;
        button.filterTargets = [first, second, first, other];
        const before = requests.length;
        await callback(action);
        assert.equal(aborted, undefined);
        assert.equal(ended.result.length, 2);
        assert.deepEqual(requests.slice(before), [
            { array: "contacts", execute: "db.object.delete", object: [{ uuid: "delete-one" }, { uuid: "delete-two" }] },
            { array: "files", execute: "db.object.delete", object: [{ uuid: "delete-three" }] }
        ]);
    });

    await t.test("failed delete and save responses abort rather than complete the action", async () => {
        const previous = execute;
        const failure = { success: false, error: ["rejected"] };
        const button = new Element("button", { "delete-query": "targets", "save-query": "targets" });
        const first = new Element("div", { array: "contacts", object: "first" });
        const second = new Element("div", { array: "files", object: "second" });
        button.filterTargets = [first, second];
        let ended, aborted, saves = 0;
        const action = { element: button, end: value => { ended = value; },
            abort: value => { aborted = value; } };
        try {
            execute = async () => failure;
            const before = requests.length;
            await actions.find(action => action.name === "delete").callback(action);
            assert.equal(requests.length, before + 1);
            assert.equal(aborted, failure);
            assert.equal(ended, undefined);
            aborted = undefined;
            first.save = async () => { saves++; return failure; };
            second.save = async () => { saves++; return { success: true }; };
            await actions.find(action => action.name === "save").callback(action);
            assert.equal(saves, 1);
            assert.equal(aborted, failure);
            assert.equal(ended, undefined);
        } finally { execute = previous; }
    });

    await t.test("filtered branch subscriptions merge on append, replace on read and release on removal", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter-limit": "2" });
        const previous = execute;
        let ids = ["branch-initial", "branch-initial", "leaf"];
        let records = [{ uuid: "leaf" }];
        target.renderData = async response => { target.renderedResponse = response; };
        execute = async payload => ({ ...payload, success: true, object: records,
            awareness: ids, filter: { ...payload.filter, index: 1, count: 3 } });
        try {
            await initialize(target);
            await settle();
            assert.equal(listeners.get("awareness.branch-initial")?.size, 1);
            assert.equal(listeners.has("awareness.leaf"), false);
            ids = ["branch-append", "leaf"];
            await target.setFilter({ limit: 2, loadMore: true });
            assert.equal(listeners.get("awareness.branch-initial")?.size, 1);
            assert.equal(listeners.get("awareness.branch-append")?.size, 1);
            ids = ["branch-replacement", "leaf"];
            await target.setFilter({ limit: 2 });
            assert.equal(listeners.has("awareness.branch-initial"), false);
            assert.equal(listeners.has("awareness.branch-append"), false);
            assert.equal(listeners.get("awareness.branch-replacement")?.size, 1);
            ids = [];
            records = [];
            await target.setFilter({ limit: 2 });
            assert.equal(listeners.get("awareness.branch-replacement")?.size, 1);
            target.isConnected = false;
            mutate("awarenessRemovedNodes", target);
            assert.equal(listeners.has("awareness.branch-replacement"), false);
            assert.equal(target.awareness, undefined);
            assert.equal(target.data, undefined);
            assert.equal(target.read, undefined);
            assert.equal(target.setFilter, undefined);
        } finally { remove(target); execute = previous; }
    });

    await t.test("save and delete actions abort on missing responses and rejected promises", async () => {
        const previous = execute;
        const failure = new Error("transport rejected");
        try {
            for (const name of ["save", "delete"]) {
                const callback = actions.find(action => action.name === name).callback;
                const button = new Element("button", { [name + "-query"]: "targets" });
                const first = new Element("div", { array: "contacts", object: "failure-first" });
                const second = new Element("div", { array: "files", object: "failure-second" });
                button.filterTargets = [first, second];
                for (const reject of [false, true]) {
                    let calls = 0;
                    const fail = async () => {
                        calls++;
                        if (reject) throw failure;
                    };
                    execute = fail;
                    first.save = fail;
                    second.save = fail;
                    const aborted = [];
                    let completed = 0;
                    await callback({ element: button,
                        abort: response => aborted.push(response),
                        end: () => { completed++; } });
                    assert.equal(calls, 1);
                    assert.equal(completed, 0);
                    assert.equal(aborted.length, 1);
                    assert.equal(aborted[0].code, name + "-failed");
                    assert.equal(aborted[0].message, reject ? failure.message : "No database response.");
                    if (reject) assert.equal(aborted[0].cause, failure);
                }
            }
        } finally { execute = previous; }
    });

    await t.test("awareness deliveries stay ordered per binding and release after errors", async () => {
        const first = new Element("input", { key: "name" });
        const second = new Element("input", { key: "email" });
        const ordered = new Element("form", { array: "contacts", object: "sequence-form" }, [first, second]);
        const independent = new Element("input", { array: "contacts", object: "sequence-independent", key: "name" });
        initialize(ordered);
        initialize(first);
        initialize(second);
        initialize(independent);
        await settle();
        const originalSetValue = first.setValue.bind(first);
        let release;
        let started;
        const began = new Promise(resolve => { started = resolve; });
        const gate = new Promise(resolve => { release = resolve; });
        first.setValue = async (value, skip) => {
            if (value === "older") { started(); await gate; }
            return originalSetValue(value, skip);
        };
        const response = (uuid, name, email = undefined) => ({
            success: true, execute: "db.object.update", array: "contacts",
            object: [{ uuid, name, ...(email === undefined ? {} : { email }) }]
        });
        try {
            const older = emit("awareness.sequence-form", response("sequence-form", "older", "older@example.test"));
            await began;
            const newer = emit("awareness.sequence-form", response("sequence-form", "newer", "newer@example.test"));
            await settle();
            assert.equal(second.value, "frank@example.test", "second delivery waits behind the active form update");
            release();
            await Promise.all([older, newer]);
            assert.equal(first.value, "newer");
            assert.equal(second.value, "newer@example.test");
            await emit("awareness.sequence-form", { success: true, execute: "db.object.update", array: "contacts",
                object: [{ uuid: "sequence-form", name: "partial" }] });
            assert.equal(first.value, "partial");
            assert.equal(second.value, "newer@example.test", "partial responses preserve unrelated inherited fields");

            // A blocked binding must not hold up an unrelated UUID subscription.
            let releaseIndependent;
            const independentGate = new Promise(resolve => { releaseIndependent = resolve; });
            const previousIndependent = independent.setValue.bind(independent);
            independent.setValue = async (value, skip) => {
                if (value === "blocked") await independentGate;
                return previousIndependent(value, skip);
            };
            const blocked = emit("awareness.sequence-independent", response("sequence-independent", "blocked"));
            await settle();
            await emit("awareness.sequence-form", response("sequence-form", "unrelated-progress", "progress@example.test"));
            assert.equal(first.value, "unrelated-progress");
            releaseIndependent();
            await blocked;

            // Failed updates are reported and do not poison the next queued delivery.
            let rejectOnce = true;
            first.setValue = async (value, skip) => {
                if (value === "reject-me" && rejectOnce) { rejectOnce = false; throw new Error("setter rejected"); }
                return originalSetValue(value, skip);
            };
            const logged = [];
            const originalError = console.error;
            console.error = (...args) => logged.push(args);
            try {
                await assert.rejects(emit("awareness.sequence-form", response("sequence-form", "reject-me", "rejected@example.test")), /setter rejected/);
                await emit("awareness.sequence-form", response("sequence-form", "after-rejection", "after@example.test"));
            } finally { console.error = originalError; }
            assert.equal(first.value, "after-rejection");
            assert.equal(second.value, "after@example.test");
            assert.equal(logged.length, 1);
            assert.equal(ordered.awareness.pendingDelivery, undefined);
        } finally {
            release();
            first.setValue = originalSetValue;
            remove(first); remove(second); remove(ordered); remove(independent);
        }
    });

    await t.test("standalone deliveries serialize without blocking independent resources", async () => {
        const field = new Element("input", { array: "contacts", object: "sequence-standalone", key: "name" });
        const other = new Element("input", { array: "contacts", object: "sequence-other", key: "name" });
        initialize(field); initialize(other); await settle();
        const original = field.setValue.bind(field);
        const entered = [];
        let start, release, startSecond, releaseSecond;
        const started = new Promise(resolve => { start = resolve; });
        const gate = new Promise(resolve => { release = resolve; });
        const secondStarted = new Promise(resolve => { startSecond = resolve; });
        const secondGate = new Promise(resolve => { releaseSecond = resolve; });
        field.setValue = async (value, skip) => {
            if (value === "first") { entered.push(value); start(); await gate; }
            else if (value === "second") { entered.push(value); startSecond(); await secondGate; }
            else entered.push(value);
            return original(value, skip);
        };
        const response = (uuid, value) => ({ success: true, execute: "db.object.update", array: "contacts", object: [{ uuid, name: value }] });
        try {
            const first = emit("awareness.sequence-standalone", response("sequence-standalone", "first"));
            await started;
            const second = emit("awareness.sequence-standalone", response("sequence-standalone", "second"));
            await emit("awareness.sequence-other", response("sequence-other", "independent"));
            assert.equal(other.value, "independent");
            assert.deepEqual(entered, ["first"]);
            const latestPending = field.awareness.pendingDelivery;
            release();
            await secondStarted;
            assert.equal(field.awareness.pendingDelivery, latestPending, "the earlier completion must not clear the newer pending pointer");
            releaseSecond();
            await Promise.all([first, second]);
            assert.deepEqual(entered, ["first", "second"]);
            assert.equal(field.value, "second");
            assert.equal(field.awareness.pendingDelivery, undefined);
        } finally { release(); releaseSecond(); remove(field); remove(other); }
    });

    await t.test("rebinding and disconnection skip obsolete queued deliveries", async () => {
        const first = new Element("input", { key: "name" });
        const second = new Element("input", { key: "email" });
        const owner = new Element("form", { array: "contacts", object: "lifecycle-old" }, [first, second]);
        initialize(owner); initialize(first); initialize(second); await settle();
        const original = first.setValue.bind(first);
        let start, release;
        const started = new Promise(resolve => { start = resolve; });
        const gate = new Promise(resolve => { release = resolve; });
        first.setValue = async (value, skip) => {
            if (value === "active-old") { start(); await gate; }
            return original(value, skip);
        };
        const response = (uuid, name, email) => ({ success: true, execute: "db.object.update", array: "contacts", object: [{ uuid, name, email }] });
        try {
            const active = emit("awareness.lifecycle-old", response("lifecycle-old", "active-old", "obsolete-active@example.test"));
            await started;
            const obsolete = emit("awareness.lifecycle-old", response("lifecycle-old", "obsolete-queued", "obsolete-queued@example.test"));
            owner.attributes.object = "lifecycle-new";
            mutate("awarenessAttributes", owner);
            await settle();
            assert.equal(listeners.has("awareness.lifecycle-old"), false);
            assert.equal(listeners.get("awareness.lifecycle-new")?.size, 1);
            release();
            await Promise.all([active, obsolete]);
            assert.equal(first.value, "active-old", "an active setter may finish naturally");
            assert.equal(second.value, "frank@example.test", "the active old response stops before remaining fields");
            assert.equal(owner.awareness.pendingDelivery, undefined);
            await emit("awareness.lifecycle-new", response("lifecycle-new", "new-binding", "new-binding@example.test"));
            assert.equal(first.value, "new-binding");
            assert.equal(second.value, "new-binding@example.test");

            const disconnected = new Element("input", { array: "contacts", object: "lifecycle-disconnected", key: "name" });
            initialize(disconnected); await settle();
            let disconnectStart, disconnectRelease;
            const disconnectStarted = new Promise(resolve => { disconnectStart = resolve; });
            const disconnectGate = new Promise(resolve => { disconnectRelease = resolve; });
            let assignments = 0;
            const setValue = disconnected.setValue.bind(disconnected);
            disconnected.setValue = async (value, skip) => {
                assignments++;
                if (value === "hold") { disconnectStart(); await disconnectGate; }
                return setValue(value, skip);
            };
            const current = emit("awareness.lifecycle-disconnected", response("lifecycle-disconnected", "hold"));
            await disconnectStarted;
            const pending = emit("awareness.lifecycle-disconnected", response("lifecycle-disconnected", "must-not-run"));
            disconnected.isConnected = false;
            remove(disconnected);
            disconnectRelease();
            await Promise.all([current, pending]);
            assert.equal(assignments, 1);
            assert.equal(listeners.has("awareness.lifecycle-disconnected"), false);
            remove(disconnected);
        } finally { release(); remove(first); remove(second); remove(owner); }
    });

    await t.test("attribute removal and DB disable clean up", async () => {
        delete standalone.attributes.key;
        mutate("awarenessAttributes", standalone);
        assert.equal(standalone.read, undefined);
        assert.equal(listeners.has("awareness.two"), false);
        form.attributes.db = "false";
        mutate("awarenessAttributes", form);
        assert.equal(form.read, undefined);
        assert.equal(name.save, undefined);
        assert.equal(listeners.has("awareness.four"), false);
    });
});
