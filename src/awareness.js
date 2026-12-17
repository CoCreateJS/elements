// Experimental leaf CRUD runtime. Import instead of the legacy data handler.
import Observer from "@cocreate/observer";
import { on, off } from "@cocreate/events/core";
import { getValueFromObject } from "@cocreate/utils";
import "@cocreate/element-prototype";

const formSelector = "form[array][object]";
const selector = "[key], " + formSelector;
const stateKey = Symbol("awarenessBinding");
const resourceAttributes = ["organizationId", "storage", "database", "array", "object"];

function getData(element) {
    const isForm = element.matches("form");
    const form = element.closest("form");
    const standalone = !isForm && element.matches("[array][object][key]");
    const owner = isForm || standalone ? element : form;

    if (!owner?.matches("[array][object]") ||
        element.getAttribute("crud") === "false" ||
        owner.getAttribute("crud") === "false") return;

    const data = {};
    for (const attribute of resourceAttributes) {
        const source = owner.hasAttribute(attribute) ? owner :
            standalone && form?.hasAttribute(attribute) &&
            !["array", "object"].includes(attribute) ? form : undefined;
        if (source) data[attribute] = source.getAttribute(attribute);
    }

    if (!data.array || !data.object || data.object === "pending") return;
    if (!isForm) {
        data.key = element.getAttribute("key");
        if (!data.key) return;
    }
    return { data, owner, isForm };
}

function sameBinding(a, b) {
    return a && b && a.owner === b.owner &&
        JSON.stringify(a.data) === JSON.stringify(b.data);
}

function fields(form) {
    return [...form.querySelectorAll("[key]")].filter(element =>
        getData(element)?.owner === form);
}

function payload(binding, operation, object) {
    const { key, object: uuid, ...scope } = binding.data;
    return { execute: "db.object." + operation, ...scope, object: [object] };
}

async function setValue(element, response, binding = getData(element)) {
    if (!binding || !element.isConnected || !sameBinding(binding, getData(element)) ||
        response?.success !== true || response.execute === "db.object.delete") return;
    for (const attribute of ["organizationId", "storage", "database", "array"]) {
        if (binding.data[attribute] != null && response[attribute] != null &&
            binding.data[attribute] !== response[attribute]) return;
    }
    const object = response.object?.find(object => object.uuid === binding.data.object);
    if (!object || !binding.data.key) return;
    // Element Prototype marks these input/change events with detail.skip.
    await element.setValue(getValueFromObject(object, binding.data.key) ?? "", true);
}

export async function read(element) {
    const binding = getData(element);
    if (!binding || !element.isConnected) return;

    const targets = binding.isForm ? fields(element) : [element];
    const snapshots = targets.map(target => ({
        target, binding: getData(target), state: target[stateKey],
        revision: target[stateKey]?.revision
    }));

    const response = await window.CoCreate.db.execute(
        payload(binding, "read", { uuid: binding.data.object })
    );

    for (const snapshot of snapshots) {
        const { target, state, revision } = snapshot;
        if (target[stateKey] !== state || state?.revision !== revision) continue;
        await setValue(target, response, snapshot.binding);
    }
    return response;
}

export async function save(element) {
    const binding = getData(element);
    if (!binding || !element.isConnected || element.getAttribute("save") === "false") return;

    const object = { uuid: binding.data.object };
    const targets = binding.isForm ? fields(element) : [element];
    for (const target of targets) {
        if (target.getAttribute("save") === "false") continue;
        const field = getData(target);
        const key = field?.data.key;
        if (!key || key.startsWith("$") ||
            key.split(/[.\[\]]/).some(part => ["uuid", "__proto__", "constructor", "prototype"].includes(part)))
            continue;
        const value = await target.getValue();
        if (!sameBinding(field, getData(target)) || !target.isConnected) return;
        object[key] = value;
    }
    if (!sameBinding(binding, getData(element)) ||
        !element.isConnected || Object.keys(object).length === 1) return;

    return window.CoCreate.db.execute(payload(binding, "update", object));
}

function report(error) {
    console.error("[CoCreateElements awareness]", error);
}

function realtime(event) {
    if (event.detail?.skip || event.target !== event.currentTarget) return;
    const element = event.currentTarget;
    if (element.getAttribute("realtime") !== "true") return;
    element.save()?.catch(report);
}

function initializeRealtime(element) {
    element.removeEventListener("input", realtime);
    if (element.awareness && element.getAttribute("realtime") === "true")
        element.addEventListener("input", realtime);
}

// Coalesce form and field initialization in the same Observer batch.
// This is transient per-element state, not a registry.
function scheduleRead(element) {
    const state = element[stateKey];
    if (!state || state.pending) return;
    state.pending = true;
    queueMicrotask(() => {
        state.pending = false;
        if (element[stateKey] === state && element.isConnected)
            element.read()?.catch(report);
    });
}

export function remove(element) {
    const state = element[stateKey];
    if (!state) return;
    if (state.event) {
        off(state.event, state.listener);
        if (element.awareness === state) delete element.awareness;
    }
    element.removeEventListener("input", realtime);
    if (element.read === state.read) delete element.read;
    if (element.save === state.save) delete element.save;
    delete element[stateKey];
}

export function initialize(element) {
    const binding = element.isConnected && getData(element);
    if (!binding) {
        remove(element);
        return;
    }
    if (sameBinding(element[stateKey]?.binding, binding)) return;

    remove(element);
    const state = {
        binding,
        revision: 0,
        read: () => read(element),
        save: () => save(element)
    };
    element[stateKey] = state;
    element.read = state.read;
    element.save = state.save;

    if (!binding.isForm) {
        state.event = "awareness." + binding.data.object;
        state.listener = response => {
            if (element[stateKey] !== state) return;
            state.revision++;
            return setValue(element, response, binding);
        };
        element.awareness = state;
        on(state.event, state.listener);
        initializeRealtime(element);
    }

    if (binding.owner === element) scheduleRead(element);
    else {
        initialize(binding.owner);
        scheduleRead(binding.owner);
    }
}

Observer.init([
    {
        name: "awarenessAddedNodes",
        types: ["addedNodes"],
        selector,
        callback: ({ target }) => initialize(target)
    },
    {
        name: "awarenessAttributes",
        types: ["attributes"],
        // No selector: attribute removals must also tear down subscriptions.
        attributeFilter: ["organizationid", "storage", "database", "array", "object", "key", "crud"],
        callback: ({ target }) => {
            if (target.matches(selector) || target[stateKey]) initialize(target);
            if (target.matches("form"))
                for (const field of target.querySelectorAll("[key]")) initialize(field);
        }
    },
    {
        name: "awarenessRemovedNodes",
        types: ["removedNodes"],
        selector,
        callback: ({ target }) => {
            if (!target.isConnected) remove(target);
        }
    },
    {
        name: "awarenessRealtime",
        types: ["attributes"],
        attributeFilter: ["realtime"],
        selector: "[key]",
        callback: ({ target }) => initializeRealtime(target)
    }
]);

for (const element of document.querySelectorAll(selector)) initialize(element);
