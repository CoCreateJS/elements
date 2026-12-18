// Draft: not imported by Elements until the filter contract is finalized.
import Observer from "@cocreate/observer";
import { queryElements } from "@cocreate/utils";

const filterKeys = ["query", "key", "search", "sort", "group", "limit", "index"];

const attributes = [
    "filter", "filter-query", "filter-key", "filter-value",
    "filter-query-key", "filter-query-value", "filter-query-options",
    "filter-search", "filter-operator", "filter-case-sensitive",
    "filter-sort-key", "filter-sort-direction", "filter-on",
    "filter-limit", "filter-index", "filter-group-key", "filter-group-limit", "filter-type",
    "filter-value-type"
];
export const selector = [
    "filter", "filter-key", "filter-query-key", "filter-search",
    "filter-sort-key", "filter-group-key", "filter-limit", "filter-index", "filter-on"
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
            mergeFilter(filter, control.filter?.value);
        return filter;
    }

    read() {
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

function mergeFilter(target, source = {}) {
    // Draft: property-specific composition (nested queries, search, sort,
    // grouping and projections) will be refined against the DB contract.
    for (const key of filterKeys) {
        if (source[key] !== undefined) target[key] = source[key];
    }
    return target;
}

async function resolveFilter(element) {
    // Draft: individual filter attributes and component values are next.
    const value = element.getAttribute("filter");
    return value ? mergeFilter({}, JSON.parse(value)) : {};
}

export function getFilters() {
    for (const element of document.querySelectorAll("[filter-query]")) {
        if (element.matches(selector)) attach(element);
    }
}

export function getFilter(element) {
    return element.filter?.get() || {};
}

function handleInput(event) {
    if (event.detail?.skip || event.skip || event.target !== event.currentTarget) return;
    updateFilter(event.currentTarget).catch(report);
}

function initializeInput(element) {
    const requiresValue =
        element.hasAttribute("filter-search") ||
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

export function loadMore(element) {
    return element.setFilter?.({ ...getFilter(element), loadMore: true });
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

// Attribute resolution, discovery integration, pagination metadata,
// and Awareness integration remain deferred until the draft is reviewed.
