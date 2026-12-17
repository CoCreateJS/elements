import { getData, setData } from "@cocreate/utils";
import Observer from "@cocreate/observer";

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
    prefix = resolvePrefix(this, prefix);
    if (!Array.isArray(prefix))
        return getData({ form: this, prefix: keyPrefix(prefix) });

    const data = Object.create(null);
    for (const name of prefix)
        data[name] = await getData({ form: this, prefix: keyPrefix(name) });
    return data;
}

async function writeData(data, prefix) {
    prefix = resolvePrefix(this, prefix);
    if (!Array.isArray(prefix))
        return setData({ form: this, data, prefix: keyPrefix(prefix) });

    for (const name of prefix) {
        const resolved = keyPrefix(name);
        if (data && Object.hasOwn(data, name))
            await setData({ form: this, data: data[name], prefix: resolved });
    }
}

export function initialize(element) {
    if (element.hasAttribute("data-key")) {
        if (!element.getData) element.getData = readData;
        if (!element.setData) element.setData = writeData;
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
