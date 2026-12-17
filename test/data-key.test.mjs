import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

async function setup() {
    const actions = [];
    const observers = [];
    const context = vm.createContext({ document: { querySelectorAll: () => [] } });
    const utils = await import('@cocreate/utils');
    const dependencies = {
        '@cocreate/utils': Object.fromEntries(['getData', 'dotNotationToObject', 'getValueFromObject', 'uuid', 'queryElements'].map(key => [key, utils[key]])),
        '@cocreate/observer': { default: { init: configs => observers.push(...configs) } },
        '@cocreate/actions': { default: { init: configs => actions.push(...configs) } },
        '@cocreate/events/core': { emit: async () => {} },
        '@cocreate/socket': { SocketClient: { send: async () => {} } }
    };
    const module = new vm.SourceTextModule(await readFile(new URL('../src/data-key.js', import.meta.url), 'utf8'), { context });
    await module.link(name => new vm.SyntheticModule(Object.keys(dependencies[name]), function () {
        for (const [key, value] of Object.entries(dependencies[name])) this.setExport(key, value);
    }, { context }));
    await module.evaluate();
    return module.namespace.initialize;
}

function fixture(prefix = '') {
    const attributes = { 'data-key': prefix };
    const form = {
        elements: [],
        getAttribute: name => attributes[name] ?? null,
        hasAttribute: name => Object.hasOwn(attributes, name),
        querySelectorAll: () => form.elements,
        closest: selector => selector === '[data-key]' && Object.hasOwn(attributes, 'data-key') ? form : null
    };
    function field(key, value, extra = {}, owner = form) {
        const attrs = { key, ...extra };
        const node = {
            form: owner,
            getAttribute: name => attrs[name] ?? null,
            hasAttribute: name => Object.hasOwn(attrs, name),
            closest: selector => selector === '[data-key]' ? owner : null,
            getValue: async () => value,
            setValue: async (next, skip) => { assert.equal(skip, true); value = next; },
            get value() { return value; }
        };
        form.elements.push(node);
        return node;
    }
    return { form, field, attributes };
}

test('data-key collects independent field keys without resource attributes', async () => {
    const initialize = await setup();
    const { form, field } = fixture();
    field('name', 'Acme');
    field('_id', 'org-1');
    field('key', 'secret');
    initialize(form);
    assert.deepEqual(await form.getData(), { name: 'Acme', _id: 'org-1', key: 'secret' });
});

test('data-key assigns nested values and respects set-data=false', async () => {
    const initialize = await setup();
    const { form, field } = fixture();
    const name = field('contact.name', '');
    const excluded = field('contact.secret', 'original', { 'set-data': 'false' });
    initialize(form);
    await form.setData({ contact: { name: 'Acme', secret: 'changed' } });
    assert.equal(name.value, 'Acme');
    assert.equal(excluded.value, 'original');
});

test('data-key excludes fields with get-data=false and fields owned by another container', async () => {
    const initialize = await setup();
    const { form, field } = fixture();
    field('name', 'Acme');
    field('secret', 'hidden', { 'get-data': 'false' });
    field('nested', 'other', {}, {});
    initialize(form);
    assert.deepEqual(await form.getData(), { name: 'Acme' });
});

test('data-key removes only its own methods when the attribute is removed', async () => {
    const initialize = await setup();
    const { form, attributes } = fixture();
    initialize(form);
    const read = form.getData;
    initialize(form);
    assert.equal(form.getData, read);
    const custom = () => {};
    form.setData = custom;
    delete attributes['data-key'];
    initialize(form);
    assert.equal(form.getData, undefined);
    assert.equal(form.setData, custom);
});
