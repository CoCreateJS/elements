import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

async function setup(options = {}) {
    const actions = [];
    const observers = [];
    const context = vm.createContext({ document: { querySelectorAll: () => [] } });
    const utils = await import('@cocreate/utils/browser');
    const dependencies = {
        '@cocreate/utils': {
            ...Object.fromEntries(['getData', 'dotNotationToObject', 'getValueFromObject', 'uuid', 'queryElements'].map(key => [key, utils[key]])),
            emit: options.emit ?? (async () => {})
        },
        '@cocreate/observer': { default: { init: configs => observers.push(...configs) } },
        './actions.js': { default: { init: configs => actions.push(...configs) } },
        '@cocreate/socket': { SocketClient: { send: options.send ?? (async () => {}) } }
    };
    const module = new vm.SourceTextModule(await readFile(new URL('../src/get-data.js', import.meta.url), 'utf8'), { context });
    await module.link(name => new vm.SyntheticModule(Object.keys(dependencies[name]), function () {
        for (const [key, value] of Object.entries(dependencies[name])) this.setExport(key, value);
    }, { context }));
    await module.evaluate();
    return Object.assign(module.namespace.initialize, { actions, observers });
}

function fixture(prefix = '') {
    const attributes = { 'data-prefix': prefix };
    const form = {
        nodeType: 1,
        elements: [],
        getAttribute: name => attributes[name] ?? null,
        getAttributeAsync: async name => attributes[name] ?? null,
        hasAttribute: name => Object.hasOwn(attributes, name),
        querySelectorAll: () => form.elements,
        closest: selector => selector === '[data-prefix]' && Object.hasOwn(attributes, 'data-prefix') ? form : null
    };
    function field(key, value, extra = {}, owner = form) {
        const attrs = { ...(key === null ? {} : { key }), ...extra };
        const node = {
            tagName: 'INPUT',
            getAttribute: name => attrs[name] ?? null,
            getAttributeAsync: async name => attrs[name] ?? null,
            attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
            form: owner,
            getAttribute: name => attrs[name] ?? null,
            hasAttribute: name => Object.hasOwn(attrs, name),
            closest: selector => selector === '[data-prefix]' ? owner : null,
            getValueOptions: undefined,
            getValue: async options => { node.getValueOptions = options; return value; },
            setValue: async (next, options) => {
                const attribute = Object.keys(attrs).find(name => name.endsWith('-key'));
                assert.equal(options?.dataKey, attribute?.slice(0, -4));
                value = next;
            },
            get value() { return value; }
        };
        form.elements.push(node);
        return node;
    }
    return { form, field, attributes };
}

test('data-prefix collects independent field keys without resource attributes', async () => {
    const initialize = await setup();
    const { form, field } = fixture();
    field('name', 'Acme');
    field('_id', 'org-1');
    field('key', 'secret');
    initialize(form);
    assert.deepEqual(JSON.parse(JSON.stringify(await form.getData())), { name: 'Acme', _id: 'org-1', key: 'secret' });
    assert.equal(form.elements[0].getValueOptions, undefined);
});

test('data-prefix assigns nested values and respects set-data=false', async () => {
    const initialize = await setup();
    const { form, field } = fixture();
    const name = field('contact.name', '');
    const excluded = field('contact.secret', 'original', { 'set-data': 'false' });
    initialize(form);
    await form.setData({ contact: { name: 'Acme', secret: 'changed' } });
    assert.equal(name.value, 'Acme');
    assert.equal(excluded.value, 'original');
});

test('data-prefix excludes fields with get-data=false and fields owned by another container', async () => {
    const initialize = await setup();
    const { form, field } = fixture();
    field('name', 'Acme');
    field('secret', 'hidden', { 'get-data': 'false' });
    field('nested', 'other', {}, {});
    initialize(form);
    assert.deepEqual(await form.getData(), { name: 'Acme' });
});

test('data-prefix removes only its own methods when the attribute is removed', async () => {
    const initialize = await setup();
    const { form, attributes } = fixture();
    initialize(form);
    const read = form.getData;
    initialize(form);
    assert.equal(form.getData, read);
    const custom = () => {};
    form.setData = custom;
    delete attributes['data-prefix'];
    initialize(form);
    assert.equal(form.getData, undefined);
    assert.equal(form.setData, custom);
});

test('named namespaces and envelope keys can be collected together or separately', async () => {
    const initialize = await setup();
    const { form, field } = fixture('["stripe","ai"]');
    field(null, 'stripe.charge', { 'stripe-key': '$data.execute' });
    const amount = field(null, 42, { 'stripe-key': 'amount' });
    const prompt = field(null, 'hello', { 'ai-key': 'prompt' });
    field(null, 'secret', { 'stripe-key': 'secret', 'stripe-get-data': 'false' });
    initialize(form);
    assert.deepEqual(JSON.parse(JSON.stringify(await form.getData())), {
        execute: 'stripe.charge', stripe: { amount: 42 }, ai: { prompt: 'hello' }
    });
    assert.deepEqual(amount.getValueOptions, { dataKey: 'stripe' });
    assert.deepEqual(prompt.getValueOptions, { dataKey: 'ai' });
    assert.deepEqual(JSON.parse(JSON.stringify(await form.getData('stripe'))), {
        execute: 'stripe.charge', stripe: { amount: 42 }
    });
    await form.setData({ stripe: { amount: 99 }, ai: { prompt: 'updated' } }, 'stripe');
    assert.equal(amount.value, 99);
    assert.equal(prompt.value, 'hello');
});

test('dynamic namespaces reuse owned methods and resolve current fields', async () => {
    const initialize = await setup();
    const { form, field, attributes } = fixture('stripe');
    const amount = field(null, 42, { 'stripe-key': 'amount' });
    const prompt = field(null, 'hello', { 'ai-key': 'prompt' });
    const plain = field('name', 'Acme');
    const save = form.save = async () => {};
    initialize(form);
    const read = form.getData, write = form.setData;
    const change = value => {
        attributes['data-prefix'] = value;
        initialize.observers.find(observer => observer.name === 'dataPrefixAttributes').callback({ target: form });
        assert.equal(form.getData, read);
        assert.equal(form.setData, write);
        assert.equal(form.save, save);
    };
    assert.deepEqual(JSON.parse(JSON.stringify(await read.call(form))), { stripe: { amount: 42 } });
    change('ai');
    assert.deepEqual(JSON.parse(JSON.stringify(await form.getData())), { ai: { prompt: 'hello' } });
    await form.setData({ stripe: { amount: 99 }, ai: { prompt: 'updated' } });
    assert.equal(amount.value, 42);
    assert.equal(prompt.value, 'updated');
    change('["stripe","ai"]');
    assert.deepEqual(JSON.parse(JSON.stringify(await form.getData())), {
        stripe: { amount: 42 }, ai: { prompt: 'updated' }
    });
    change('');
    assert.deepEqual(JSON.parse(JSON.stringify(await form.getData())), { name: 'Acme' });
    await form.setData({ name: 'New' });
    assert.equal(plain.value, 'New');
    delete attributes['data-prefix'];
    initialize.observers.find(observer => observer.name === 'dataPrefixAttributes').callback({ target: form });
    assert.equal(form.getData, undefined);
    assert.equal(form.setData, undefined);
    assert.equal(form.save, save);
    attributes['data-prefix'] = 'stripe';
    initialize.observers.find(observer => observer.name === 'dataPrefixAddedNodes').callback({ target: form });
    assert.equal(form.getData, read);
    assert.equal(form.setData, write);
    assert.deepEqual(JSON.parse(JSON.stringify(await form.getData())), { stripe: { amount: 42 } });
});

test('whole-object assignment and unsafe paths', async () => {
    const initialize = await setup();
    const { form, field } = fixture('stripe');
    const whole = field(null, null, { 'stripe-key': '{}' });
    const unsafe = field(null, 'original', { 'stripe-key': 'constructor.prototype' });
    initialize(form);
    const record = { amount: 42 };
    await form.setData({ stripe: record });
    assert.equal(whole.value, record);
    assert.equal(unsafe.value, 'original');
});

for (const name of ['send', 'emit']) {
    test(name + ' correlates responses and awaits assignment before continuation', async () => {
        const { form } = fixture('stripe');
        let assigned = false;
        let continued = false;
        let sent;
        const reply = async data => {
            sent = data;
            return { uuid: data.uuid, success: true, stripe: { amount: 99 } };
        };
        const initialize = await setup({
            send: reply,
            emit: async (event, data) => {
                assert.equal(event, 'stripe.charge');
                assert.equal(data.await, true);
                return reply(data);
            }
        });
        form.getData = async prefix => {
            assert.equal(prefix, 'stripe');
            return { execute: 'stripe.charge', stripe: { amount: 42 } };
        };
        form.setData = async (data, prefix) => {
            assert.equal(prefix, 'stripe');
            assert.equal(data.stripe.amount, 99);
            await Promise.resolve();
            assigned = true;
        };
        const action = initialize.actions.find(entry => entry.name === name);
        await action.callback({ name, params: 'stripe', element: form,
            continue() { assert.equal(assigned, true); continued = true; } });
        assert.equal(typeof sent.uuid, 'string');
        assert.equal(continued, true);
    });
}

test('send rejects unmatched UUIDs without applying data or continuing', async () => {
    const { form } = fixture();
    const initialize = await setup({ send: async () => ({ uuid: 'wrong', success: true }) });
    form.getData = async () => ({ execute: 'example', uuid: 'expected' });
    form.setData = async () => assert.fail('unexpected assignment');
    await assert.rejects(initialize.actions.find(entry => entry.name === 'send').callback({
        name: 'send', element: form, continue() { assert.fail('unexpected continuation'); }
    }), /Response UUID did not match/);
});

test('data-prefix collects all declaration formats and isolates nested scopes', async () => {
    const initialize = await setup();
    const { form, field } = fixture('state');
    field(null, undefined, { state: '{"enabled":true,"user":{"name":"old"}}' });
    field(null, undefined, { 'state.user.role': 'admin', 'state.user.name': 'middle' });
    field(null, 'Frankie', { 'state-key': 'user.name' });
    field(null, undefined, { 'state.hidden': 'yes' }, {});
    field(null, undefined, { 'state.excluded': 'yes', 'state-get-data': 'false' });
    initialize(form);
    assert.deepEqual(JSON.parse(JSON.stringify(await form.getData())), {
        state: { enabled: true, user: { name: 'Frankie', role: 'admin' } }
    });
});

test('nested data-prefix ownership takes precedence over HTML form ownership', async () => {
    const initialize = await setup();
    const { form, field } = fixture('state');
    const nested = {};
    field(null, 'outer', { 'state-key': 'name' });
    const inner = field(null, 'inner', { 'state-key': 'name' }, nested);
    inner.form = form;
    initialize(form);
    assert.deepEqual(JSON.parse(JSON.stringify(await form.getData())), { state: { name: 'outer' } });
    await form.setData({ state: { name: 'updated' } });
    assert.equal(inner.value, 'inner');
});
