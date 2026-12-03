const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

async function load() {
    const { createUpdate } = await import('../../utils/src/modules/createUpdate.js');
    const { getValueFromObject } = await import('../../utils/src/modules/getValueFromObject.js');
    const { queryData } = await import('../../utils/src/modules/dataQuery.js');
    const context = vm.createContext({ console, structuredClone, HTMLCollection: class {}, CustomEvent: class {} });
    const source = fs.readFileSync(path.join(__dirname, '../src/setDataHandler.js'), 'utf8');
    const module = new vm.SourceTextModule(source, { context });
    const modules = {
        '@cocreate/utils': { createUpdate, getValueFromObject, queryData,
            dotNotationToObject: (value, current) => Object.assign(current || {}, value),
            searchData: () => true, sortData: value => value, checkValue: () => true,
            getAttributes: el => ({ key: el.getAttribute('key') }) },
        '@cocreate/crud/client': { crudClient: { getValueFromObject } },
        '@cocreate/filter': { default: { filters: new Map() } },
        './mapRegistry.js': { elements: new WeakMap(), forms: new WeakMap(), keys: new Map() },
        './getDataHandler.js': { getDataElements: () => [], getDataObject: () => undefined }
    };
    await module.link(name => new vm.SyntheticModule(Object.keys(modules[name]), function () {
        for (const [key, value] of Object.entries(modules[name])) this.setExport(key, value);
    }, { context }));
    await module.evaluate();
    return module.namespace.setData;
}
function input(key, value, id = 'id') {
    const attrs = { key, object: id };
    return { values: [], getAttribute: name => attrs[name] ?? null, hasAttribute: name => name in attrs,
        getValue: async () => value, setValue(next) { this.values.push(next); } };
}
const packet = object => ({ execute: 'db.object.update', array: 'items', object: [{ _id: 'id', ...object }] });

test('changed fields update inputs while unrelated local edits remain untouched', async () => {
    const setData = await load();
    const name = input('name', 'local edit');
    const city = input('profile.city', 'Lima');
    const profile = input('profile', { city: 'Lima', email: 'local edit' });
    const data = packet({ $set: { 'profile.city': 'Paris' } });
    const original = JSON.stringify(data);
    await setData([name, city, profile], data);
    assert.deepEqual(name.values, []);
    assert.deepEqual(city.values, ['Paris']);
    assert.deepEqual(profile.values, [{ city: 'Paris', email: 'local edit' }]);
    assert.equal(JSON.stringify(data), original);
});

test('unset clears only affected inputs; empty strings and literal operators remain values', async () => {
    const setData = await load();
    const name = input('name', 'Ana'), city = input('profile.city', 'Lima'), literal = input('literal', 'before');
    await setData([name, city, literal], packet({ $set: { name: '', literal: '$pop' }, $unset: { 'profile.city': true } }));
    assert.deepEqual(name.values, ['']);
    assert.deepEqual(city.values, ['']);
    assert.deepEqual(literal.values, ['$pop']);
    await setData(name, packet({ $set: {} }));
    assert.deepEqual(name.values, [''], 'A no-op acknowledgment changes no input');
});

test('filtered rendered rows merge patches before evaluating unchanged query fields', async () => {
    const setData = await load();
    const row = input('{}', undefined);
    const renders = [];
    row.getData = async () => ({ object: [{ _id: 'id', status: 'active', name: 'local edit', value: 1 }], filter: { query: { status: 'active' } } });
    row.renderValue = async data => renders.push(data);
    row.querySelector = () => null;
    await setData(row, packet({ $set: { value: 2 } }));
    assert.equal(renders.length, 1);
    assert.equal(renders[0].object[0].name, 'local edit');
    assert.equal(renders[0].object[0].status, 'active');
    assert.equal(renders[0].object[0].value, 2);
    assert.equal(renders[0].filter.remove, undefined);
});

test('multi-object updates select the matching input document', async () => {
    const setData = await load();
    const target = input('name', 'old', 'second');
    await setData(target, { execute: 'db.object.update', object: [
        { _id: 'first', $set: { name: 'first' } }, { _id: 'second', $set: { name: 'second' } }
    ] });
    assert.deepEqual(target.values, ['second']);
});

test('single-object renderers receive their merged local record', async () => {
    const setData = await load();
    const row = input('{}', undefined);
    const renders = [];
    row.getData = async () => ({ object: { _id: 'id', name: 'local edit', value: 1 } });
    row.renderValue = async data => renders.push(data);
    row.querySelector = () => null;
    await setData(row, packet({ $set: { value: 2 } }));
    assert.equal(renders[0].object[0].name, 'local edit');
    assert.equal(renders[0].object[0].value, 2);
});
