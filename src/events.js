import { on, once, off } from "@cocreate/events/core";
import { queryElements } from "@cocreate/utils";
import Observer from "@cocreate/observer";
import Actions from "@cocreate/actions";

Actions.init({
    name: "on",
    callback: action => {
        const event = action.params?.trim();
        if (!event) throw new Error("On requires an event name.");
        once(event, () => {
            action.continue();
        });
    }
});

const selector = "[on], [once]";
const stateKey = Symbol("eventSubscriptions");

async function deliver(element, data) {
    if (!element.isConnected) return;
    if (typeof element.renderData === "function")
        await element.renderData(data);
    else if (typeof element.setData === "function")
        await element.setData(data);
    else if (typeof element.setValue === "function")
        await element.setValue(data);
}

function remove(element) {
    for (const entry of Object.values(element[stateKey] || {}))
        off(entry.event, entry.callback);
    delete element[stateKey];
}

function initialize(element) {
    if (!element.isConnected) return remove(element);
    const state = element[stateKey] ??= Object.create(null);
    for (const mode of ["on", "once"]) {
        // Preserve the event expression for the shared Events evaluator.
        const event = element.attributes.getNamedItem(mode)?.value.trim();
        const previous = state[mode];
        if (previous?.event === event) continue;
        if (previous) {
            off(previous.event, previous.callback);
            delete state[mode];
        }
        if (!event) continue;
        const entry = { event, callback: async data => {
            if (!element.isConnected || element[stateKey]?.[mode] !== entry) return;
            const targets = element.hasAttribute(mode + "-query")
                ? queryElements({ element, prefix: mode + "-" })
                : [element];
            for (const target of targets) await deliver(target, data);
        }};
        state[mode] = entry;
        (mode === "once" ? once : on)(event, entry.callback);
    }
    if (!Object.keys(state).length) delete element[stateKey];
}

function visit(root, callback) {
    if (root.matches?.(selector) || root[stateKey]) callback(root);
    root.querySelectorAll?.(selector).forEach(callback);
}

Observer.init([
    {
        name: "elementsEventsAdded",
        types: ["addedNodes"],
        selector,
        callback: ({ target }) => visit(target, initialize)
    },
    {
        name: "elementsEventsAttributes",
        types: ["attributes"],
        attributeFilter: ["on", "once"],
        callback: ({ target }) => initialize(target)
    },
    {
        name: "elementsEventsRemoved",
        types: ["removedNodes"],
        selector,
        callback: ({ target }) => visit(target, element => {
            if (!element.isConnected) remove(element);
        })
    }
]);

document.querySelectorAll(selector).forEach(initialize);
