const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

async function loadSetData(executeLocal) {
    const context = vm.createContext({
        console,
        structuredClone,
        HTMLCollection: class {},
        CustomEvent: class {
            constructor(name, options) { this.type = name; Object.assign(this, options); }
        },
        window: { CoCreate: { db: { execute: executeLocal } } }
    });
    const renderSource = fs.readFileSync(
        path.join(__dirname, '../../render/src/client/render-data.js'),
        'utf8'
    );
    const renderModule = new vm.SourceTextModule(renderSource, { context });
    await renderModule.link(() => {});
    await renderModule.evaluate();

    const utils = {
        dotNotationToObject(value, current = {}) {
            for (const [key, next] of Object.entries(value ?? {})) current[key] = next;
            return current;
        },
        createUpdate(current, update) {
            Object.assign(current, update.$set ?? {});
            for (const key of Object.keys(update.$unset ?? {})) delete current[key];
            return current;
        },
        queryData: () => true,
        searchData: () => true,
        sortData: value => value,
        getAttributes: () => ({}),
        checkValue: () => true,
        getValueFromObject: (object, key) => object?.[key]
    };
    const filterState = { filters: new Map() };
    const imports = {
        '@cocreate/utils': utils,
        '@cocreate/filter': { default: filterState },
        './mapRegistry.js': { elements: new WeakMap(), forms: new WeakMap(), keys: new Map() },
        './getDataHandler.js': { getDataElements: () => [], getDataObject: () => undefined }
    };
    const source = fs.readFileSync(
        path.join(__dirname, '../src/setDataHandler.js'),
        'utf8'
    );
    const module = new vm.SourceTextModule(source, { context });
    await module.link(name => new vm.SyntheticModule(
        Object.keys(imports[name]),
        function () {
            for (const [key, value] of Object.entries(imports[name])) this.setExport(key, value);
        },
        { context }
    ));
    await module.evaluate();
    return {
        setData: module.namespace.setData,
        RenderData: renderModule.namespace.RenderData,
        filters: filterState.filters
    };
}

function makeSource(template, getFilter = async () => ({ query: { visible: true }, index: 0, limit: 10 })) {
    return {
        hasAttribute: name => name === 'render-query',
        queryElements: ({ prefix }) => prefix === 'render-' ? [template] : [],
        getFilter,
        dispatchEvent(event) { this.lastEvent = event; }
    };
}

function makeTemplate(RenderData, initialData) {
    const render = () => Promise.resolve();
    render.data = RenderData(initialData, () => {});
    Object.defineProperty(render, 'ready', { get: () => Promise.resolve() });
    return { render };
}

test('create and update refresh the template from the local filtered database view', async () => {
    const calls = [];
    const refreshed = [
        { _id: 'b', visible: true, rank: 1 },
        { _id: 'a', visible: true, rank: 2 },
        { _id: 'c', visible: true, rank: 3 }
    ];
    const { setData, RenderData } = await loadSetData(async (payload, options) => {
        calls.push({ payload, options });
        return {
            ...payload,
            success: true,
            object: refreshed,
            filter: { ...payload.filter, index: refreshed.length, count: refreshed.length }
        };
    });
    const template = makeTemplate(RenderData, { object: [{ _id: 'a', visible: true }] });
    const source = makeSource(template);

    await setData(source, {
        execute: 'db.object.update',
        array: 'api-keys',
        object: [{ _id: 'a', $set: { rank: 2 } }]
    });

    assert.deepEqual(template.render.data.object.map(item => item._id), ['b', 'a', 'c']);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].payload.execute, 'db.object.read');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].payload.object)), []);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].payload.filter)), { query: { visible: true }, index: 0, limit: 10 });
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].options)), { localOnly: true });
});

test('delete removes matching array records directly without a database re-query', async () => {
    let calls = 0;
    const { setData, RenderData } = await loadSetData(async () => {
        calls++;
        throw new Error('delete should not re-query');
    });
    const template = makeTemplate(RenderData, {
        array: [{ name: 'first' }, { name: 'remove' }, { name: 'last' }]
    });
    const source = makeSource(template);

    await setData(source, {
        execute: 'db.array.delete',
        array: [{ name: 'remove' }]
    });

    assert.deepEqual(template.render.data.array.map(item => item.name), ['first', 'last']);
    assert.equal(calls, 0);
});

test('loadMore appends to template data and saves the returned next index', async () => {
    const { setData, RenderData, filters } = await loadSetData();
    const template = makeTemplate(RenderData, {
        object: [{ _id: 'first' }],
        filter: { index: 10, startingIndex: 0, limit: 10, count: 25 }
    });
    const source = makeSource(template);
    const filterState = { index: 10 };
    filters.set(source, filterState);

    const page = {
        execute: 'db.object.read',
        object: [{ _id: 'next' }],
        filter: { index: 20, startingIndex: 10, limit: 10, count: 25, loadMore: true }
    };
    await setData(source, page);

    assert.deepEqual(template.render.data.object.map(item => item._id), ['first', 'next']);
    assert.equal(template.render.data.filter.index, 20);
    assert.equal(filterState.index, 20);
    assert.equal(source.lastEvent.type, 'fetchedData');
    assert.equal(source.lastEvent.detail, page);
});
