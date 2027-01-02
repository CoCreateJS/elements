// Declarative resource binding and awareness lifecycle.
import Actions from "./actions.js";
import "./prototype/index.js";
import Observer from "@cocreate/observer";
import { on, off } from "@cocreate/utils";
import { getFilters, hasFilter } from "./filter.js";
import { evaluate } from "@cocreate/evaluate";
import { getData, getValueFromObject, queryElements } from "@cocreate/utils";
import { attributes, getElementAttributes } from "./attributes.js";

const resources = ["object", "array", "database", "storage"];
const selector = "[key], [render-query], [data-prefix], " + resources.map(resource => `[${resource}]`).join(", ");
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
    let data = getElementAttributes(element);
    const ownType = resources.find(type => Object.hasOwn(data, type));
    // An object inside a form is independently bound only with its own array.
    const independent = ownType && (ownType !== "object" || Object.hasOwn(data, "array"));
    const owner = isForm || !form || independent ? element : form;
    const formProperties = form && form !== element ? getElementAttributes(form) : {};
    const resource = owner === element ? data : formProperties;
    const isUpsert = enabled(data.isUpsert ?? resource.isUpsert);
    const type = resources.find(type => Object.hasOwn(resource, type));

    if (!type || disabled(data.isDb) || disabled(resource.isDb)) return;
    const uuid = resource[type];
    // An explicitly empty resource denotes creation; unresolved values are not
    // permission to create a record.
    if (typeof uuid !== "string" || uuid === "pending") return;

    const key = isForm ? undefined : data.key;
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
    delete data.isUpsert;
    data[type] = [uuid ? { uuid } : {}];

    return { owner, isForm, type, key, uuid, isUpsert, data };
}

function sameBinding(a, b) {
    return a && b && a.owner === b.owner && a.isForm === b.isForm &&
        a.type === b.type && a.key === b.key && a.isUpsert === b.isUpsert && a.filtered === b.filtered && JSON.stringify(a.data) === JSON.stringify(b.data);
}

function fields(form) {
    return [...form.querySelectorAll("[key], [render-query], [data-prefix]")].filter(element =>
        element.isConnected && element[stateKey]?.binding.owner === form && !element[stateKey].binding.filtered);
}

// The established Elements key conventions select a record, a result list,
// or its response envelope. Delegate path lookup and expression evaluation
// to existing utilities; an unresolved expression is not an empty value.
async function resolveValue(element, response, binding, records, filtered = false) {
    const { key, type } = binding;
    const record = records[0];
    if (!key) return;
    if (key === "{}") return record;
    if (key === "$data") return response;
    if (key.startsWith("$data.") || key.startsWith("$data["))
        return getValueFromObject({ data: response }, key.slice(1));
    const collection = "$" + type;
    if (key === collection) return records;
    if (key.startsWith(collection + ".") || key.startsWith(collection + "["))
        return getValueFromObject({ [type]: records }, key.slice(1));
    if (key.startsWith("$")) {
        const value = await evaluate({ executeAST: key, node: element, sandbox: { record, records, response } });
        return value === key ? undefined : value;
    }
    if (!filtered) return getValueFromObject(record, key);

    const values = [];
    let scalar = false, matched = false;
    for (const item of records) {
        const value = getValueFromObject(item, key);
        if (value === undefined) continue;
        matched = true;
        if (Array.isArray(value)) values.push(...value);
        else { scalar = true; values.push(value); }
    }
    if (!matched && records.length) return;
    return scalar && values.length === 1 ? values[0] : values;
}

async function deliverData(element, data, value, input = false) {
    if (typeof element.renderData === "function") return element.renderData(data);
    if (typeof element.setData === "function") return element.setData(data);
    if (!input && value !== undefined) return await element.setValue(value);
}

async function receiveInput(event) {
    if (event.detail?.skip || event.target !== event.currentTarget) return;
    const element = event.currentTarget;
    if (typeof element.renderData !== "function" && typeof element.setData !== "function") return;
    try {
        const data = await element.getValue();
        if (data !== undefined && element.isConnected)
            await deliverData(element, data, undefined, true);
    } catch (error) {
        report(error);
    }
}

function initializeInput(element) {
    if (element.matches("[render-query], [data-prefix]"))
        element.addEventListener("input", receiveInput);
    else element.removeEventListener("input", receiveInput);
}

async function setValue(element, response, state, behavior = "read") {
    if (disabled(await element.getAttributeAsync(behavior))) return;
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
    if (!record) return;
    const value = await resolveValue(element, response, binding, [record]);
    // Unmatched keys (including native write instructions) leave the value
    // unchanged. The Prototype value methods mark programmatic changes with detail.skip.
    await deliverData(element, response, value);
}

function subscribeBranches(element, state, response, append) {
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
    if (append) for (const event of state.branchEvents) events.add(event);
    for (const event of state.branchEvents)
        if (!events.has(event)) off(event, state.branchListener);
    for (const event of events)
        if (!state.branchEvents.has(event)) on(event, state.branchListener);
    state.branchEvents = events;
    element.awareness = state;
}

function setResponse(element, state, response) {
    // Native elements (e.g. <object>) may already have a data property.
    // The response always remains accessible through element.awareness.response.
    if (state.ownsData && element.data === state.response) delete element.data;
    state.ownsData = false;
    state.response = response;
    if (response && !("data" in element)) {
        element.data = response;
        state.ownsData = true;
    }
}

async function deliverFilteredResponse(element, state, response, behavior) {
    const { binding } = state;
    const generation = element.filter.generation;
    setResponse(element, state, response);
    if (binding.uuid) await setValue(element, response, state, behavior);
    else if (typeof element.renderData === "function") {
        const templates = queryElements({ element, prefix: "render-" });
        if (templates.some(template => typeof template.render !== "function"))
            await element.renderData(structuredClone(response));
        await Promise.all(templates.map(template => template.render(structuredClone(response))));
    } else await deliverData(element, response,
        await resolveValue(element, response, binding, response[binding.type], true));
    if (element[stateKey] === state && element.filter?.generation === generation && element.isConnected)
        element.dispatchEvent(new CustomEvent("fetchedData", { bubbles: true, detail: response }));
}

async function applyFilteredResponse(element, state, response, query, generation) {
    const behavior = "read";
    const { binding } = state;
    const type = binding.type;
    if (response?.success !== true || !Array.isArray(response[type])) return;
    const append = !binding.uuid && query.index > 0 && state.responseGeneration === generation && !!state.response;
    subscribeBranches(element, state, response, append);

    if (disabled(await element.getAttributeAsync(behavior))) return;

    const page = response.filter;
    if (!page) return;
    let records = response[type];
    const previous = state.response;
    if (append) {
        // UUIDs are the identity contract. A projection without UUID cannot
        // be safely deduplicated; retain the returned values in page order.
        const ids = new Set(previous[type].map(record => record?.uuid).filter(Boolean));
        records = [...previous[type], ...records.filter(record => {
            if (!record?.uuid) return true;
            if (ids.has(record.uuid)) return false;
            ids.add(record.uuid);
            return true;
        })];
    }
    const accumulated = {
        ...response,
        [type]: records,
        ...(append && (Array.isArray(previous.awareness) || Array.isArray(response.awareness))
            ? { awareness: [...new Set([...(previous.awareness ?? []), ...(response.awareness ?? [])])] } : {}),
        filter: {
            ...page,
            startingIndex: append ? previous.filter.startingIndex : page.startingIndex
        }
    };
    element.filter.index = page.index;
    element.filter.count = page.count;
    state.responseGeneration = generation;
    await deliverFilteredResponse(element, state, accumulated, behavior);

}

// Position queries resolve membership and order without returning records.
async function reconcileFiltered(element, state, notification) {
    const { binding, response: previous } = state;
    const { type } = binding;
    const filter = element.filter;
    const generation = filter.generation;
    if (binding.uuid) return setValue(element, notification, state, "update");
    if (!previous || state.responseGeneration !== generation) return;
    const changes = notification[type];
    if (!changes?.length) return;
    const query = filter.get();
    const position = Object.fromEntries(changes.map(record => [record.uuid, null]));
    const start = previous.filter.startingIndex;
    if (filter.index === start) return;
    const deleted = notification.execute === `db.${type}.delete`;
    const execute = `db.${type}.read`;
    let positions = position;
    let matches = [];
    if (!deleted) {
        const response = await window.CoCreate.db.execute({
            ...binding.data,
            filter: { ...query, index: start, limit: filter.index - start, position },
            execute
        }, { localOnly: true });
        if (response?.success !== true || !response.filter?.position) return;
        positions = response.filter.position;
        const ids = Object.keys(positions).filter(uuid => positions[uuid] !== null);
        const loaded = new Set(previous[type].map(record => record.uuid));
        matches = changes.filter(record => positions[record.uuid] != null && loaded.has(record.uuid) && !query.key);
        const readIds = ids.filter(uuid => !loaded.has(uuid) || query.key);
        if (readIds.length) {
            const data = await window.CoCreate.db.execute({
                ...binding.data,
                [type]: readIds.map(uuid => ({ uuid })),
                ...(query.key ? { filter: { key: query.key, limit: 0 } } : {}),
                execute
            }, { localOnly: true });
            if (data?.success !== true) return;
            matches.push(...data[type]);
        }
    }
    if (element[stateKey] !== state || element.filter !== filter ||
        filter.generation !== generation || !element.isConnected ||
        disabled(await element.getAttributeAsync("update"))) return;

    const ordered = matches.sort((a, b) => positions[a.uuid] - positions[b.uuid]);
    const matching = new Set(ordered.map(record => record.uuid));
    const single = Object.keys(positions).length === 1 && ordered.length === 1;
    const reconcile = records => {
        if (single) {
            const record = ordered[0];
            const index = positions[record.uuid] - start;
            const item = records[index];
            if (item?.uuid === record.uuid) {
                Object.assign(item, structuredClone(record));
                return;
            }
        }
        const moving = new Map();
        for (let i = records.length - 1; i >= 0; i--) {
            const record = records[i];
            if (!Object.hasOwn(positions, record.uuid)) continue;
            if (positions[record.uuid] === null) records.splice(i, 1);
            else if (matching.has(record.uuid)) {
                moving.set(record.uuid, record);
                records.splice(i, 1);
            }
        }
        for (const record of ordered) {
            const item = moving.get(record.uuid);
            if (item) Object.assign(item, structuredClone(record));
            records.splice(positions[record.uuid] - start, 0, item ?? structuredClone(record));
        }
    };
    const before = previous[type].length;
    reconcile(previous[type]);
    filter.index += previous[type].length - before;
    previous.filter.index = filter.index;

    if (typeof element.renderData === "function") {
        const templates = queryElements({ element, prefix: "render-" });
        for (const template of templates) {
            const data = template.render?.data;
            if (!data) continue;
            reconcile(data[type]);
            data.filter.index = filter.index;
        }
        await Promise.all(templates.map(template => template.render?.ready));
    } else await deliverData(element, previous,
        await resolveValue(element, previous, binding, previous[type], true));
    if (element[stateKey] === state && filter.generation === generation && element.isConnected)
        element.dispatchEvent(new CustomEvent("fetchedData", { bubbles: true, detail: previous }));
}

async function readFiltered(element, state, options) {
    const { binding } = state;
    const filter = element.filter;
    const generation = filter.generation;
    const query = filter.get();
    if (binding.uuid) query.index = 0;
    const version = ++state.readVersion;
    const response = await window.CoCreate.db.execute({
        ...binding.data,
        filter: query,
        execute: `db.${binding.type}.read`
    }, options);
    if (element[stateKey] === state && state.readVersion === version &&
        element.filter === filter && filter.generation === generation && element.isConnected)
        await applyFilteredResponse(element, state, response, query, generation);
    return response;
}

// Coalesce ordinary public reads; explicit options and internal page/field
// operations retain their existing execution semantics.
async function scheduleRead(element, state, options) {
    if (options !== undefined) return read(element, state, options);
    if (!state.scheduledRead) {
        state.scheduledRead = new Promise((resolve, reject) => {
            setTimeout(() => {
                delete state.scheduledRead;
                read(element, state).then(resolve, reject);
            }, 0);
        });
    }
    return state.scheduledRead;
}

export async function read(element, state = element[stateKey], options, field) {
    if (!state || !element.isConnected || element[stateKey] !== state) return;
    if (disabled(await element.getAttributeAsync("read"))) return;
    const { binding } = state;
    if (!binding.filtered && !binding.isForm && binding.owner === element && element.filter?.elements.size) {
        initialize(element);
        if (element[stateKey] !== state) return;
    }
    if (binding.filtered) {
        if (!element.filter) return;
        while (state.pendingRead) await state.pendingRead;
        if (element[stateKey] !== state || !element.isConnected) return;
        const task = readFiltered(element, state, options);
        state.pendingRead = task;
        try { return await task; }
        finally { if (state.pendingRead === task) delete state.pendingRead; }
    }
    if (binding.owner !== element)
        return read(binding.owner, binding.owner[stateKey], options, element);
    if (!binding.uuid) return;

    const revision = state.revision;
    const targets = binding.isForm ? (field ? [field] : fields(element)) : [];
    const snapshots = targets.map(target => ({ target, state: target[stateKey] }));

    const response = await window.CoCreate.db.execute({
        ...binding.data,
        execute: `db.${binding.type}.read`
    });

    if (element[stateKey] === state && state.revision === revision) {
        if (!field) await setValue(element, response, state);
        for (const snapshot of snapshots) {
            if (element[stateKey] !== state || state.revision !== revision) break;
            if (snapshot.state?.binding.owner === element)
                await setValue(snapshot.target, response, snapshot.state);
        }
    }
    return response;
}

export async function save(element, state = element[stateKey]) {
    if (!state || !element.isConnected || element[stateKey] !== state ||
        disabled(await element.getAttributeAsync("save"))) return;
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

async function snapshotsMatch(snapshots) {
    for (const { target, state } of snapshots) {
        if (!target.isConnected || target[stateKey] !== state ||
            await target.getAttributeAsync("key") !== state.binding.key) return false;
    }
    return true;
}

async function saveData(element, state, ownerState) {
    const { binding } = state;
    const { data: initializedData, type, uuid, owner } = binding;
    const { filter: readFilter, ...data } = initializedData;
    const targets = [];
    for (const target of binding.isForm ? fields(element) : [element]) {
        const field = target[stateKey];
        const key = field?.binding.key;
        if (!disabled(await target.getAttributeAsync("save")) && key && (uuid || !key.startsWith("$")) &&
            key !== "$data" && !key.startsWith("$data.") && !key.startsWith("$data[") &&
            key !== "$" + type && !key.startsWith("$" + type + ".") && !key.startsWith("$" + type + "[") &&
            !key.split(/[.\[\]]/).some(part => ["uuid", "__proto__", "constructor", "prototype"].includes(part)))
            targets.push(target);
    }
    const snapshots = targets.map(target => ({ target, state: target[stateKey] }));
    const values = await getData({ elements: targets, normalize: !uuid });
    if (element[stateKey] !== state || owner[stateKey] !== ownerState || !element.isConnected ||
        !await snapshotsMatch(snapshots) ||
        !values) return;
    // Whole-document values may include their displayed UUID; the initialized
    // binding alone owns the target identity (including UUID assignment on create).
    for (const key of Object.keys(values))
        if (key.split(/[.\[\]]/).some(part => ["uuid", "__proto__", "constructor", "prototype"].includes(part)))
            delete values[key];
    if (!Object.keys(values).length) return;

    // Repeated [] form fields collect an array in Utils. DB's $each appends
    // its members rather than pushing the array itself as a single value.
    if (uuid) for (const key of Object.keys(values)) {
        if (key.startsWith("$") || !key.endsWith("[]")) continue;
        const path = "$each." + key.slice(0, -2);
        if (Object.hasOwn(values, path)) return;
        values[path] = values[key];
        delete values[key];
    }
    data[type] = [{ ...values, ...data[type][0] }];
    data.execute = `db.${type}.${uuid ? "update" : "create"}`;
    if (uuid && binding.isUpsert) data.upsert = true;
    const response = await window.CoCreate.db.execute(data);

    if (!uuid && response?.success === true && owner.isConnected &&
        owner[stateKey] === ownerState && await owner.getAttributeAsync(type) === "") {
        const created = response[type]?.[0]?.uuid;
        if (typeof created === "string" && created) {
            owner.setAttribute(type, created);
            // Reinitialize immediately so the next save is an update even
            // before the Observer delivers this attribute mutation.
            initialize(owner);
            if (owner.matches("form"))
                for (const field of owner.querySelectorAll("[key], [render-query], [data-prefix]")) initialize(field);
        }
    }
    return response;
}

function report(error) {
    console.error("[CoCreateElements awareness]", error);
}

async function realtime(event) {
    if (event.detail?.skip || event.target !== event.currentTarget) return;
    const element = event.currentTarget;
    const state = element[stateKey];
    if (!state || !enabled(await element.getAttributeAsync("realtime"))) return;
    if (enabled(await element.getAttributeAsync("collaborative")) && state.binding.type === "object" && state.binding.uuid) return;
    element.save()?.catch(report);
}

export function remove(element) {
    const state = element[stateKey];
    if (!state) return;
    if (state.event) {
        off(state.event, state.listener);
    }
    for (const event of state.branchEvents ?? []) off(event, state.branchListener);
    if (element.awareness === state) delete element.awareness;
    if (state.ownsData && element.data === state.response) delete element.data;
    element.removeEventListener("input", realtime);
    if (element.read === state.read) delete element.read;
    if (element.save === state.save) delete element.save;
    delete element[stateKey];
}

export function initialize(element) {
    initializeInput(element);
    const binding = element.isConnected && getBinding(element);
    if (!binding) {
        remove(element);
        return;
    }

    const previous = element[stateKey]?.binding;
    if (previous && (previous.owner !== binding.owner || previous.uuid !== binding.uuid ||
        previous.type !== binding.type || previous.key !== binding.key ||
        ["organizationId", ...resources.slice(resources.indexOf(binding.type) + 1)]
            .some(name => previous.data[name] !== binding.data[name]))) {
        if (element.filter) {
            element.filter.index = 0;
            element.filter.count = undefined;
            element.filter.generation++;
        }
        remove(element);
    }

    if (!binding.isForm && binding.owner === element) {
        getFilters();
        binding.filtered = !!element.filter?.elements.size ||
            (hasFilter(element) && !element.hasAttribute("filter-query"));
        if (binding.filtered && !binding.uuid) binding.data[binding.type] = [];
    }
    initializeBinding(element, binding);
}

function initializeBinding(element, binding) {
    if (binding.owner !== element && !binding.key &&
        !element.matches("[render-query], [data-prefix]")) {
        remove(element);
        return;
    }
    if (sameBinding(element[stateKey]?.binding, binding)) return;

    if (element[stateKey] && element.filter) {
        element.filter.index = 0;
        element.filter.count = undefined;
        element.filter.generation++;
    }
    remove(element);
    const state = {
        binding,
        revision: 0,
        readVersion: 0,
        read: options => scheduleRead(element, state, options),
        save: () => save(element, state)
    };
    element[stateKey] = state;
    element.read = state.read;
    element.save = state.save;

    if (binding.filtered) {
        element.awareness = state;
        Object.defineProperty(state, "data", { get: () => binding.data });
        state.branchEvents = new Set();
        state.branchListener = async response => {
            if (element[stateKey] !== state || disabled(await element.getAttributeAsync("update")) || response?.success !== true ||
                !["create", "update", "delete"].some(operation => response.execute === `db.${binding.type}.${operation}`))
                return;
            // Do not discard a load-more page when its branch changes in flight.
            const generation = element.filter?.generation;
            while (state.pendingRead) await state.pendingRead;
            if (element[stateKey] !== state || element.filter?.generation !== generation) return;
            const task = reconcileFiltered(element, state, response);
            state.pendingRead = task;
            try { await task; }
            finally { if (state.pendingRead === task) delete state.pendingRead; }

        };
    }

    if (binding.owner === element && binding.uuid) {
        state.event = "awareness." + binding.uuid;
        state.listener = response => {
            if (element[stateKey] !== state) return;
            state.revision++;
            if (binding.filtered) return state.branchListener(response);
            const task = (state.pendingDelivery || Promise.resolve()).then(async () => {
                if (element[stateKey] !== state || !element.isConnected ||
                    disabled(await element.getAttributeAsync("update"))) return;
                await setValue(element, response, state, "update");
                if (binding.isForm && element[stateKey] === state) {
                    const targets = fields(element).map(field => ({ field, state: field[stateKey] }));
                    for (const target of targets) {
                        if (element[stateKey] !== state || !element.isConnected) break;
                        await setValue(target.field, response, target.state, "update");
                    }
                }
            });
            const pending = task.catch(report).finally(() => {
                if (state.pendingDelivery === pending) delete state.pendingDelivery;
            });
            state.pendingDelivery = pending;
            return task;
        };
        element.awareness = state;
        on(state.event, state.listener);
    }
    if (!binding.isForm) element.addEventListener("input", realtime);

    if (binding.isForm) {
        state.initializing = true;
        for (const field of element.querySelectorAll("[key], [render-query], [data-prefix]"))
            initialize(field);
        delete state.initializing;
    } else if (binding.owner !== element) {
        if (!binding.owner[stateKey]) {
            initialize(binding.owner);
            return;
        }
        if (binding.owner[stateKey].initializing) return;
    }
    element.read().catch(report);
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
        attributeFilter: [...Object.keys(attributes).filter(name => !["realtime", "collaborative", "read", "update", "save"].includes(name)), "render-query", "data-prefix"],
        callback: ({ target }) => {
            if (target.matches(selector) || target[stateKey]) initialize(target);
            else initializeInput(target);
            if (target.matches("form"))
                for (const field of target.querySelectorAll("[key], [render-query], [data-prefix]")) initialize(field);
        }
    },
    {
        name: "awarenessRemovedNodes",
        types: ["removedNodes"],
        selector,
        callback: ({ target }) => {
            if (!target.isConnected) {
                target.removeEventListener("input", receiveInput);
                remove(target);
            }
        }
    }
]);

for (const element of document.querySelectorAll(selector)) initialize(element);


Actions.init([
    {
        name: "save",
        endEvent: "saved",
        callback: async (action) => {
            const targets = action.element.hasAttribute("save-query")
                ? queryElements({ element: action.element, prefix: "save-" })
                : [action.form || action.element.closest("form")].filter(Boolean);

            try {
                if (!targets.length) throw new Error("Save target not found.");
                const result = [];
                for (const target of targets) {
                    const response = await target.save();
                    if (response?.success !== true)
                        return action.abort(response ?? { code: "save-failed", message: "No database response." });
                    result.push(response);
                }
                action.end({ result });
            } catch (error) {
                action.abort({ code: "save-failed", message: error.message, cause: error });
            }
        }
    },
    {
        name: "delete",
        endEvent: "deleted",
        callback: async (action) => {
            const targets = action.element.hasAttribute("delete-query")
                ? queryElements({ element: action.element, prefix: "delete-" })
                : [action.element];

            try {
                if (!targets.length) throw new Error("Delete target not found.");
                // Validate every explicit target before issuing any destructive request.
                const groups = new Map();
                for (const target of targets) {
                    const properties = getElementAttributes(target);
                    const { object, array } = properties;
                    if (typeof object !== "string" || !object.trim() || object === "pending" ||
                        typeof array !== "string" || !array.trim() || disabled(properties.isDb))
                        throw new Error("Delete requires an explicit array and existing object UUID.");
                    const scope = {};
                    for (const name of [...scopeAttributes, "storage", "database", "array", ...optionAttributes]) {
                        if (name === "isUpsert" || !Object.hasOwn(properties, name)) continue;
                        scope[name] = booleanAttributes.has(name) ? enabled(properties[name]) : properties[name];
                    }
                    const key = JSON.stringify(scope);
                    if (!groups.has(key)) groups.set(key, { ...scope, execute: "db.object.delete", object: [] });
                    const records = groups.get(key).object;
                    if (!records.some(record => record.uuid === object)) records.push({ uuid: object });
                }
                const result = [];
                for (const payload of groups.values()) {
                    const response = await window.CoCreate.db.execute(payload);
                    if (response?.success !== true)
                        return action.abort(response ?? { code: "delete-failed", message: "No database response." });
                    result.push(response);
                }
                action.end({ result });
            } catch (error) {
                action.abort({ code: "delete-failed", message: error.message, cause: error });
            }
        }
    }
]);
