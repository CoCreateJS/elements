import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Isolate the draft from the legacy runtime and exercise its Observer
// callbacks, CRUD payloads and listener lifecycle through dependency doubles.
const observers = [];
const actions = [];
const listeners = new Map();
globalThis.awarenessTest = { observers, listeners, actions, attributeReads: 0 };
// Exercise the real Utils getData implementation while isolating the other
// browser dependencies.
const getDataUrl = new URL("./modules/dom/getData.js", import.meta.resolve("@cocreate/utils/browser")).href;
const utilsRoot = import.meta.resolve("@cocreate/utils/browser").replace(/browser\.js$/, "");
const queryElementsUrl = new URL("./modules/dom/queryElements.js", utilsRoot).href;
const dotNotationUrl = new URL("./modules/object/dotNotationToObject.js", utilsRoot).href;
const moduleSources = {
    "./actions.js": "export default { init: configs => globalThis.awarenessTest.actions.push(...configs) };",
    "@cocreate/observer": "export default { init: configs => globalThis.awarenessTest.observers.push(...configs) }",
    "@cocreate/utils": `
        const listeners = globalThis.awarenessTest.listeners;
        export function on(event, callback) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event).add(callback);
        }
        export function off(event, callback) {
            listeners.get(event)?.delete(callback);
            if (!listeners.get(event)?.size) listeners.delete(event);
        }
        export const emit = async () => {};
        export { getData } from ${JSON.stringify(getDataUrl)};
        export { getValueFromObject } from ${JSON.stringify(new URL("../object/getValueFromObject.js", getDataUrl).href)};
        export { dotNotationToObject } from ${JSON.stringify(dotNotationUrl)};
        export { queryElements as queryElementsFromUtils } from ${JSON.stringify(queryElementsUrl)};
        import { queryElements as queryElementsFromUtils } from ${JSON.stringify(queryElementsUrl)};
        export const queryElements = options => options.element.filterTargets ?? queryElementsFromUtils(options);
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
    "@cocreate/evaluate": "export const evaluate = async options => globalThis.awarenessTest.evaluate?.(options) ?? options.executeAST;",
};
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === "./prototype/index.js")
            return { url: "data:text/javascript,export default {}", shortCircuit: true };
        if (Object.hasOwn(moduleSources, specifier))
            return { url: "data:text/javascript," + encodeURIComponent(moduleSources[specifier]), shortCircuit: true };
        return nextResolve(specifier, context);
    }
});

class Element {
    constructor(tag, attributes = {}, children = []) {
        this.tag = tag;
        this.tagName = tag.toUpperCase();
        this.nodeType = 1;
        this.attributes = { ...attributes };
        Object.defineProperty(this.attributes, Symbol.iterator, { enumerable: false, value: function* () { for (const [name, value] of Object.entries(this)) yield { name, value: String(value) }; } });
        Object.defineProperty(this.attributes, "getNamedItem", {
            enumerable: false,
            value: name => Object.hasOwn(this.attributes, name) ? { name, value: this.attributes[name] } : null
        });
        this.children = children;
        this.isConnected = true;
        globalThis.document?.elements.push(this);
        this.ownerDocument = globalThis.document;
        this.events = new Map();
        for (const child of children) child.parent = this;
    }
    hasAttribute(key) { return key !== "getNamedItem" && Object.hasOwn(this.attributes, key); }
    getAttribute(key) { return this.hasAttribute(key) ? String(this.attributes[key]) : null; }
    async getAttributeAsync(key) { return this.getAttribute(key); }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    removeAttribute(key) { delete this.attributes[key]; }
    matches(selector) {
        return selector.split(",").some(part => {
            const tag = part.trim().match(/^[a-z]+/i)?.[0];
            const id = part.trim().match(/#([\w-]+)/)?.[1];
            return (!tag || tag.toLowerCase() === this.tag.toLowerCase()) && (!id || this.getAttribute("id") === id) &&
                [...part.matchAll(/\[([^\]]+)\]/g)].every(match => this.hasAttribute(match[1]));
        });
    }
    closest(selector) {
        for (let element = this; element; element = element.parent)
            if (element.matches(selector)) return element;
        return null;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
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
    async setValue(value, options) {
        this.value = value;
        await this.input({ skip: options?.dispatch ?? true });
    }
    async getValue() { return this.getAttribute("filter-value") ?? this.value; }
}

const pageMetadata = (payload, object, count = object.length) => {
    const start = payload.filter?.index ?? 0;
    return { ...payload.filter, startingIndex: start, index: start + object.length,
        limit: payload.filter?.limit ?? 0, count };
};
const requests = [];
const requestOptions = [];
let createdCount = 0;
let execute = async payload => {
    const [, type, operation] = payload.execute.split(".");
    const object = payload[type].map(record => ({
        name: "Frank", email: "frank@example.test", ...record,
        ...(operation === "create" ? { uuid: "created-" + ++createdCount } : {})
    }));
    return {
        ...payload,
        success: true,
        [type]: object,
        ...(payload.filter ? { filter: pageMetadata(payload, object) } : {})
    };
};
globalThis.window = { CoCreateConfig: { attributes: { index: "index", updateName: "updateName", updatename: "updateName" } }, CoCreate: { db: { execute: (payload, options) => {
    requests.push(payload);
    requestOptions.push(options);
    return execute(payload);
} } } };

globalThis.document = {
    nodeType: 9,
    elements: [],
    defaultView: globalThis.window,
    querySelectorAll(selector) { return this.elements.filter(element => element.isConnected && element.matches(selector)); },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
};
const name = new Element("h1", { key: "name" });
const email = new Element("input", { key: "email", realtime: "true" });
const form = new Element("form", { array: "contacts", object: "one", database: "app" }, [name, email]);
const standalone = new Element("div", { array: "contacts", object: "two", key: "name", contenteditable: "true" });
const elements = document.elements;
for (const element of document.elements) element.ownerDocument = globalThis.document;
const awareness = await import("../src/awareness.js");
const filterModule = await import("../src/filter.js");
hooks.deregister();

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const settleRead = async () => { for (let i = 0; i < 12; i++) await settle(); };
const addRenderTemplate = (target, id, render) => {
    target.setAttribute("render-query", "#" + id);
    const template = new Element("template", { id });
    template.render = render;
    target.children.push(template);
    template.parent = target;
    return template;
};
const initialize = async element => {
    if (filterModule.hasFilter(element))
        await observers.find(observer => observer.name === "filterAddedNodes").callback({ target: element });
    return awareness.initialize(element);
};
const remove = element => { filterModule.remove(element); awareness.remove(element); };
const mutate = (name, element, attributeName) => observers.find(observer => observer.name === name).callback({ target: element, attributeName });
const mutateFilter = (element, attributeName) => mutate("filterAttributes", element, attributeName);
const declareFilter = async (element, filter) => {
    if (filter.isFilter === false) {
        element.removeAttribute("filter");
        element.removeAttribute("filter.limit");
        mutateFilter(element, "filter");
        await settleRead();
        return element.filter?.get();
    }
    if (Object.hasOwn(filter, "limit")) element.setAttribute("filter.limit", filter.limit);
    const declaration = Object.fromEntries(Object.entries(filter).filter(([key]) => !["index", "isFilter", "limit"].includes(key)));
    element.setAttribute("filter", JSON.stringify(declaration));
    await mutateFilter(element, "filter");
    await settleRead();
    return element.filter.get();
};
const emit = async (event, response) => Promise.all([...listeners.get(event) ?? []].map(listener => listener(response)));
const updateCount = () => requests.filter(request => request.execute.endsWith(".update")).length;

test("isolated leaf awareness contract", async t => {
    await t.test("form owns inherited reads while standalone tags initialize independently", async () => {
    await settleRead();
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
        const independent = new Element("input", { array: "other", object: "three", key: "name" });
        independent.parent = form;
        form.children.push(independent);
        initialize(independent);
        await settle();
        assert.ok(requests.some(request => request.execute === "db.object.read" && request.array === "other" && request.object[0].uuid === "three"));
        independent.value = "Independent edit";
        await independent.save();
        assert.deepEqual(requests.at(-1).object, [{ uuid: "three", name: "Independent edit" }]);
        await emit("awareness.three", { success: true, execute: "db.object.update", array: "other",
            object: [{ uuid: "three", name: "Independent awareness" }] });
        assert.equal(independent.value, "Independent awareness");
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
        assert.equal(name.getAttribute("object"), null);
        assert.equal(email.getAttribute("object"), null);
        name.value = "old name";
        email.value = "old email";
        form.attributes.object = "four";
        mutate("awarenessAttributes", form);
        mutate("awarenessAttributes", form);
        await settle();
        assert.ok(requests.slice(before).some(request => request.execute === "db.object.read" && request.object[0].uuid === "four"));
        assert.equal(name.value, "Frank");
        assert.equal(email.value, "frank@example.test");
        assert.equal(name.getAttribute("object"), null, "inherited bindings must not mutate descendant attributes");
        assert.equal(email.getAttribute("object"), null, "inherited bindings must not mutate descendant attributes");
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

    await t.test("integrated Filter targets paginate and reconcile metadata-only Awareness notifications", async () => {
        const target = new Element("div", { id: "position-target", array: "contacts", object: "", "filter.limit": "3" });
        let records = [
            { uuid: "a", name: "A", rank: 1 },
            { uuid: "b", name: "B", rank: 2 },
            { uuid: "c", name: "C", rank: 3 }
        ];
        const previous = execute;
        execute = async payload => {
            if (payload.filter?.position) {
                const start = payload.filter.index ?? 0;
                const limit = payload.filter.limit ?? 0;
                const position = Object.fromEntries(Object.keys(payload.filter.position).map(uuid => {
                    const index = records.findIndex(record => record.uuid === uuid);
                    return [uuid, index >= start && (!limit || index < start + limit) ? index : null];
                }));
                return { success: true, execute: payload.execute, array: payload.array,
                    filter: { index: start, limit, position } };
            }
            if (payload.object?.[0]?.uuid) {
                return { success: true, execute: payload.execute, array: payload.array,
                    object: payload.object.map(({ uuid }) => records.find(record => record.uuid === uuid)).filter(Boolean) };
            }
            const start = payload.filter?.index ?? 0;
            const limit = payload.filter?.limit ?? 0;
            const object = records.slice(start, limit ? start + limit : undefined);
            return { success: true, execute: payload.execute, array: payload.array, object,
                awareness: ["contacts-branch", ...object.map(record => record.uuid)],
                filter: { ...pageMetadata(payload, object, records.length), startingIndex: start } };
        };
        try {
            await initialize(target);
            await settle();
            assert.deepEqual(target.filter.get(), { limit: 3, index: 3 });
            assert.deepEqual(requests.at(-1).filter, { limit: 3, index: 0 });
            assert.equal(target.data.object.length, 3);
            assert.equal(target.data.filter.count, 3);

            const inserted = { uuid: "new", name: "New", rank: 1.5 };
            records.splice(1, 0, inserted);
            const beforeInsert = requests.length;
            await emit("awareness.contacts-branch", { success: true, execute: "db.object.create", object: [inserted] });
            assert.equal(requests.length, beforeInsert + 2, "position metadata and required object data use separate reads");
            const positionRequest = requests.at(-2);
            assert.deepEqual(positionRequest.object, []);
            assert.deepEqual(positionRequest.filter.position, { new: null });
            assert.deepEqual(requests.at(-1).object, [{ uuid: "new" }]);
            assert.equal(target.data.object.length, 4);
            assert.deepEqual(target.data.object.map(record => record.uuid), ["a", "new", "b", "c"]);
            assert.equal(target.filter.index, 4);
            assert.equal(target.data.filter.count, 3, "Awareness must not fabricate count metadata");

            const stationary = target.data.object[2];
            const splice = target.data.object.splice.bind(target.data.object);
            let splices = 0;
            target.data.object.splice = (...args) => { splices++; return splice(...args); };
            records[2] = { ...records[2], name: "B updated" };
            await emit("awareness.contacts-branch", {
                success: true, execute: "db.object.update", object: [{ uuid: "b", name: "B updated" }]
            });
            assert.equal(target.data.object[2], stationary, "stationary updates retain reactive object identity");
            assert.equal(target.data.object[2].name, "B updated");
            assert.equal(splices, 0, "stationary updates must not remove or insert array entries");
            assert.deepEqual(requests.at(-1).object, [], "existing records use only the metadata position query");
            assert.equal(requests.length, beforeInsert + 3, "an existing-record update performs no targeted object read");

            records = [records[2], records[0], records[1], records[3]];
            await emit("awareness.contacts-branch", {
                success: true, execute: "db.object.update", object: [{ uuid: "b" }, { uuid: "a" }]
            });
            assert.deepEqual(target.data.object.map(record => record.uuid), ["b", "a", "new", "c"],
                "batched reconciliation follows DB positions");
            assert.equal(target.filter.index, 4, "repositioning does not change the loaded cursor");
        } finally { remove(target); execute = previous; }
    });

    await t.test("dynamic external filters activate initialized keyless targets without duplicate reads", async () => {
        const target = new Element("div", { id: "external-target", array: "contacts", object: "" });
        const previous = execute;
        let control;
        execute = async payload => {
            const object = [{ uuid: "ada", name: "Ada" }];
            return { success: true, execute: payload.execute, array: payload.array, object,
                awareness: ["external-branch", "ada"], filter: pageMetadata(payload, object, 1) };
        };
        try {
            await initialize(target);
            assert.equal(typeof target.read, "function", "the CRUD target is initialized before its control is added");
            const beforeControl = requests.length;
            control = new Element("input", {
                "filter-query": "$document #external-target",
                "filter-key": "query.name",
                "filter-value": "Ada"
            });
            await mutate("filterAddedNodes", control);
            await settleRead();
            assert.ok(requests.length > beforeControl, "adding a control triggers the target's first filtered read");
            assert.deepEqual(target.filter.get().query, { name: "Ada" });
            const afterAssociation = requests.length;
            await mutate("filterAddedNodes", control);
            await settleRead();
            assert.equal(requests.length, afterAssociation, "repeated associations do not trigger redundant reads");
        } finally { remove(control); remove(target); execute = previous; }
    });

    await t.test("updated external filter contributions notify an already associated target", async () => {
        const target = new Element("div", { id: "updated-filter-target", array: "contacts", object: "" });
        const control = new Element("input", {
            "filter-query": "$document #updated-filter-target",
            "filter-key": "query.name",
            "filter-value": "Ada"
        });
        const previous = execute;
        execute = async payload => {
            const object = [{ uuid: "ada", name: "Ada" }];
            return { success: true, execute: payload.execute, array: payload.array, object,
                awareness: ["updated-filter-branch", "ada"], filter: pageMetadata(payload, object, 1) };
        };
        try {
            await initialize(target);
            await mutate("filterAddedNodes", control);
            await settleRead();
            const beforeUpdate = requests.length;
            control.setAttribute("filter-value", "Grace");
            await mutateFilter(control, "filter-value");
            await settleRead();
            assert.deepEqual(target.filter.get().query, { name: "Grace" });
            assert.ok(requests.length > beforeUpdate, "a changed contribution must trigger a fresh target read");
        } finally { remove(control); remove(target); execute = previous; }
    });

    await t.test("filtered field and Render consumers share the current response path", async () => {
        const field = new Element("span", { array: "contacts", object: "", key: "name", "filter.limit": "2" });
        const source = new Element("div", { array: "contacts", object: "", "filter.limit": "2", "render-query": "#rows" });
        const template = new Element("template", { id: "rows" });
        template.render = async response => { template.renderedResponse = response; };
        source.renderData = async () => {};
        source.children.push(template);
        template.parent = source;
        const previous = execute;
        execute = async payload => {
            const object = [{ uuid: "a", name: "Frank" }, { uuid: "b", name: "Ana" }];
            return { success: true, execute: payload.execute, object, awareness: ["filter-branch", "a", "b"],
                filter: pageMetadata(payload, object, 2) };
        };
        try {
            await initialize(field);
            await initialize(source);
            await settleRead();
            assert.deepEqual(field.value, ["Frank", "Ana"]);
            assert.equal(template.renderedResponse.object.length, 2);
            assert.equal(listeners.get("awareness.filter-branch").size, 2);
        } finally { remove(field); remove(source); execute = previous; }
        assert.equal(listeners.has("awareness.filter-branch"), false);
    });

    await t.test("ordinary reads append realistic pages and deduplicate UUIDs", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter.limit": "3" });
        const previous = execute;
        const pages = [["a"], ["a", "b", "b"], ["b"]];
        let response;
        let original;
        target.renderData = async data => { target.renderedResponse = data; };
        const template = new Element("template", { id: "dedup-rows" });
        template.render = async data => { target.renderedResponse = data; };
        target.setAttribute("render-query", "#dedup-rows");
        target.children.push(template);
        template.parent = target;
        execute = async payload => {
            const start = payload.filter.index ?? 0;
            const object = (pages[start === 0 ? 0 : start === 1 ? 1 : 2] ?? []).map(uuid => ({ uuid }));
            response = { ...payload, success: true, object, awareness: ["dedup-branch", ...object.map(record => record.uuid)],
                filter: { ...pageMetadata(payload, object, 5), index: start + object.length } };
            original = JSON.stringify(response);
            return response;
        };
        try {
            await initialize(target);
            await settleRead();
            await target.read();
            assert.deepEqual(target.data.object.map(record => record.uuid), ["a", "b"]);
            assert.equal(target.filter.index, 4);
            assert.equal(JSON.stringify(response), original);
            await target.read();
            assert.deepEqual(target.data.object.map(record => record.uuid), ["a", "b"]);
            assert.equal(target.filter.index, 5);
            assert.deepEqual(target.renderedResponse.object, target.data.object);
        } finally { remove(target); execute = previous; }
    });

    await t.test("empty filtered windows do not make unrestricted position searches", async () => {
        const target = new Element("object", { array: "contacts", object: "", "filter.limit": "3" });
        target.data = "native-url";
        const previous = execute;
        execute = async payload => ({ success: true, execute: payload.execute, object: [], awareness: ["empty-window"],
            filter: pageMetadata(payload, [], 0) });
        try {
            await initialize(target);
            await settle();
            assert.equal(target.data, "native-url");
            const before = requests.filter(request => request.filter?.position).length;
            await emit("awareness.empty-window", { success: true, execute: "db.object.create", object: [{ uuid: "first" }] });
            assert.equal(requests.filter(request => request.filter?.position).length, before);
        } finally { remove(target); execute = previous; }
        assert.equal(target.data, "native-url");
    });

    await t.test("Filter attribute removal releases its association and subscription", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter.limit": "2" });
        const previous = execute;
        execute = async payload => {
            const object = [{ uuid: "branch-leaf", name: "A" }];
            return { success: true, execute: payload.execute, object, awareness: ["branch-name", "branch-leaf"],
                filter: pageMetadata(payload, object, 1) };
        };
        try {
            await initialize(target);
            await settle();
            assert.equal(listeners.get("awareness.branch-name")?.size, 1);
            target.removeAttribute("filter.limit");
            target.removeAttribute("filter");
            await mutateFilter(target, "filter.limit");
            mutate("awarenessAttributes", target, "filter.limit");
            assert.equal(target.filter.elements.size, 0);
            assert.equal(listeners.has("awareness.branch-name"), false);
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
        const targets = keys.map(key => new Element("span", { array: "contacts", object: "", key, "filter.limit": "2" }));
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

    await t.test("overlapping declarative filter reads deliver only the latest response and subscriptions", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter.limit": "2" });
        const previous = execute;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        addRenderTemplate(target, "overlap-template", async response => { target.renderedResponse = response; });
        target.renderData = async () => {};
        execute = async payload => {
            const limit = payload.filter.limit;
            if (limit === 3) await pending;
            const uuid = "filtered-" + limit;
            return { ...payload, success: true, object: [{ uuid }],
                awareness: ["branch-" + uuid, uuid], filter: pageMetadata(payload, [{ uuid }], 1) };
        };
        try {
            await initialize(target);
            await settle();
            const before = requests.length;
            await declareFilter(target, { limit: 3 });
            const older = target.read();
            await settle();
            assert.ok(requests.slice(before).some(request => request.filter?.limit === 3));
            await declareFilter(target, { limit: 4 });
            const newer = target.read();
            release();
            await newer;
            assert.equal(target.data.object[0].uuid, "filtered-4");
            await older;
            assert.equal(target.data.object[0].uuid, "filtered-4");
            assert.deepEqual(target.renderedResponse.object, target.data.object);
            assert.equal(listeners.has("awareness.branch-filtered-3"), false);
            assert.equal(listeners.get("awareness.branch-filtered-4")?.size, 1);
        } finally { release(); remove(target); execute = previous; }
    });

    await t.test("disconnected filtered target ignores a pending read and releases subscriptions", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter.limit": "2" });
        const previous = execute;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        let deliveries = 0;
        addRenderTemplate(target, "disconnect-template", async () => { deliveries++; });
        target.renderData = async () => {};
        execute = async payload => {
            const late = payload.filter.limit === 3;
            if (late) await pending;
            const uuid = late ? "detached-late" : "detached-initial";
            return { ...payload, success: true, object: [{ uuid }],
                awareness: ["branch-" + uuid, uuid], filter: { ...payload.filter, index: 1, count: 1 } };
        };
        try {
            await initialize(target);
            await settleRead();
            assert.equal(deliveries, 1);
            assert.equal(listeners.get("awareness.branch-detached-initial")?.size, 1);
            const before = requests.length;
            await declareFilter(target, { limit: 3 });
            const reading = target.read();
            await settleRead();
            assert.ok(requests.slice(before).some(request => request.filter?.limit === 3));
            target.isConnected = false;
            mutate("awarenessRemovedNodes", target);
            mutate("filterRemovedNodes", target);
            assert.equal(listeners.has("awareness.branch-detached-initial"), false);
            release();
            await reading;
            assert.equal(deliveries, 1);
            assert.equal(listeners.has("awareness.branch-detached-late"), false);
            for (const key of ["awareness", "data", "read", "save", "filter"])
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

    await t.test("filtered branch subscriptions merge on page reads and release on removal", async () => {
        const target = new Element("div", { array: "contacts", object: "", "filter.limit": "2" });
        const previous = execute;
        let ids = ["branch-initial", "branch-initial", "leaf"];
        let records = [{ uuid: "leaf" }];
        target.renderData = async response => { target.renderedResponse = response; };
        execute = async payload => ({ ...payload, success: true, object: records,
            awareness: ids, filter: pageMetadata(payload, records, 3) });
        try {
            await initialize(target);
            await settle();
            assert.equal(listeners.get("awareness.branch-initial")?.size, 1);
            assert.equal(listeners.has("awareness.leaf"), false);
            ids = ["branch-append", "leaf"];
            await target.read();
            assert.equal(listeners.get("awareness.branch-initial")?.size, 1);
            assert.equal(listeners.get("awareness.branch-append")?.size, 1);
            ids = ["branch-replacement", "leaf"];
            await declareFilter(target, { limit: 2, query: { phase: "replacement" } });
            target.filter.index = 0;
            await target.read();
            assert.equal(listeners.has("awareness.branch-initial"), false);
            assert.equal(listeners.has("awareness.branch-append"), false);
            assert.equal(listeners.get("awareness.branch-replacement")?.size, 1);
            ids = [];
            records = [];
            await target.read();
            assert.equal(listeners.get("awareness.branch-replacement")?.size, 1);
            target.isConnected = false;
            mutate("awarenessRemovedNodes", target);
            mutate("filterRemovedNodes", target);
            assert.equal(listeners.has("awareness.branch-replacement"), false);
            assert.equal(target.awareness, undefined);
            assert.equal(target.data, undefined);
            assert.equal(target.read, undefined);
            assert.equal(target.filter, undefined);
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
        first.setValue = async (value, options) => {
            if (value === "older") { started(); await gate; }
            return originalSetValue(value, options);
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
            independent.setValue = async (value, options) => {
                if (value === "blocked") await independentGate;
                return previousIndependent(value, options);
            };
            const blocked = emit("awareness.sequence-independent", response("sequence-independent", "blocked"));
            await settle();
            await emit("awareness.sequence-form", response("sequence-form", "unrelated-progress", "progress@example.test"));
            assert.equal(first.value, "unrelated-progress");
            releaseIndependent();
            await blocked;

            // Failed updates are reported and do not poison the next queued delivery.
            let rejectOnce = true;
            first.setValue = async (value, options) => {
                if (value === "reject-me" && rejectOnce) { rejectOnce = false; throw new Error("setter rejected"); }
                return originalSetValue(value, options);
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
        field.setValue = async (value, options) => {
            if (value === "first") { entered.push(value); start(); await gate; }
            else if (value === "second") { entered.push(value); startSecond(); await secondGate; }
            else entered.push(value);
            return original(value, options);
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
        first.setValue = async (value, options) => {
            if (value === "active-old") { start(); await gate; }
            return original(value, options);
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
            disconnected.setValue = async (value, options) => {
                assignments++;
                if (value === "hold") { disconnectStart(); await disconnectGate; }
                return setValue(value, options);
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
        delete standalone.attributes.object;
        mutate("awarenessAttributes", standalone);
        assert.equal(typeof standalone.read, "function", "an unbound UUID becomes a new CRUD resource");
        assert.equal(listeners.has("awareness.two"), false);
        form.attributes.db = "false";
        mutate("awarenessAttributes", form);
        assert.equal(form.read, undefined);
        assert.equal(name.save, undefined);
        assert.equal(listeners.has("awareness.four"), false);
    });
});
