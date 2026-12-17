import { getData, setData } from "@cocreate/utils";
import Observer from "@cocreate/observer";
import Actions from "@cocreate/actions";

const selector = "[data-key]";

function resolvePrefix(element, prefix) {
    prefix ??= element.getAttribute("data-key");
    if (typeof prefix === "string" && prefix.trim().startsWith("[")) {
        prefix = JSON.parse(prefix);
    }
    return prefix ?? "";
}

function keyPrefix(prefix) {
    if (typeof prefix !== "string") throw new TypeError("Data prefix must be a string.");
    return prefix ? prefix + "-" : "";
}

async function readData(prefix) {
    const prefixes = resolvePrefix(this, prefix);
    const data = Object.create(null);
    for (const name of Array.isArray(prefixes) ? prefixes : [prefixes]) {
        const value = await getData({ form: this, prefix: keyPrefix(name) });
        if (name) data[name] = value;
        else Object.assign(data, value);
    }
    return data;
}

async function writeData(data, prefix) {
    if (!data || typeof data !== "object") return;
    const prefixes = resolvePrefix(this, prefix);
    for (const name of Array.isArray(prefixes) ? prefixes : [prefixes]) {
        const prefix = keyPrefix(name);
        if (name && !Object.hasOwn(data, name)) continue;
        await setData({ form: this, prefix, data: name ? data[name] : data });
    }
}

// TODO: Define how collected data is passed to a declarative destination or
// subsequent operation. For now the action only collects data and stops.
function registerActions(element) {
    const prefix = resolvePrefix(element);
    for (const name of Array.isArray(prefix) ? prefix : [prefix]) {
        if (typeof name !== "string" || !name) continue;
        Actions.init({
            name,
            callback: async action => {
                let target = action.element.closest(selector);
                while (target) {
                    const prefixes = resolvePrefix(target);
                    if ((Array.isArray(prefixes) ? prefixes : [prefixes]).includes(name)) {
                        await target.getData(name);
                        return;
                    }
                    target = target.parentElement?.closest(selector);
                }
            }
        });
    }
}

export function initialize(element) {
    if (element.hasAttribute("data-key")) {
        if (!element.getData) element.getData = readData;
        if (!element.setData) element.setData = writeData;
        registerActions(element);
    } else {
        if (element.getData === readData) delete element.getData;
        if (element.setData === writeData) delete element.setData;
    }
}

Observer.init([
    {
        name: "dataKeyAddedNodes",
        types: ["addedNodes"],
        selector,
        callback: ({ target }) => initialize(target)
    },
    {
        name: "dataKeyAttributes",
        types: ["attributes"],
        attributeFilter: ["data-key"],
        callback: ({ target }) => initialize(target)
    }
]);

for (const element of document.querySelectorAll(selector)) initialize(element);
