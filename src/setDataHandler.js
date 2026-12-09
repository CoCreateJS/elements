import {
    dotNotationToObject,
    createUpdate,
    getAttributes,
    checkValue,
    getValueFromObject
} from "@cocreate/utils";
import filter from "@cocreate/filter";
import { elements, forms, keys } from "./mapRegistry.js";
import { getDataElements } from "./getDataHandler.js";

const isUpdateChanges = record => record && (Object.hasOwn(record, '$set') || Object.hasOwn(record, '$unset'));
const recordChanges = record => ({ _id: record._id, ...(record.$set ? { $set: record.$set } : {}), ...(record.$unset ? { $unset: record.$unset } : {}) });
const mergeRecord = (record, current) => isUpdateChanges(record)
    ? createUpdate(structuredClone(current), recordChanges(record))
    : dotNotationToObject(record, current);

// A missing field in an update patch means untouched, rather than empty.
function changedKey(record, key) {
    const path = key.replace(/\[(\d+)\]/g, '.$1').replace(/\.\$length$/, '');
    return [...Object.keys(record.$set ?? {}), ...Object.keys(record.$unset ?? {})]
        .some(changed => changed === path || changed.startsWith(path + '.') || path.startsWith(changed + '.'));
}

/** Apply a CRUD change to the reactive data owned by each queried template. */
async function updateRenderQuery(source, data, type) {
    const operation = data?.execute?.split(".").at(-1);
    if (!type || !["create", "update", "delete"].includes(operation)) return;

    const templates = (source.queryElements?.({ prefix: "render" }) ?? [])
        .filter(template => typeof template.render === "function");
    if (!templates.length) return;
    const primaryKey = type === "object" ? "_id" : "name";
    const records = Array.isArray(data[type]) ? data[type] : data[type] ? [data[type]] : [];

    const ids = new Set(records.map(record => record?.[primaryKey]).filter(id => id != null));
    if (!ids.size) return;

    if (operation === "delete") {
        for (const { render } of templates) {
            const collection = render.data?.[type];
            if (Array.isArray(collection)) {
                for (let index = collection.length - 1; index >= 0; index--) {
                    if (ids.has(collection[index]?.[primaryKey])) collection.splice(index, 1);
                }
            }
            if (render.ready) await render.ready;
        }
        return;
    }

    // A create/update can arrive before the templates receive their first
    // read. Initialize missing envelopes so the local query can supply them.
    for (const { render } of templates) {
        if (!Array.isArray(render.data?.[type])) {
            await render({ ...data, [type]: [] });
            if (render.ready) await render.ready;
        }
    }

    // Refresh the source filter without losing its live pagination cursor.
    const cachedIndex = filter.filters.get(source)?.index;
    const sourceFilter = typeof source.getFilter === "function" ? await source.getFilter() : undefined;
    const cachedFilter = filter.filters.get(source);
    if (cachedFilter && cachedIndex !== undefined) cachedFilter.index = cachedIndex;

    // Templates can have different loaded lengths. Reuse queries for equal windows.
    const queries = new Map();
    for (const { render } of templates) {
        const collection = render.data?.[type];
        if (!Array.isArray(collection)) continue;

        const queryFilter = { ...(sourceFilter ?? render.data?.filter ?? data.filter ?? {}) };
        queryFilter.index = Number.parseInt(source.getAttribute("filter-index"), 10) || 0;
        if (collection.length) queryFilter.limit = collection.length;
        delete queryFilter.loadMore;
        delete queryFilter.overwrite;
        if (queryFilter.isFilter === false) delete queryFilter.isFilter;

        const queryKey = JSON.stringify(queryFilter);
        if (!queries.has(queryKey)) {
            queries.set(queryKey, window.CoCreate.db.execute({
                ...data,
                execute: `db.${type}.read`,
                [type]: [],
                filter: queryFilter
            }, { localOnly: true }));
        }
        const response = await queries.get(queryKey);
        if (response?.success === false || !Array.isArray(response?.[type])) continue;
        const results = response[type];
        const matches = new Set(results.map(record => record?.[primaryKey]));

        // Remove only affected records that no longer match.
        for (let index = collection.length - 1; index >= 0; index--) {
            const id = collection[index]?.[primaryKey];
            if (ids.has(id) && !matches.has(id)) collection.splice(index, 1);
        }

        // Process matching changes in query order. Unaffected records retain
        // their references and relative order, including previously loaded pages.
        for (let index = 0; index < results.length; index++) {
            const record = results[index];
            const id = record?.[primaryKey];
            if (!ids.has(id)) continue;

            const current = collection.findIndex(item => item?.[primaryKey] === id);
            if (current !== -1) collection.splice(current, 1);

            // Prefer a neighboring query record already in the active view.
            // This also handles a query whose index is relative to a page.
            let position = -1;
            for (let next = index + 1; next < results.length; next++) {
                position = collection.findIndex(item => item?.[primaryKey] === results[next]?.[primaryKey]);
                if (position !== -1) break;
            }
            if (position === -1) {
                for (let previous = index - 1; previous >= 0; previous--) {
                    const neighbor = collection.findIndex(item => item?.[primaryKey] === results[previous]?.[primaryKey]);
                    if (neighbor !== -1) {
                        position = neighbor + 1;
                        break;
                    }
                }
            }
            collection.splice(position === -1 ? Math.min(index, collection.length) : position, 0, record);
        }
    }
    await Promise.all(templates.map(({ render }) => render.ready));
}

export async function setDataType(element, data, action) {
    // TODO: if an array name is updated, the attibute array="" needs to be updated.

    if (!data) return;

    const dataElements = new Set(getDataElements(data));

    let form;
    if (element.tagName === "FORM") {
        form = element;
    } else if (element.parentElement) {
        form = element.parentElement.closest("form");
    }

    if (!form) {
        dataElements.add(element);
        if (data.type === "object") {
            if (data.object?.[0]?._id) {
                element.setAttribute("object", data.object[0]._id);
            }
        } else {
            element.setAttribute(data.type, data[data.type].name);
        }
    } else {
        let formObject = forms.get(form);
        const fieldsets = form.querySelectorAll('fieldset[object="pending"]');
        for (const scope of [...fieldsets, form]) {
            if (scope.getAttribute("object") === "pending") {
                const object = data.object?.[0];
                if (scope.hasAttribute("array")) {
                    const arrays = scope.getAttribute("array").split(",");
                    const objectArrays = Array.isArray(object?.$array)
                        ? object.$array
                        : [object?.$array];
                    if (object?._id && arrays.some((array) => {
                        const name = array.trim();
                        return name !== "" && objectArrays.includes(name);
                    })) {
                        scope.setAttribute("object", object._id);
                    }
                } else if (object?._id) {
                    scope.setAttribute("object", object._id);
                }
            }
        }

        const typeElements = formObject?.types?.get(data.type);

        for (let [el, elData] of typeElements?.entries() || []) {
            dataElements.add(el);
            if (data.type === "object") {
                if (!elData.object || elData.object === "pending") {
                    elData.object = data.object[0]._id;
                    el.setAttribute("object", data.object[0]._id);
                }
            } else if (!elData[data.type]) {
                elData[data.type] = data[data.type].name;
                el.setAttribute(data.type, data[data.type].name);
            }
        }
    }

    if (dataElements.size) await setData(Array.from(dataElements), data);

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

export async function setData(element, data) {
    if (!element) {
        element = getDataElements(data);
        if (!element.length) return;
    }
    if (!(element instanceof HTMLCollection) && !Array.isArray(element))
        element = [element];

    let type = data.type;
    if (!type && data.execute) {
        type = data.execute.split(".")[1];
    } else if (type == "key") type = "object";

    for (let el of element) {
        // Keep SSR content for this element without skipping its batch siblings.
        if (el.hasAttribute("rendered")) {
            el.removeAttribute("rendered");
            continue;
        }

        // Render installs renderValue on render-query sources. Elements sends
        // full reads through that source API. CRUD writes are consumer-owned:
        // mutate the matched template's reactive data directly.
        if (el.hasAttribute("render-query")) {
            if (data.execute?.endsWith(".read")) {
                if (data.filter?.loadMore) {
                    const templates = el.queryElements?.({ prefix: "render" }) ?? [];
                    const records = Array.isArray(data[type]) ? data[type] : [];
                    for (const template of templates) {
                        const render = template.render;
                        const collection = render?.data?.[type];
                        if (!Array.isArray(collection)) continue;
                        collection.push(...records);
                        if (data.filter) render.data.filter = data.filter;
                        if (render.ready) await render.ready;
                    }
                } else if (typeof el.renderValue === "function") {
                    await el.renderValue(data);
                }

                const currentFilter = filter.filters.get(el);
                if (currentFilter && data.filter?.index !== undefined)
                    currentFilter.index = data.filter.index;

                el.dispatchEvent(new CustomEvent("fetchedData", {
                    bubbles: true,
                    detail: data
                }));
            } else {
                await updateRenderQuery(el, data, type);
            }
            continue;
        }

        if (
            data.execute?.endsWith(".delete") &&
            !(el.getFilter || el.renderValue)
        )
            continue;
        if (el.hasAttribute("render-json")) {
            console.log("render-json", "");
        }

        let reference = el.getAttribute("reference");
        let action = el.getAttribute("actions");
        if (action && ["database", "array", "object", "key"].includes(action))
            continue;

        const { key, isRead, isUpdate, isListen, isCrdt } = getAttributes(el);
        if (key !== undefined && typeof key !== "string") {
            console.error("[CoCreate elements] Ignoring element with a non-string key", {
                key,
                keyType: typeof key,
                element: el
            });
            continue;
        }

        const hasRenderController =
            el.hasAttribute("render-query") || el.hasAttribute("render-json");

        // array/object without a key establishes CRUD identity only. Do not
        // write the response into the element unless it explicitly controls a
        // render target.
        if (key === undefined && !hasRenderController) continue;

        let elementType = el.getAttribute("type");
        if (elementType !== "file" && (el.getFilter || el.renderValue))
            await filterData(el, data, type, key);
        else {
            if (!data[type] || !data[type].length) {
                if (el.hasAttribute("value-dispatch")) el.setValue("");
                continue;
            }

            if (key && checkValue(key)) {
                const patch = data.execute === 'db.object.update'
                    ? data[type].find(record => record._id === el.getAttribute('object')) ?? data[type][0]
                    : undefined;
                if (isUpdateChanges(patch) && (key === '{}' || !key.startsWith('$'))) {
                    if (key !== '{}' && !changedKey(patch, key)) continue;
                    if (isRead === 'false' || isCrdt === 'true' || isUpdate === 'false' || isListen === 'false') continue;
                    const current = el.getValue ? await el.getValue() : undefined;
                    let base = key === '{}' && current && typeof current === 'object' ? structuredClone(current) : {};
                    const path = key.replace(/\.\$length$/, '');
                    if (key !== '{}' && current !== undefined)
                        createUpdate(base, { $set: { [path]: current } });
                    base = mergeRecord(patch, base);
                    if (base === false) continue;
                    let value = key === '{}' ? base : getValueFromObject(base, path);
                    if (key.endsWith('.$length')) value = value?.length ?? 0;
                    await el.setValue(value === undefined ? '' : value);
                    continue;
                }
                let value;
                if (key.includes("$length")) {
                    value = getValueFromObject(
                        data[type][0],
                        key.replace(/\.\$length$/, "")
                    );
                    if (value) value = value.length;
                    else value = 0;
                } else {
                    let $update = data[type][0].$update;
                    if ($update) {
                        delete data[type][0].$update;
                        data[type][0] = { ...data[type][0], ...$update };
                    } else if (key === "$data") {
                        value = data;
                    } else if (key && key.startsWith("$data")) {
                        value = getValueFromObject(data, key.slice(1));
                    } else if (key === `$${type}`) {
                        value = data[type];
                    } else if (key && key.startsWith(`$${type}`)) {
                        value = getValueFromObject(data, key.slice(1));
                    } else if (key === "{}") {
                        value = data[type][0];
                        if (reference === "false") {
                            delete data[type][0].$storage;
                            delete data[type][0].$database;
                            delete data[type][0].$array;
                        }
                    } else {
                        value = getValueFromObject(data[type][0], key);
                    }
                }

                if (!data[type].length) continue;
                if (isRead === "false" || isCrdt === "true") continue;
                if (
                    isUpdate === "false" ||
                    (isListen === "false" && !data.execute.endsWith(".read"))
                )
                    continue;

                // TODO: db.object.update data returned from server will not include $operator
                el.setValue(value);
            }
        }
    }
}

async function filterData(element, data, type, key) {
    if (key === "$length" && (data.error || !Array.isArray(data[type]))) return;
    if (data.execute && !data.execute.endsWith(".read")) {
        // Filtered counts refresh through their own query. Rendered collections
        // are handled by updateRenderQuery on the render-query source.
        if (key === "$length" && element.getFilter && element.setFilter) {
            if (!data[type]?.length) return;
            element.setFilter(await element.getFilter());
        }
        return;
    }

    let operator = "",
        value;

    if (key && !key.includes("$length") && key !== "{}") {
        if (!data || !type) return;

        if (key.startsWith("$")) {
            operator = key.split(".")[0] || "";
        }

        let property = key;
        if (operator) {
            property = property.replace(operator + ".", "");
            if (operator === "$sum") {
                value = 0;
            }
        }
        if (Array.isArray(data[type])) {
            let filteredItems = [],
                isObject;
            for (let doc of data[type]) {
                if (!doc.$storage) continue;
                // TODO: should have been handled by getDataElements()
                if (type === "object") {
                    let _id = element.getAttribute("object");
                    if (_id && doc._id !== _id) continue;
                    let $update = doc.$update;
                    if ($update) {
                        delete doc.$update;
                        doc = { ...doc, ...$update };
                    }
                }
                let docValue = getValueFromObject(doc, property);
                if (docValue) {
                    if (operator === "$sum" && typeof docValue === "number") {
                        if (typeof value !== "number") value = 0;
                        value += docValue || 0;
                    } else if (Array.isArray(docValue)) {
                        filteredItems.push(...docValue);
                    } else {
                        isObject = true;
                        filteredItems.push(docValue);
                    }
                } else continue;
            }

            if (isObject && filteredItems.length === 1) {
                filteredItems = filteredItems[0];
            }
            if (!operator) data = filteredItems;
        } else {
            data = { [property]: data[type][property] };
        }
    }

    let isRendered = element.querySelector("[render-clone]");
    if (operator) {
        element.setValue(value);
    } else if (
        element.renderValue &&
        data.execute &&
        data.execute.endsWith(".read") &&
        data.filter &&
        (data.filter.overwrite || !isRendered)
    ) {
        await element.renderValue(data);
    } else if (
        (data.filter && data.filter.loadMore) ||
        (data.execute && data.execute.endsWith(".read") && isRendered)
    ) {
        await loadMore(element, data, type);
    } else if (element.renderValue) {
        if (key)
            data = { [key]: data }
        await element.renderValue(data);
    } else if (key === "$length") {
        element.setValue(data[type].length);
    } else if (key && key.includes("$length")) {
        let value = getValueFromObject(
            data[type][0],
            key.replace(/\.\$length$/, "")
        );
        element.setValue(value.length);
    } else if (key === "$data") {
        value = data;
    } else if (key && key.startsWith("$data")) {
        value = getValueFromObject(data, key.slice(1));
    } else if (key === `$${type}`) {
        value = data[type];
    } else if (key && key.startsWith(`$${type}`)) {
        value = getValueFromObject(data, key.slice(1));
    } else if (key === "{}") {
        value = data[type][0];
    } else if (data) element.setValue(data);

    if (data.filter) {
        let filterElement = filter.filters.get(element);
        if (filterElement) filterElement.index = data.filter.index;
    }

    const evt = new CustomEvent("fetchedData", {
        bubbles: true,
        detail: data
    });
    element.dispatchEvent(evt);

    if (!data[type] || !Array.isArray(data[type]) || !data[type].length) return;
}

async function loadMore(element, data, type, sort) {
    const renderedData = await element.getData();
    if (!renderedData || !renderedData[type]) return;

    const key = type === "object" ? "_id" : "name";
    const renderedKeys = new Set(renderedData[type].map(item => item[key]));
    const records = data[type].filter(item => {
        if (renderedKeys.has(item[key])) return false;
        renderedKeys.add(item[key]);
        return true;
    });
    if (records.length) {
        await element.renderValue({
            ...data,
            [type]: records,
            filter: { ...data.filter, loadMore: true, overwrite: false }
        });
    }
}

export default { setDataType, setData }
