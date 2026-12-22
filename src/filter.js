// Declarative filter contributions and target associations.
import Observer from "@cocreate/observer";
import { queryElements, dotNotationToObject, getData } from "@cocreate/utils";

export function hasFilter(element) {
    if (element.hasAttribute("filter") || element.hasAttribute("filter-key")) return true;
    for (const attribute of element.attributes || []) {
        if (attribute.name.startsWith("filter.") && attribute.name.length > 7) return true;
    }
    return false;
}

function report(error) {
    console.error("[CoCreateElements filter]", error);
}

export class Filter {
    constructor(element) {
        this.element = element;
        this.elements = new Set();
        this.targets = new Set();
        this.value = {};
        this.index = 0;
        this.count = undefined;
        this.generation = 0;
    }

    set(control) {
        if (this.elements.has(control)) return;
        this.elements.add(control);
        getState(control).targets.add(this.element);
        this.read();
    }

    delete(control) {
        if (!this.elements.delete(control)) return;
        control.filter?.targets.delete(this.element);
        this.read();
    }

    get() {
        const filter = {};
        for (const control of this.elements)
            dotNotationToObject(structuredClone(control.filter.value), filter);
        filter.index = this.index;
        return filter;
    }

    read() {
        this.index = 0;
        this.count = undefined;
        this.generation++;
        if (this.element.isConnected && this.element.filter === this)
            this.element.read?.()?.catch(report);
    }
}

function getState(element) {
    return element.filter ??= new Filter(element);
}

function attach(element) {
    const state = getState(element);
    const targets = new Set(element.hasAttribute("filter-query")
        ? queryElements({ element, prefix: "filter-" })
        : [element]);

    for (const target of state.targets) {
        if (!targets.has(target)) target.filter?.delete(element);
    }
    for (const target of targets) {
        if (!state.targets.has(target)) getState(target).set(element);
    }
}

async function resolveFilter(element) {
    const data = await getData({
        elements: [element],
        prefix: "filter",
        normalize: true
    });
    const key = await element.getAttributeAsync("filter-key");
    if (key && element.hasAttribute("filter-value") &&
        await element.getAttributeAsync("filter-get-data") !== "false" &&
        await element.getAttributeAsync("get-data") !== "false" &&
        !element.closest?.("[template]") &&
        !/(?:^|[.\[\]])(?:__proto__|constructor|prototype)(?:$|[.\[\]])/.test(key)) {
        dotNotationToObject({ [key]: await element.getAttributeAsync("filter-value") }, data);
    }
    const contribution = Object.create(null);

    function collect(value, path) {
        if (value && typeof value === "object" && !Array.isArray(value) &&
            Object.keys(value).length) {
            for (const key of Object.keys(value))
                collect(value[key], path ? path + "." + key : key);
        } else if (path) {
            contribution[path] = value;
        }
    }

    for (const [key, value] of Object.entries(data)) {
        if (["sort", "search", "group"].includes(key) && Array.isArray(value)) {
            contribution[key + "[]"] = value;
        } else if (key === "limit") {
            const number = Number(value);
            if (value !== "" && value !== null && Number.isSafeInteger(number) && number >= 0)
                contribution.limit = number;
        } else {
            collect(value, key);
        }
    }
    return contribution;
}

export function getFilters() {
    for (const element of document.querySelectorAll("[filter-query]")) {
        if (hasFilter(element)) attach(element);
    }
}

function handleInput(event) {
    if (event.detail?.skip || event.skip || event.target !== event.currentTarget) return;
    updateFilter(event.currentTarget).catch(report);
}

function initializeInput(element) {
    const requiresValue = element.hasAttribute("filter-key") && !element.hasAttribute("filter-value");

    if (requiresValue)
        element.addEventListener("input", handleInput);
    else
        element.removeEventListener("input", handleInput);
}

async function updateFilter(element) {
    const state = getState(element);
    const revision = state.revision = (state.revision || 0) + 1;
    const value = await resolveFilter(element);
    if (element.filter !== state || state.revision !== revision || !element.isConnected) return;
    state.value = value;
    for (const target of state.targets)
        target.filter.read();
}

export async function initialize(element) {
    const state = getState(element);
    if (state.initialized) {
        attach(element);
        return;
    }
    state.initialized = true;
    // Preserve registration order before asynchronous value resolution.
    initializeInput(element);
    attach(element);
    await updateFilter(element);
}

// Removing filter attributes releases outgoing contributions only.
function detach(element) {
    element.removeEventListener("input", handleInput);
    const state = element.filter;
    if (!state) return;
    state.initialized = false;
    state.revision = (state.revision || 0) + 1;
    for (const target of state.targets) target.filter?.delete(element);
    state.value = {};
}

export function remove(element) {
    const state = element.filter;
    if (!state) return;
    detach(element);
    for (const control of state.elements) state.delete(control);
    delete element.filter;
}

Observer.init([
    {
        name: "filterAddedNodes",
        types: ["addedNodes"],
        callback: ({ target }) => {
            if (target.hasAttribute && hasFilter(target)) initialize(target).catch(report);
        }
    },
    {
        name: "filterAttributes",
        types: ["attributes"],
        callback: ({ target, attributeName }) => {
            if (attributeName !== "filter" && attributeName !== "filter-key" &&
                attributeName !== "filter-value" && attributeName !== "filter-query" &&
                attributeName !== "filter-get-data" && attributeName !== "get-data" &&
                attributeName !== "value" && !attributeName.startsWith("filter.")) return;
            if (attributeName === "value" && !target.filter?.initialized) return;
            if (!hasFilter(target)) {
                if (target.filter) detach(target);
                return;
            }
            if (!target.filter?.initialized)
                initialize(target).catch(report);
            else {
                initializeInput(target);
                if (attributeName === "filter-query") attach(target);
                else updateFilter(target).catch(report);
            }
        }
    },
    {
        name: "filterRemovedNodes",
        types: ["removedNodes"],
        callback: ({ target }) => {
            if (!target.isConnected && target.filter) remove(target);
        }
    }
]);

for (const element of document.querySelectorAll("*")) {
    if (hasFilter(element)) initialize(element).catch(report);
}

