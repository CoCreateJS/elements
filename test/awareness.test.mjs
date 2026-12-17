import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Isolate the draft from the legacy runtime and exercise its Observer
// callbacks, CRUD payloads and listener lifecycle through dependency doubles.
const observers = [];
const listeners = new Map();
globalThis.awarenessTest = { observers, listeners, attributeReads: 0 };
const moduleSources = {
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
    "@cocreate/utils": `
        export const getValueFromObject = (value, key) => key.split('.').reduce((v, k) => v?.[k], value);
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
let execute = async payload => ({
    ...payload,
    success: true,
    object: payload.object.map(record => ({ name: "Frank", email: "frank@example.test", ...record }))
});
globalThis.window = { CoCreate: { db: { execute: payload => {
    requests.push(payload);
    return execute(payload);
} } } };

const name = new Element("h1", { key: "name" });
const email = new Element("input", { key: "email", realtime: "true" });
const form = new Element("form", { array: "contacts", object: "one", database: "app" }, [name, email]);
const standalone = new Element("div", { array: "contacts", object: "two", key: "name", contenteditable: "true" });
const elements = [form, name, email, standalone];
globalThis.document = { querySelectorAll: () => elements };
const { initialize, remove } = await import("../src/awareness.js");
hooks.deregister();

const settle = () => new Promise(resolve => setImmediate(resolve));
const mutate = (name, element) => observers.find(observer => observer.name === name).callback({ target: element });
const emit = async (event, response) => Promise.all([...listeners.get(event) ?? []].map(listener => listener(response)));
const readCount = () => requests.filter(request => request.execute.endsWith(".read")).length;
const updateCount = () => requests.filter(request => request.execute.endsWith(".update")).length;

test("isolated leaf awareness contract", async t => {
    await t.test("initial form read is shared; arbitrary standalone tags initialize", async () => {
        await settle();
        assert.equal(readCount(), 2);
        assert.equal(name.value, "Frank");
        assert.equal(email.value, "frank@example.test");
        assert.equal(standalone.value, "Frank");
        assert.equal(form.awareness, undefined);
        assert.equal(listeners.get("awareness.one").size, 2);
        assert.equal(updateCount(), 0, "programmatic value changes must not save");
        for (const element of elements) {
            assert.equal(typeof element.read, "function");
            assert.equal(typeof element.save, "function");
        }
    });

    await t.test("inherited fields support explicit independent read and save", async () => {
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
        mutate("awarenessRealtime", email);
        await email.input();
        assert.equal(updateCount(), count + 1);
        email.attributes.realtime = "true";
        mutate("awarenessRealtime", email);
    });

    await t.test("resource events update leaves, not forms or unrelated bindings", async () => {
        const count = updateCount();
        await emit("awareness.one", { success: true, execute: "db.object.update", array: "contacts",
            object: [{ uuid: "one", name: "Updated", email: "updated@example.test" }] });
        assert.equal(name.value, "Updated");
        assert.equal(email.value, "updated@example.test");
        assert.equal(standalone.value, "Frank");
        assert.equal(updateCount(), count);
    });

    await t.test("form resource mutation rebinds children and coalesces reads", async () => {
        const count = readCount();
        form.attributes.object = "four";
        mutate("awarenessAttributes", form);
        mutate("awarenessAttributes", form);
        await settle();
        assert.equal(readCount(), count + 1);
        assert.equal(listeners.has("awareness.one"), false);
        assert.equal(listeners.get("awareness.four").size, 2);
        name.value = "New binding";
        await name.save();
        assert.equal(requests.at(-1).object[0].uuid, "four");
    });

    await t.test("late child uses a shared form read and can be removed", async () => {
        const late = new Element("span", { key: "name" });
        late.parent = form;
        form.children.push(late);
        const count = readCount();
        mutate("awarenessAddedNodes", late);
        await settle();
        assert.equal(readCount(), count + 1);
        assert.equal(late.value, "Frank");
        late.isConnected = false;
        form.children = form.children.filter(child => child !== late);
        mutate("awarenessRemovedNodes", late);
        assert.equal(late.read, undefined);
        assert.equal(listeners.get("awareness.four").size, 2);
    });

    await t.test("attribute removal and CRUD disable clean up", async () => {
        delete standalone.attributes.key;
        mutate("awarenessAttributes", standalone);
        assert.equal(standalone.read, undefined);
        assert.equal(listeners.has("awareness.two"), false);
        form.attributes.crud = "false";
        mutate("awarenessAttributes", form);
        assert.equal(form.read, undefined);
        assert.equal(name.save, undefined);
        assert.equal(listeners.has("awareness.four"), false);
    });
});
