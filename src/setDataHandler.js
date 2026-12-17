import { getAttributes } from "@cocreate/utils";
import { evaluateSync } from "@cocreate/evaluate";
import filter from "@cocreate/filter";
import { forms } from "./mapRegistry.js";
import { getDataElements } from "./getDataHandler.js";

/** Apply a CRUD change to the reactive data owned by each queried template. */
async function setRenderData(source, data, type) {
    const operation = data?.execute?.split(".").at(-1);
    if (!type || !["read", "create", "update", "delete"].includes(operation)) return;

    const templates = (source.queryElements?.({ prefix: "render-" }) ?? [])
        .filter(template => typeof template.render === "function");
    const primaryKey = type === "object" ? "_id" : "name";
    const records = Array.isArray(data[type]) ? data[type] : data[type] ? [data[type]] : [];

    if (operation === "read") {
        if (data.filter?.loadMore) {
            for (const { render } of templates) {
                const collection = render.data?.[type];
                if (!Array.isArray(collection)) continue;
                const existing = new Set(collection.map(record => record?.[primaryKey]));
                const additions = records.filter(record => {
                    const id = record?.[primaryKey];
                    if (id != null && existing.has(id)) return false;
                    if (id != null) existing.add(id);
                    return true;
                });
                collection.push(...structuredClone(additions));
                render.data.filter = { ...data.filter };
            }
        } else if (templates.length) {
            // Each template owns its DB response; do not share raw arrays
            // between independent reactive proxies.
            await Promise.all(templates.map(({ render }) => render(structuredClone(data))));
        } else if (typeof source.renderValue === "function") {
            await source.renderValue(data);
        }
        await Promise.all(templates.map(({ render }) => render.ready));
        const currentFilter = filter.filters.get(source);
        if (currentFilter && data.filter?.index !== undefined)
            currentFilter.index = data.filter.index;
        source.dispatchEvent(new CustomEvent("fetchedData", { bubbles: true, detail: data }));
        return;
    }
    if (!templates.length) return;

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

        // Work backwards so matching successors are already positioned.
        // Unaffected records remain in the collection and retain their order.
        for (let index = results.length - 1; index >= 0; index--) {
            const record = results[index];
            const id = record?.[primaryKey];
            if (!ids.has(id)) continue;

            const current = collection.findIndex(item => item?.[primaryKey] === id);
            const item = current === -1 ? structuredClone(record) : collection[current];
            if (current !== -1) {
                for (const key of Object.keys(item)) {
                    if (!Object.hasOwn(record, key)) delete item[key];
                }
                for (const key of Object.keys(record)) {
                    if (!Object.is(item[key], record[key]))
                        item[key] = structuredClone(record[key]);
                }
            }

            // Find bounds using records whose relative positions are stable.
            let next = -1;
            let previous = -1;
            for (let i = index + 1; i < results.length; i++) {
                next = collection.findIndex(value => value?.[primaryKey] === results[i]?.[primaryKey]);
                if (next !== -1) break;
            }
            for (let i = index - 1; i >= 0; i--) {
                const neighbor = results[i]?.[primaryKey];
                if (ids.has(neighbor)) continue;
                previous = collection.findIndex(value => value?.[primaryKey] === neighbor);
                if (previous !== -1) break;
            }

            // An existing record already between its bounds need not move.
            if (current !== -1 && (next !== -1 || previous !== -1) &&
                (next === -1 || current < next) &&
                (previous === -1 || current > previous)) continue;

            const length = collection.length - (current !== -1 ? 1 : 0);
            const position = next !== -1 ? next - (current !== -1 && current < next ? 1 : 0)
                : previous !== -1 ? previous + 1 - (current !== -1 && current < previous ? 1 : 0)
                : Math.min(index, length);
            if (current === position) continue;
            if (current !== -1) collection.splice(current, 1);
            collection.splice(position, 0, item);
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

// Translate existing binding syntax at the Elements boundary.
function resolveValue(element, data, type, key, filtered = false) {
    const records = Array.isArray(data[type]) ? data[type] : data[type] ? [data[type]] : [];
    const id = element.getAttribute('object');
    const selected = type === 'object' && id ? records.filter(record => record._id === id) : records;
    const list = selected;
    const record = list[0];
    const sandbox = { record, records: list, response: data };
    const evaluate = expression => evaluateSync({ executeAST: expression, node: element, sandbox });
    if (!key) return data;
    if (key === '{}') return record;
    if (key === '$length') return list.length;
    if (key === '$data' || key.startsWith('$data.') || key.startsWith('$data['))
        return evaluate('$response' + key.slice(5));
    if (key === `$${type}` || key.startsWith(`$${type}.`) || key.startsWith(`$${type}[`))
        return evaluate('$records' + key.slice(type.length + 1));
    if (key.endsWith('.$length')) {
        const value = evaluate('$record.' + key.slice(0, -8) + '.length');
        return typeof value === 'number' ? value : 0;
    }
    if (filtered && key.startsWith('$sum.')) {
        const values = evaluate('$(records.' + key.slice(5) + ')');
        sandbox.numbers = Array.isArray(values) ? values.filter(value => typeof value === 'number') : [];
        return evaluate('$add($numbers)');
    }
    if (key.startsWith('$')) return evaluate(key);
    if (filtered) {
        const values = [];
        let scalar = false;
        for (const item of list) {
            sandbox.record = item;
            const expression = '$record.' + key;
            const value = evaluate(expression);
            if (value === expression || value === undefined) continue;
            if (Array.isArray(value)) values.push(...value);
            else { scalar = true; values.push(value); }
        }
        return scalar && values.length === 1 ? values[0] : values;
    }
    const expression = '$record.' + key;
    const value = evaluate(expression);
    return value === expression ? undefined : value;
}

export async function setData(element, data) {
    element ??= getDataElements(data);
    if (!(element instanceof HTMLCollection) && !Array.isArray(element)) element = [element];
    let type = data.type ?? data.execute?.split('.')[1];
    if (type === 'key') type = 'object';
    const records = data[type];
    const read = data.execute?.endsWith('.read');
    for (const el of element) {
        if (el.hasAttribute('rendered')) { el.removeAttribute('rendered'); continue; }
        if (el.hasAttribute('render-query')) { await setRenderData(el, data, type); continue; }
        if (['database','array','object','key'].includes(el.getAttribute('actions'))) continue;
        const {key,isRead,isUpdate,isListen,isCrdt} = getAttributes(el);
        if (key !== undefined && typeof key !== 'string') {
            console.error('[CoCreate elements] Ignoring non-string key', key);
            continue;
        }
        if (key === undefined && !el.hasAttribute('render-json')) continue;
        if (el.getAttribute('type') !== 'file' && (el.getFilter || el.renderValue)) {
            if (data.execute && !read) {
                if (key === '$length' && records?.length && el.getFilter && el.setFilter)
                    await el.setFilter(await el.getFilter());
                continue;
            }
            if (key === '$length' && (data.error || !Array.isArray(records))) continue;
            const value = resolveValue(el,data,type,key,true);
            if (el.renderValue && key !== '$length' && !key?.startsWith('$sum.'))
                await el.renderValue(key ? {[key]:value} : value);
            else await el.setValue(value);
            const cached = filter.filters.get(el);
            if (cached && data.filter) cached.index = data.filter.index;
            el.dispatchEvent(new CustomEvent('fetchedData',{bubbles:true,detail:data}));
            continue;
        }
        if (data.execute?.endsWith('.delete')) continue;
        if (!records?.length) { if (el.hasAttribute('value-dispatch')) el.setValue(''); continue; }
        if (!key || isRead === 'false' || isCrdt === 'true' || isUpdate === 'false' || (isListen === 'false' && !read)) continue;
        const value = resolveValue(el,data,type,key);
        await el.setValue(value === undefined && !read ? '' : value);
    }
};

export default { setDataType, setData };
