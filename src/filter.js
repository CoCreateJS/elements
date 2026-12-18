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
    const previous = element.filtered || new Set();
    const targets = new Set(element.hasAttribute("filter-query")
        ? queryElements({ element, prefix: "filter-" })
        : [element]);

    for (const target of previous) {
        if (!targets.has(target)) target.filters?.delete(element);
    }
    for (const target of targets) {
        target.filters ??= new Set();
        target.filters.add(element);
    }

    const affected = new Set([...previous, ...targets]);
    element.filtered = targets;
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
    const filter = {};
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
    notify(element.filtered || []);
}

export async function initialize(element) {
    // Associate synchronously so asynchronous value resolution cannot
    // determine registration order.
    const affected = attach(element);
    const state = getState(element);
    const filter = await resolveFilter(element);
    if (element[stateKey] !== state || !element.isConnected) return;
    state.filter = filter;
    notify(affected);
}

// Removing filter attributes releases outgoing contributions only;
// the connected element may still receive external filters.
function detach(element) {
    const affected = new Set(element.filtered);
    for (const target of affected) target.filters?.delete(element);
    delete element.filtered;
    delete element[stateKey];
    notify(affected);
}

export function remove(element) {
    const affected = new Set(element.filtered);
    for (const target of element.filtered || []) {
        target.filters?.delete(element);
    }
    for (const control of element.filters || []) {
        control.filtered?.delete(element);
    }
    delete element.filtered;
    delete element.filters;
    delete element[stateKey];
    notify(affected);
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
                if (target[stateKey]) detach(target);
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
        callback: ({ target }) => {
            if (!target.isConnected && (target.filtered || target.filters || target[stateKey])) remove(target);
        }
    }
]);

for (const element of document.querySelectorAll(selector))
    initialize(element).catch(report);

// Interaction handlers, late target discovery and async
// update sequencing remain deferred until the draft is reviewed.
