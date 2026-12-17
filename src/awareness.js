// Experimental leaf CRUD runtime. Import instead of the legacy data handler.
import Observer from "@cocreate/observer";
import { on, off } from "@cocreate/events/core";
import filter from "@cocreate/filter";
import { getAttributes, getValueFromObject, queryElements } from "@cocreate/utils";
import "@cocreate/element-prototype";
import { attributes } from "./attributes.js";

const resources = ["object", "array", "database", "storage"];
const selector = "[key], " + resources.map(resource => `[${resource}]`).join(", ");
const filterSelector = "[filter-query], [filter-key], [filter-query-key], [filter-search], [filter-sort-key], [filter-on], [filter-limit], [filter-index]";
const filterAttributes = [...filterSelector.matchAll(/\[([^\]]+)\]/g)].map(match => match[1]);
const filterSetupKey = Symbol("awarenessFilterSetup");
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
    if (!isForm && key != null && typeof key !== "string") return;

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
        a.type === b.type && a.key === b.key && a.save === b.save && a.filtered === b.filtered &&
        a.upsert === b.upsert && JSON.stringify(a.data) === JSON.stringify(b.data);
}

function fields(form) {
    return [...form.querySelectorAll("[key]")].filter(element =>
        element.isConnected && element[stateKey]?.binding.owner === form && !element[stateKey].binding.filtered);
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

function validFilter(value) {
    return value && typeof value === "object" && !Array.isArray(value) && value.isFilter !== false;
}

function setFilterData(binding, value) {
    if (validFilter(value)) binding.data.filter = { ...value };
    else delete binding.data.filter;
}

function subscribeBranches(element, state, response) {
    const { binding } = state;
    if (binding.uuid || !Array.isArray(response.awareness)) return;
    const records = response[binding.type];
    // Existing DB responses mix leaf and parent references. Identify the
    // non-leaf references only when the returned records retain UUIDs.
    if (!Array.isArray(records) || records.some(record => typeof record?.uuid !== "string" || !record.uuid)) return;
    const leaves = new Set(records.map(record => record.uuid));
    const events = new Set(response.awareness
        .filter(uuid => typeof uuid === "string" && uuid && !leaves.has(uuid))
        .map(uuid => "awareness." + uuid));
    // An empty result in current DB may omit the branch; keep any already
    // resolved references until the binding is removed or replaced.
    if (!events.size) return;
    for (const event of state.branchEvents)
        if (!events.has(event)) off(event, state.branchListener);
    for (const event of events)
        if (!state.branchEvents.has(event)) on(event, state.branchListener);
    state.branchEvents = events;
    element.awareness = state;
}

async function applyFilteredResponse(element, state, response) {
    const { binding } = state;
    if (response?.success !== true || !Array.isArray(response[binding.type])) return;
    subscribeBranches(element, state, response);
    if (typeof element.renderValue === "function") {
        await element.renderValue(response);
    } else if (binding.key) {
        if (binding.uuid) await setValue(element, response, state);
        else {
            const records = response[binding.type];
            const values = binding.key === "$length" ? records.length :
                records.map(record => getValueFromObject(record, binding.key)).filter(value => value !== undefined);
            await element.setValue(Array.isArray(values) && values.length === 1 ? values[0] : values, true);
        }
    }
    if (element[stateKey] !== state || !element.isConnected) return;
    // Filter owns its cursor; keep the existing response notification API.
    const cached = filter.filters?.get(element);
    if (cached && response.filter?.index !== undefined) cached.index = response.filter.index;
    element.dispatchEvent(new CustomEvent("fetchedData", { bubbles: true, detail: response }));
}

export async function read(element, state = element[stateKey], options) {
    if (!state || !element.isConnected || element[stateKey] !== state) return;
    const { binding } = state;
    if (binding.filtered) {
        if (!validFilter(binding.data.filter)) return;
        const version = ++state.readVersion;
        const response = await window.CoCreate.db.execute({
            ...binding.data,
            execute: `db.${binding.type}.read`
        }, options);
        if (element[stateKey] === state && state.readVersion === version && element.isConnected)
            await applyFilteredResponse(element, state, response);
        return response;
    }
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
    if (binding.filtered && !binding.uuid) return;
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
    const { data: initializedData, type, uuid, owner } = binding;
    const { filter: readFilter, ...data } = initializedData;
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
    if (!state.binding.isForm && (!state.binding.filtered || state.binding.uuid) && state.realtime)
        element.addEventListener("input", realtime);
}

// Coalesce form and field initialization in the same Observer batch.
// This is transient per-element state, not a registry.
function scheduleRead(element) {
    const state = element[stateKey];
    if (!state || (!state.binding.uuid && !validFilter(state.binding.data.filter)) || state.pending) return;
    state.pending = true;
    queueMicrotask(() => {
        state.pending = false;
        if (element[stateKey] === state && element.isConnected)
            element.read()?.catch(report);
    });
}

export function remove(element) {
    delete element[filterSetupKey];
    const state = element[stateKey];
    if (!state) return;
    if (state.event) {
        off(state.event, state.listener);
    }
    for (const event of state.branchEvents ?? []) off(event, state.branchListener);
    if (element.awareness === state) delete element.awareness;
    if (state.setFilter && element.setFilter === state.setFilter) delete element.setFilter;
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

    const previous = element[stateKey]?.binding;
    if (previous && (previous.owner !== binding.owner || previous.uuid !== binding.uuid ||
        previous.type !== binding.type || previous.key !== binding.key ||
        ["organizationId", ...resources.slice(resources.indexOf(binding.type) + 1)]
            .some(name => previous.data[name] !== binding.data[name]))) remove(element);

    if (!binding.isForm && binding.owner === element &&
        (typeof element.getFilter === "function" || element.matches(filterSelector))) {
        const setup = {};
        element[filterSetupKey] = setup;
        return (async () => {
            await filter.init(element);
            if (element[filterSetupKey] !== setup || !element.isConnected) return;
            if (typeof element.getFilter === "function") {
                const value = await element.getFilter();
                if (element[filterSetupKey] !== setup || !element.isConnected) return;
                binding.filtered = true;
                setFilterData(binding, value);
                if (!binding.uuid) binding.data[binding.type] = [];
            }
            delete element[filterSetupKey];
            initializeBinding(element, binding);
        })().catch(report);
    }

    delete element[filterSetupKey];
    initializeBinding(element, binding);
}

function initializeBinding(element, binding) {
    if (!binding.isForm && !binding.key && !binding.filtered) {
        remove(element);
        return;
    }
    if (sameBinding(element[stateKey]?.binding, binding)) return;

    remove(element);
    const state = {
        binding,
        revision: 0,
        readVersion: 0,
        read: () => read(element, state),
        save: () => save(element, state)
    };
    element[stateKey] = state;
    element.read = state.read;
    element.save = state.save;

    if (binding.filtered) {
        state.setFilter = value => {
            if (element[stateKey] !== state) return;
            setFilterData(binding, value);
            if (!validFilter(binding.data.filter)) {
                state.readVersion++;
                for (const event of state.branchEvents) off(event, state.branchListener);
                state.branchEvents.clear();
                if (!state.event && element.awareness === state) delete element.awareness;
                return;
            }
            return element.read();
        };
        element.setFilter = state.setFilter;
        state.branchEvents = new Set();
        state.branchListener = response => {
            if (element[stateKey] !== state || response?.success !== true ||
                !["create", "update", "delete"].some(operation => response.execute === `db.${binding.type}.${operation}`))
                return;
            return read(element, state, { localOnly: true });
        };
    }

    if (!binding.isForm && binding.uuid) {
        state.event = "awareness." + binding.uuid;
        state.listener = response => {
            if (element[stateKey] !== state) return;
            state.revision++;
            if (binding.filtered) return state.branchListener(response);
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

// External filter controls may install getFilter on a target after the
// target's own initialization. Reuse Filter's existing initialization and
// query resolution rather than requiring a filter-limit on the target.
async function initializeFilterControl(element) {
    try {
        await filter.init(element);
        if (!element.isConnected) return;
        const targets = element.hasAttribute("filter-query")
            ? queryElements({ element, prefix: "filter" }) : [element];
        for (const target of targets ?? [])
            if (target?.isConnected && !target[stateKey]?.binding.filtered) initialize(target);
    } catch (error) {
        report(error);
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
            if (target.matches(selector) || target[stateKey] || target[filterSetupKey]) initialize(target);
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
        name: "awarenessFilterControls",
        types: ["addedNodes", "attributes"],
        selector: filterSelector,
        attributeFilter: filterAttributes,
        callback: ({ target }) => initializeFilterControl(target)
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
for (const element of document.querySelectorAll(filterSelector)) initializeFilterControl(element);
