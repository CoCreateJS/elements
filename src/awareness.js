// Experimental leaf CRUD runtime. Import instead of the legacy data handler.
import Observer from "@cocreate/observer";
import { on, off } from "@cocreate/events/core";
import { getAttributes, getValueFromObject } from "@cocreate/utils";
import "@cocreate/element-prototype";
import { attributes } from "./attributes.js";

const resources = ["object", "array", "database", "storage"];
const formSelector = resources.map(resource => `form[${resource}]`).join(", ");
const selector = "[key], " + formSelector;
const stateKey = Symbol("awarenessBinding");
const scopeAttributes = ["host", "organizationId", "apiKey"];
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
    let data = getAttributes(element);
    const ownType = resources.find(type => Object.hasOwn(data, type));
    // An object inside a form is independently bound only with its own array.
    const independent = ownType && (ownType !== "object" || Object.hasOwn(data, "array"));
    const owner = isForm || !form || independent ? element : form;
    const formProperties = form && form !== element ? getAttributes(form) : {};
    const resource = owner === element ? data : formProperties;
    const type = resources.find(type => Object.hasOwn(resource, type));

    if (!type || disabled(data.isCrud) || disabled(resource.isCrud)) return;
    const uuid = resource[type];
    // An explicitly empty resource denotes creation; unresolved values are not
    // permission to create a record.
    if (typeof uuid !== "string" || uuid === "pending") return;

    const key = isForm ? undefined : data.key;
    const save = !disabled(data.isSave);
    if (!isForm && (typeof key !== "string" || !key)) return;

    // Build the complete data payload once, taking only upstream resources
    // as the parent scope. The targeted resource is normalized to an array.
    const parents = resources.slice(resources.indexOf(type) + 1);
    const scopeNames = new Set([...scopeAttributes, ...parents]);
    if (owner !== element) {
        data = { ...resource, ...selectAttributes(data, optionAttributes) };
    } else if (form && !isForm) {
        for (const name of scopeNames)
            if (!Object.hasOwn(data, name) && Object.hasOwn(formProperties, name))
                data[name] = formProperties[name];
    }

    // Keep the initialized payload itself, removing local behavior flags and
    // unrelated registered properties rather than re-extracting on execution.
    for (const name of Object.keys(data))
        if (!scopeNames.has(name) && !optionAttributes.has(name)) delete data[name];
    if (type === "object" && !data.array) return;
    for (const name of booleanAttributes) {
        if (Object.hasOwn(data, name))
            data[name] = enabled(data[name]);
    }
    const upsert = data.isUpsert === true;
    delete data.isUpsert;
    data[type] = [uuid ? { uuid } : {}];

    return { owner, isForm, type, key, uuid, data, upsert, save };
}

function sameBinding(a, b) {
    return a && b && a.owner === b.owner && a.isForm === b.isForm &&
        a.type === b.type && a.key === b.key && a.save === b.save &&
        a.upsert === b.upsert && JSON.stringify(a.data) === JSON.stringify(b.data);
}

function fields(form) {
    return [...form.querySelectorAll("[key]")].filter(element =>
        element.isConnected && element[stateKey]?.binding.owner === form);
}

async function setValue(element, response, state) {
    if (!state || !element.isConnected || element[stateKey] !== state ||
        response?.success !== true) return;
    const { binding } = state;
    const { data, type, key, uuid } = binding;
    if (response.execute === `db.${type}.delete`) return;
    for (const attribute of ["organizationId", ...resources.slice(resources.indexOf(type) + 1)]) {
        if (data[attribute] != null && response[attribute] != null &&
            data[attribute] !== response[attribute]) return;
    }
    const record = Array.isArray(response[type]) && response[type].find(record => record.uuid === uuid);
    if (!record || !key) return;
    // Element Prototype marks these input/change events with detail.skip.
    await element.setValue(getValueFromObject(record, key) ?? "", true);
}

export async function read(element, state = element[stateKey]) {
    if (!state || !element.isConnected || element[stateKey] !== state) return;
    const { binding } = state;
    if (!binding.uuid) return;

    const targets = binding.isForm ? fields(element) : [element];
    const snapshots = targets.map(target => ({
        target, state: target[stateKey],
        revision: target[stateKey]?.revision
    }));

    const response = await window.CoCreate.db.execute({
        ...binding.data,
        execute: `db.${binding.type}.read`
    });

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
    const owner = binding.owner;
    const ownerState = owner[stateKey];
    if (!binding.uuid) {
        // All fields of a new form share one creation lifecycle.
        if (!ownerState) return;
        if (ownerState.creating) return ownerState.creating;
        const creating = saveData(element, state, ownerState);
        ownerState.creating = creating;
        try { return await creating; }
        finally { delete ownerState.creating; }
    }

    return saveData(element, state, ownerState);
}

async function saveData(element, state, ownerState) {
    const { binding } = state;
    const { data, type, uuid, owner } = binding;
    const record = { ...data[type][0] };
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
        if (value !== undefined) record[key] = value;
    }
    if (element[stateKey] !== state || owner[stateKey] !== ownerState ||
        !element.isConnected || Object.keys(record).length === (uuid ? 1 : 0)) return;

    const response = await window.CoCreate.db.execute({
        ...data,
        execute: `db.${type}.${uuid ? "update" : "create"}`,
        ...(uuid && binding.upsert ? { upsert: true } : {}),
        [type]: [record]
    });

    if (!uuid && response?.success === true && owner.isConnected &&
        owner[stateKey] === ownerState && owner.getAttribute(type) === "") {
        const created = response[type]?.[0]?.uuid;
        if (typeof created === "string" && created) {
            owner.setAttribute(type, created);
            // Reinitialize immediately so the next save is an update even
            // before the Observer delivers this attribute mutation.
            initialize(owner);
            if (owner.matches("form"))
                for (const field of owner.querySelectorAll("[key]")) initialize(field);
        }
    }
    return response;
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
    if (!state.binding.isForm && state.realtime)
        element.addEventListener("input", realtime);
}

// Coalesce form and field initialization in the same Observer batch.
// This is transient per-element state, not a registry.
function scheduleRead(element) {
    const state = element[stateKey];
    if (!state?.binding.uuid || state.pending) return;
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

    if (!binding.isForm && binding.uuid) {
        state.event = "awareness." + binding.uuid;
        state.listener = response => {
            if (element[stateKey] !== state) return;
            state.revision++;
            return setValue(element, response, state);
        };
        element.awareness = state;
        on(state.event, state.listener);
    }
    if (!binding.isForm) initializeRealtime(element);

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
