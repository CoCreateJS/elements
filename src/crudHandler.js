import {
    queryElements,
    getAttributeNames,
    checkValue
} from "@cocreate/utils";
import Actions from "@cocreate/actions";

import { elements, keys, debounce } from "./mapRegistry.js";
import { setData, setDataType } from "./setDataHandler.js";

/**
 * Reads data for one or more elements based on their dataKey scope.
 * 
 * @param {Element|Element[]} element - Element(s) to read data for
 * @param {Object} [data] - CRUD payload override
 * @param {Object} [dataKey] - Data key reference
 */
export async function read(element, data, dataKey) {
    if (!dataKey) dataKey = { string: elements.get(element) };
    if (!data) {
        let existingData = keys.get(dataKey.string);
        if (existingData && existingData.dataKey && existingData.dataKey.object)
            data = { ...existingData.dataKey.object };
    }

    if (!dataKey || !data?.type) {
        return;
    }
    if (!data.filter && !data[data.type]) {
        return;
    }

    if (!(element instanceof HTMLCollection) && !Array.isArray(element))
        element = [element];

    let delay = debounce.get(dataKey.string);
    if (!delay) debounce.set(dataKey.string, (delay = {}));

    if (!delay.elements) delay.elements = new Map();

    for (let el of element) {
        const isRead = el.getAttribute("read");
        if (
            isRead !== "false" &&
            !el.hasRead &&
            (!data.filter || (data.filter && data.filter.isFilter !== false))
        ) {
            el.hasRead = true;
            delay.elements.set(el, true);
        }
    }

    if (!delay.elements.size) return;

    clearTimeout(delay.timer);
    delay.timer = setTimeout(function () {
        // Detach this batch before sending so reads queued while the request is
        // in flight cannot mutate (or later delete) the same element map.
        const els = Array.from(delay.elements?.keys() || []);
        if (debounce.get(dataKey.string) === delay)
            debounce.delete(dataKey.string);
        clearTimeout(delay.timer);
        delete delay.elements;
        delete delay.timer;

        if (!els.length) return;

        if (!data.filter && data.type === "object") {
            if (!data.object) {
                return;
            }
            else if (typeof data.object === "string")
                data.object = { _id: data.object };
            else if (Array.isArray(data.object)) {
                if (data.object.length)
                    data.object = { _id: data.object[0]._id };
            } else if (!data.object._id.match(/^[0-9a-fA-F]{24}$/)) {
                return;
            }
        }

        data.execute = "db." + data.type + ".read";

        window.CoCreate.db.execute(data).then(async (responseData) => {
            if (responseData) {
                await setData(els, responseData);
            }
        });
    }, 500);
}

/**
 * Persists modifications for a single element or a form container to the database.
 * 
 * @param {Element} element - Input element or FORM instance
 * @param {Object} [action] - Action metadata object
 * @returns {Promise<Object[]>}
 */
export async function save(element, action) {
    if (!element) return;
    let data, value, form;
    let upsert = element.getAttribute("upsert");
    if (upsert && upsert !== "false") upsert = true;

    if (element.tagName === "FORM") {
        data = await element.getData();
    } else {
        let isSave = element.getAttribute("save");
        if (isSave === "false") return;
        if (action) {
            form = element.closest("form");
            if (form) {
                return save(form);
            }
        }

        let dataKey = elements.get(element);
        data = { ...keys.get(dataKey).dataKey.object };

        value = await element.getValue();
        let key = element.getAttribute("key");
        if (data.type === "object" && !data.object) {
            if (key == "{}") {
                if (Array.isArray(value)) {
                    data[data.type] = value.map((v) => ({ ...v }));
                } else
                    data[data.type] = value;
            } else {
                data[data.type] = { [key]: value };
            }
        }
        else if (typeof data[data.type] === "string")
            if (key == "{}")
                data[data.type] = { _id: data[data.type], ...value };
            else data[data.type] = { _id: data[data.type], [key]: value };
        else if (typeof data[data.type] === "object")
            if (key == "{}") data[data.type] = { ...data[data.type], ...value };
            else data[data.type][key] = value;

        if (/\.([0-9]*)/g.test(data.key)) {
            let splice = element.getAttribute("splice");
            let slice = element.getAttribute("slice");
            let update = element.getAttribute("update");

            if (splice || splice === "") {
                data[data.type][key] = { $splice: value };
            } else if (slice) {
                data[data.type][key] = "$delete";
            } else if (update) {
                value = data.key.replace(/\[.*?\]/, "[" + value + "]");
                data.updateKey[key] = value;
                data[data.type][key] = { $update: value };
            }
        }

        data = [data];
    }

    let responseDataList = [];
    for (let i = 0; i < data.length; i++) {
        if (data[i].type === "object") {
            let hasId = false;

            if (typeof data[i].object === "string") {
                hasId = !!data[i]._id || !!data[i].object;
            } else if (Array.isArray(data[i].object)) {
                hasId = !!data[i].object[0]?._id;
            } else if (typeof data[i].object === "object" && data[i].object !== null) {
                hasId = !!data[i].object?._id;
            }

            if (!data[i].object || !hasId) {
                data[i].execute = "db.object.create";
            } else {
                data[i].execute = "db.object.update";
                if (upsert) data[i].upsert = true;
            }
        }

        if (data[i].isUpsert) {
            data[i].upsert = true;
            delete data[i].isUpsert;
        }

        if (data[i].execute && data[i].execute.endsWith(".create")) {
            element.setAttribute(data[i].type, "pending");
        } else if (
            data[i].execute &&
            data[i].execute.endsWith(".update") &&
            data[i].type == "object" &&
            typeof value == "string" &&
            window.CoCreate?.crdt
        ) {
            return window.CoCreate.crdt.replaceText({
                array: data[i].array,
                key: data[i].key,
                object: data[i].object._id,
                value,
                realtime: true,
                commit: true
            });
        }

        data[i] = await window.CoCreate.db.execute(data[i]);
        const errors = data[i]?.error;
        if (!data[i] || (Array.isArray(errors) ? errors.length > 0 : !!errors)) {
            const message = Array.isArray(errors)
                ? errors.map((error) => error.message || String(error)).join("; ")
                : errors?.message || String(errors || "Save failed");
            throw new Error(message);
        }

        responseDataList.push(data[i]);

        if (
            data[i] &&
            (data[i].execute.endsWith(".create") || data[i].execute.endsWith(".update"))
        ) {
            await setDataType(element, data[i], action);
        } else if (data[i]) {
            if (action) {
                action.element.dispatchEvent(
                    new CustomEvent("saved", {
                        detail: data
                    })
                );
            } else {
                document.dispatchEvent(
                    new CustomEvent("saved", {
                        detail: data
                    })
                );
            }
        }
    }

    return responseDataList;
}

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
                for (const target of targets)
                    result.push(await target.save());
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
                const result = [];
                for (const target of targets)
                    result.push(await target.delete());
                action.end({ result });
            } catch (error) {
                action.abort({ code: "delete-failed", message: error.message, cause: error });
            }
        }
    }
]);

export default { read, save };
