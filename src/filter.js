// Declarative filter contributions and target associations.
import Observer from "@cocreate/observer";
import { queryElements, dotNotationToObject } from "@cocreate/utils";

const filterKeys = ["query", "key", "search", "sort", "group", "limit", "index"];

const attributes = [
    "filter", "filter-query", "filter-key", "filter-value",
    "filter-query-key", "filter-query-value", "filter-query-options",
    "filter-search", "filter-operator", "filter-case-sensitive",
    "filter-sort-key", "filter-sort-direction",
    "filter-limit", "filter-index", "filter-group-key", "filter-group-limit", "filter-type",
    "filter-value-type"
];
export const selector = [
    "filter", "filter-key", "filter-query-key", "filter-search",
    "filter-sort-key", "filter-group-key", "filter-limit", "filter-index"
].map(attribute => "[" + attribute + "]").join(", ");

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

function hasValue(value) {
    return value !== undefined && value !== null && value !== "" &&
        (!Array.isArray(value) || value.length > 0);
}

function flatten(value, path, contribution) {
    if (value && typeof value === "object" && !Array.isArray(value) &&
        Object.keys(value).length) {
        for (const key of Object.keys(value))
            flatten(value[key], path + "." + key, contribution);
    } else contribution[path] = value;
}

async function resolveFilter(element) {
    const contribution = Object.create(null);
    const json = element.getAttribute("filter");
    if (json) {
        const filter = JSON.parse(json);
        for (const key of filterKeys) {
            if (!Object.hasOwn(filter, key)) continue;
            if (["sort", "search", "group"].includes(key))
                contribution[key + "[]"] = filter[key];
            else if (key === "query" || key === "key")
                flatten(filter[key], key, contribution);
            else contribution[key] = filter[key];
        }
    }

    let pendingValue;
    const getValue = () => pendingValue ??= Promise.resolve(element.getValue());
    const attribute = name => element.getAttribute(name);
    const queryKey = attribute("filter-query-key");
    if (queryKey) {
        const value = attribute("filter-query-value") ?? await getValue();
        if (hasValue(value)) {
            contribution["query." + queryKey] = value;
            const options = attribute("filter-query-options");
            if (options && queryKey.endsWith(".$regex"))
                contribution["query." + queryKey.replace(/\$regex$/, "$options")] = options;
        }
    }

    const key = attribute("filter-key");
    if (key) {
        const value = attribute("filter-value") ?? await getValue();
        const number = value === "true" ? 1 : value === "false" ? 0 : Number(value);
        contribution["key." + key] = Number.isNaN(number) ? 1 : number;
    }

    const append = (key, value) => {
        const path = key + "[]";
        const previous = contribution[path];
        contribution[path] = previous === undefined ? [value] : [...(Array.isArray(previous) ? previous : [previous]), value];
    };

    if (element.hasAttribute("filter-search")) {
        const value = await getValue();
        if (hasValue(value)) append("search", {
            value,
            operator: attribute("filter-operator") || "or",
            caseSensitive: attribute("filter-case-sensitive") === "true"
        });
    }

    const sortKey = attribute("filter-sort-key");
    const direction = attribute("filter-sort-direction");
    if (sortKey && direction) append("sort", { key: sortKey, direction });

    const groupKey = attribute("filter-group-key");
    if (groupKey) {
        const limit = Number(attribute("filter-group-limit") ?? 1);
        if (Number.isSafeInteger(limit) && limit >= 0)
            append("group", { key: groupKey, limit });
    }

    for (const key of ["limit", "index"]) {
        const attributeValue = attribute("filter-" + key);
        if (attributeValue !== null) {
            const value = key === "limit" && attributeValue === "" ? await getValue() : attributeValue;
            if (!hasValue(value)) continue;
            const number = Number(value);
            if (Number.isSafeInteger(number) && number >= 0)
                contribution[key] = number;
        }
    }
    return contribution;
}

export function getFilters() {
    for (const element of document.querySelectorAll("[filter-query]")) {
        if (element.matches(selector)) attach(element);
    }
}

function handleInput(event) {
    if (event.detail?.skip || event.skip || event.target !== event.currentTarget) return;
    updateFilter(event.currentTarget).catch(report);
}

function initializeInput(element) {
    const requiresValue =
        element.hasAttribute("filter-search") ||
        element.getAttribute("filter-limit") === "" ||
        (element.hasAttribute("filter-query-key") &&
            !element.hasAttribute("filter-query-value")) ||
        (element.hasAttribute("filter-key") &&
            !element.hasAttribute("filter-value"));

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
        target.filter.set(element);
}

export async function initialize(element) {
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
        selector,
        callback: ({ target }) => initialize(target).catch(report)
    },
    {
        name: "filterAttributes",
        types: ["attributes"],
        attributeFilter: [...attributes, "value"],
        callback: ({ target, attributeName }) => {
            if (!target.matches(selector)) {
                if (target.filter) detach(target);
                return;
            }
            if (!target.filter || !target.filter.targets.size || attributeName === "filter-query")
                initialize(target).catch(report);
            else {
                initializeInput(target);
                updateFilter(target).catch(report);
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

for (const element of document.querySelectorAll(selector))
    initialize(element).catch(report);

// Pagination metadata integration remains pending.
