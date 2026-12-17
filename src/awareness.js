// Experimental leaf CRUD runtime. Import instead of the legacy data handler.
import Observer from "@cocreate/observer";
import { on, off } from "@cocreate/events/core";
import { getAttributes, getValueFromObject } from "@cocreate/utils";
import "@cocreate/element-prototype";
import { attributes } from "./attributes.js";

const formSelector = "form[array][object]";
const selector = "[key], " + formSelector;
const stateKey = Symbol("awarenessBinding");
const scopeAttributes = new Set(["host", "organizationId", "apiKey", "storage", "database", "array"]);
const optionAttributes = new Set(["broadcast", "broadcastSender", "broadcastClient", "namespace", "room", "isUpsert"]);
const booleanAttributes = new Set(["broadcast", "broadcastSender", "broadcastClient", "isUpsert"]);

const disabled = value => value === false || value === "false";
const enabled = value => value === true || value === "true";

function selectAttributes(properties, names) {
    return Object.fromEntries(Object.entries(properties).filter(([name]) => names.has(name)));
}

function getBinding(element) {
    const isForm = element.matches("form");
    const form = element.closest("form");
    const properties = getAttributes(element);
    const formProperties = form && form !== element ? getAttributes(form) : {};
    const standalone = !isForm && element.matches("[array][object][key]");
    const owner = isForm || standalone ? element : form;
    const resource = owner === element ? properties : formProperties;

    if (!owner?.matches("[array][object]") ||
        disabled(properties.isCrud) || disabled(resource.isCrud)) return;

    // A form owns the resource path. Independently bound fields can inherit
    // missing outer scope, but cannot inherit the form's array/object.
    const scope = {
        ...(standalone && form ? selectAttributes(formProperties, scopeAttributes) : {}),
        ...selectAttributes(resource, scopeAttributes)
    };
    if (!scope.array || !resource.object || resource.object === "pending") return;
    const key = isForm ? undefined : properties.key;
    if (!isForm && !key) return;

    const options = {
        ...selectAttributes(resource, optionAttributes),
        ...selectAttributes(properties, optionAttributes)
    };
    for (const name of booleanAttributes) {
        if (Object.hasOwn(options, name))
            options[name] = enabled(options[name]);
    }
    const { isUpsert, ...transport } = options;

    return {
        owner, isForm, key, object: resource.object,
        scope: { ...scope, ...transport },
        upsert: isUpsert === true,
        save: !disabled(properties.isSave)
    };
}

function sameBinding(a, b) {
    return a && b && a.owner === b.owner && a.isForm === b.isForm &&
        a.key === b.key && a.object === b.object && a.save === b.save &&
        a.upsert === b.upsert && JSON.stringify(a.scope) === JSON.stringify(b.scope);
}

function fields(form) {
    return [...form.querySelectorAll("[key]")].filter(element =>
        element.isConnected && element[stateKey]?.binding.owner === form);
}

function payload(binding, operation, object) {
    return {
        ...binding.scope,
        execute: "db.object." + operation,
        ...(operation === "update" && binding.upsert ? { upsert: true } : {}),
        object: [object]
    };
}

async function setValue(element, response, state) {
    if (!state || !element.isConnected || element[stateKey] !== state ||
        response?.success !== true || response.execute === "db.object.delete") return;
    const { binding } = state;
    for (const attribute of ["organizationId", "storage", "database", "array"]) {
        if (binding.scope[attribute] != null && response[attribute] != null &&
            binding.scope[attribute] !== response[attribute]) return;
    }
    const object = response.object?.find(object => object.uuid === binding.object);
    if (!object || !binding.key) return;
    // Element Prototype marks these input/change events with detail.skip.
    await element.setValue(getValueFromObject(object, binding.key) ?? "", true);
}

export async function read(element, state = element[stateKey]) {
    if (!state || !element.isConnected || element[stateKey] !== state) return;
    const { binding } = state;

    const targets = binding.isForm ? fields(element) : [element];
    const snapshots = targets.map(target => ({
        target, state: target[stateKey],
        revision: target[stateKey]?.revision
    }));

    const response = await window.CoCreate.db.execute(
        payload(binding, "read", { uuid: binding.object })
    );

    if (element[stateKey] !== state) return response;
    for (const snapshot of snapshots) {
        const { target, state, revision } = snapshot;
        if (target[stateKey] !== state || state?.revision !== revision) continue;
        await setValue(target, response, state);
    }
    return response;
}

export async function save(element, state = element[stateKey]) {
    if (!state || !element.isConnected || element[stateKey] !== state || !state.binding.save) return;
    const { binding } = state;

    const object = { uuid: binding.object };
    const targets = binding.isForm ? fields(element) : [element];
    for (const target of targets) {
        const field = target[stateKey];
        if (!field?.binding.save) continue;
        const key = field.binding.key;
        if (!key || key.startsWith("$") ||
            key.split(/[.\[\]]/).some(part => ["uuid", "__proto__", "constructor", "prototype"].includes(part)))
            continue;
        const value = await target.getValue();
        if (target[stateKey] !== field || !target.isConnected) return;
        if (value !== undefined) object[key] = value;
    }
    if (element[stateKey] !== state ||
        !element.isConnected || Object.keys(object).length === 1) return;

    return window.CoCreate.db.execute(payload(binding, "update", object));
}

function report(error) {
    console.error("[CoCreateElements awareness]", error);
}

function realtime(event) {
    if (event.detail?.skip || event.target !== event.currentTarget) return;
    const element = event.currentTarget;
    if (!element[stateKey]?.realtime) return;
    element.save()?.catch(report);
}

function initializeRealtime(element) {
    element.removeEventListener("input", realtime);
    const state = element[stateKey];
    if (!state) return;
    state.realtime = enabled(element.getAttribute("realtime"));
    if (element.awareness && state.realtime)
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
    const binding = element.isConnected && getBinding(element);
    if (!binding) {
        remove(element);
        return;
    }
    if (sameBinding(element[stateKey]?.binding, binding)) return;

    remove(element);
    const state = {
        binding,
        revision: 0,
        read: () => read(element, state),
        save: () => save(element, state)
    };
    element[stateKey] = state;
    element.read = state.read;
    element.save = state.save;

    if (!binding.isForm) {
        state.event = "awareness." + binding.object;
        state.listener = response => {
            if (element[stateKey] !== state) return;
            state.revision++;
            return setValue(element, response, state);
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
        attributeFilter: Object.keys(attributes).filter(name => name !== "realtime"),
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
