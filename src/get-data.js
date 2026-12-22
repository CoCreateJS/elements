import { getData, dotNotationToObject, getValueFromObject, uuid, queryElements, emit } from "@cocreate/utils";
import Observer from "@cocreate/observer";
import Actions from "./actions.js";

import { SocketClient as Socket } from "@cocreate/socket";

const selector = "[data-prefix]";

async function resolvePrefix(element, prefix) {
    prefix ??= await element.getAttributeAsync("data-prefix");
    if (typeof prefix === "string" && prefix.trim().startsWith("[")) {
        prefix = JSON.parse(prefix);
    }
    return prefix ?? "";
}

async function fields(element, prefix, operation) {
    const attribute = prefix ? prefix + "-key" : "key";
    const query = operation === "get" && prefix ? "*" : "[" + attribute + "]";
    const targets = new Set([element, ...Array.from(element.elements || []),
        ...element.querySelectorAll(query)]);
    const selected = [];
    for (const field of targets) {
        const owner = field.closest(selector);
        if (await field.getAttributeAsync(operation + "-data") !== "false" &&
            (owner ? owner === element : field.form === element)) selected.push(field);
    }
    return selected;
}

function safePath(path) {
    return !!path && !/(?:^|[.\[\]])(?:__proto__|constructor|prototype)(?:$|[.\[\]])/.test(path);
}

function pathFor(name, key) {
    return key.startsWith("$data.") ? key.slice(6) : name ? name + "." + key : key;
}

async function readData(prefix) {
    const prefixes = await resolvePrefix(this, prefix);
    const flat = Object.create(null);
    for (const name of Array.isArray(prefixes) ? prefixes : [prefixes]) {
        const value = await getData({ elements: await fields(this, name, "get"),
            prefix: name, normalize: false });
        for (const [key, field] of Object.entries(value)) {
            const path = pathFor(name, key);
            if (!safePath(path)) continue;
            if (Object.hasOwn(flat, path) && !Object.is(flat[path], field))
                throw new Error("Conflicting data key: " + path);
            flat[path] = field;
        }
    }
    return dotNotationToObject(flat);
}

async function writeData(data, prefix) {
    if (!data || typeof data !== "object") return;
    const prefixes = await resolvePrefix(this, prefix);
    for (const name of Array.isArray(prefixes) ? prefixes : [prefixes]) {
        const attribute = name ? name + "-key" : "key";
        for (const field of await fields(this, name, "set")) {
            const key = await field.getAttributeAsync(attribute);
            if (!key || typeof field.setValue !== "function" || field.closest("[template]") ||
                await field.getAttributeAsync(name ? name + "-set-data" : "set-data") === "false") continue;
            const path = pathFor(name, key);
            if (!safePath(path)) continue;
            const value = key === "{}" ? (name ? data[name] : data) : getValueFromObject(data, path);
            if (value !== undefined) await field.setValue(value, { dataKey: name || undefined });
        }
    }
}

function actionPrefix(parameter) {
    if (parameter == null || !parameter.trim()) return undefined;
    let value = parameter.trim();
    if (value.startsWith("`") && value.endsWith("`")) value = value.slice(1, -1);
    const names = value.split(",").map(name => name.trim());
    return names.length === 1 ? names[0] : names;
}

async function dispatchData(action, dispatch) {
    const prefix = actionPrefix(action.params);
    const source = action.element.closest(selector);
    if (!source || typeof source.getData !== "function")
        throw new Error("No data-prefix source for " + action.name + ".");
    const data = await source.getData(prefix);
    if (typeof data.execute !== "string" || !data.execute)
        throw new Error(action.name + " requires an execute property.");
    data.uuid ??= uuid();
    const response = await dispatch(data);
    if (!response || response.uuid !== data.uuid)
        throw new Error("Response UUID did not match the request.");
    if (response.error || response.success === false)
        throw new Error(response.error?.message || response.error || "Request failed.");
    await source.setData(response, prefix);
    const destinations = queryElements({ element: action.element, prefix: action.name + "-" });
    for (const target of destinations) {
        if (target !== source && typeof target.setData === "function")
            await target.setData(response, prefix);
    }
    action.continue();
}

Actions.init([
    {
        name: "send",
        callback: action => dispatchData(action, data => Socket.send(data))
    },
    {
        name: "emit",
        callback: action => dispatchData(action, data =>
            emit(data.execute, { ...data, await: true }))
    }
]);

export function initialize(element) {
    if (element.hasAttribute("data-prefix")) {
        if (!element.getData) element.getData = readData;
        if (!element.setData) element.setData = writeData;
    } else {
        if (element.getData === readData) delete element.getData;
        if (element.setData === writeData) delete element.setData;
    }
}

Observer.init([
    {
        name: "dataPrefixAddedNodes",
        types: ["addedNodes"],
        selector,
        callback: ({ target }) => initialize(target)
    },
    {
        name: "dataPrefixAttributes",
        types: ["attributes"],
        attributeFilter: ["data-prefix"],
        callback: ({ target }) => initialize(target)
    }
]);

for (const element of document.querySelectorAll(selector)) initialize(element);
