// Draft: not imported by Elements until the filter contract is finalized.
import Observer from "@cocreate/observer";
import { queryElements } from "@cocreate/utils";

const stateKey = Symbol("filter");
const filterKeys = ["query", "key", "search", "sort", "group", "limit", "index"];

const attributes = [
    "filter", "filter-query", "filter-key", "filter-value",
    "filter-query-key", "filter-query-value", "filter-query-options",
    "filter-search", "filter-operator", "filter-case-sensitive",
    "filter-sort-key", "filter-sort-direction", "filter-on",
    "filter-limit", "filter-index", "filter-group", "filter-type",
    "filter-value-type"
];
export const selector = attributes.map(attribute => "[" + attribute + "]").join(", ");

function report(error) {
    console.error("[CoCreateElements filter]", error);
}

function getState(element) {
    return element[stateKey] ??= {};
}

function attach(element) {
    const state = getState(element);
    const targets = new Set(element.hasAttribute("filter-query")
        ? queryElements({ element, prefix: "filter-" })
        : []);

    for (const target of state.targets || []) {
        if (!targets.has(target)) target.filters?.delete(element);
    }
    for (const target of targets) {
        target.filters ??= new Set();
        target.filters.add(element);
    }

    const affected = new Set([...(state.targets || []), ...targets]);
    state.targets = targets;
    return affected;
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

export function getFilter(element) {
    const filter = mergeFilter({}, element[stateKey]?.filter);
    for (const control of element.filters || []) {
        mergeFilter(filter, control[stateKey]?.filter);
    }
    return filter;
}

function notify(targets) {
    for (const target of targets) {
        if (target.isConnected) target.setFilter?.(getFilter(target));
    }
}

export async function updateFilter(element) {
    const state = getState(element);
    const filter = await resolveFilter(element);
    if (element[stateKey] !== state || !element.isConnected) return;
    state.filter = filter;
    notify(element.hasAttribute("filter-query") ? state.targets || [] : [element]);
}

export async function initialize(element) {
    // Associate synchronously so asynchronous value resolution cannot
    // determine registration order.
    const affected = attach(element);
    const state = getState(element);
    const filter = await resolveFilter(element);
    if (element[stateKey] !== state || !element.isConnected) return;
    state.filter = filter;
    if (!element.hasAttribute("filter-query")) affected.add(element);
    notify(affected);
}

export function remove(element) {
    const state = element[stateKey];
    for (const target of state?.targets || []) {
        target.filters?.delete(element);
    }
    delete element[stateKey];
    notify(state?.targets || []);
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
                if (target[stateKey]) remove(target);
                return;
            }
            if (!target[stateKey] || attributeName === "filter-query")
                initialize(target).catch(report);
            else updateFilter(target).catch(report);
        }
    },
    {
        name: "filterRemovedNodes",
        types: ["removedNodes"],
        selector,
        callback: ({ target }) => {
            if (!target.isConnected) remove(target);
        }
    }
]);

for (const element of document.querySelectorAll(selector))
    initialize(element).catch(report);

// Interaction handlers, late target discovery, target removal and async
// update sequencing remain deferred until the draft is reviewed.
