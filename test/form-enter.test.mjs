import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('../src/formHandler.js', import.meta.url), 'utf8');

async function run(options = {}) {
    let clicked = 0, prevented = 0, queried = 0;
    const listeners = new Map();
    const form = { contains: () => true, addEventListener: (name, callback) => listeners.set(name, callback) };
    const scope = { async getAttributeAsync() { await Promise.resolve(); return '#next'; } };
    const target = {
        form: options.otherForm ? {} : form, hasAttribute: () => !options.noActions,
        matches: () => options.disabled || false,
        closest: () => options.hidden ? {} : null,
        getClientRects: () => options.invisible ? [] : [{}],
        click: () => clicked++
    };
    const input = {
        tagName: options.tagName || 'INPUT', type: options.type || 'text', form,
        closest: selector => selector === '[submit-query]' ? (options.noQuery ? null : scope) : (options.widget ? {} : null)
    };
    const event = { key: 'Enter', target: input, currentTarget: form, preventDefault: () => prevented++, ...options.event };
    const context = vm.createContext({
        document: { querySelectorAll: () => [form] },
        getComputedStyle: () => ({ visibility: 'visible' })
    });
    const dependencies = {
        '@cocreate/observer': { default: { init() {} } },
        './actions.js': { default: { init() {} } },
        './prototype/index.js': { default: {} },
        '@cocreate/utils': { queryElements: ({ element }) => {
            assert.equal(element, scope);
            queried++;
            return options.missing ? [] : options.multiple ? [target, target] : [target];
        } }
    };
    const module = new vm.SourceTextModule(source, { context });
    await module.link(name => new vm.SyntheticModule(Object.keys(dependencies[name]), function () {
        for (const [key, value] of Object.entries(dependencies[name])) this.setExport(key, value);
    }, { context }));
    await module.evaluate();
    listeners.get('keydown')(event);
    await new Promise(resolve => setImmediate(resolve));
    return { clicked, prevented, queried };
}
test('an explicit query clicks its target once', async () => {
    assert.deepEqual(await run(), { clicked: 1, prevented: 1, queried: 1 });
});
test('without a query, native behavior is left alone', async () => {
    assert.deepEqual(await run({noQuery:true}), {clicked:0,prevented:0,queried:0});
});
for (const option of ['disabled','hidden','invisible','multiple','missing','otherForm','noActions']) {
    test(`${option} targets are not clicked and cannot fall through to submission`, async () => {
        const result=await run({[option]:true}); assert.equal(result.clicked,0);assert.equal(result.prevented,1);
    });
}
for (const options of [{tagName:'TEXTAREA'},{tagName:'SELECT'},{type:'checkbox'},{type:'submit'},{widget:true},{event:{isComposing:true}},{event:{ctrlKey:true}},{event:{defaultPrevented:true}}]) {
    test(`preserves control behavior: ${JSON.stringify(options)}`,async()=>{
        assert.deepEqual(await run(options),{clicked:0,prevented:0,queried:0});
    });
}
test('held Enter does not repeat or fall through to native submission',async()=>{
    assert.deepEqual(await run({event:{repeat:true}}),{clicked:0,prevented:1,queried:0});
});

test('reset clears each eligible field once, awaits assignment and preserves resource identity', async () => {
    const calls = [];
    const field = (tagName, mode) => ({
        tagName, async getAttributeAsync(name) { return name === 'reset' ? mode : null; },
        async setValue(value, options) { await Promise.resolve(); calls.push([this, value, options?.dispatch ?? true]); }
    });
    const input = field('INPUT'), custom = field('DIV'), excluded = field('INPUT', 'false');
    const button = field('BUTTON'), fieldset = field('FIELDSET');
    const form = { object: 'existing', elements: [input, excluded, button, fieldset],
        querySelectorAll: () => [input, custom] };
    const context = vm.createContext({ document: { querySelectorAll: () => [] } });
    let action;
    const deps = {
        '@cocreate/observer': { default: { init() {} } },
        './actions.js': { default: { init(config) { action = config; } } },
        './prototype/index.js': { default: {} },
        '@cocreate/utils': { queryElements: () => [] }
    };
    const module = new vm.SourceTextModule(source, { context });
    await module.link(name => new vm.SyntheticModule(Object.keys(deps[name]), function () {
        for (const [key, value] of Object.entries(deps[name])) this.setExport(key, value);
    }, { context }));
    await module.evaluate();
    let ended = false;
    await action.callback({ form, end() {
        assert.deepEqual(calls, [[input, '', true], [custom, '', true]]);
        ended = true;
    }, abort(error) { assert.fail(error.message); } });
    assert.equal(ended, true);
    assert.equal(form.object, 'existing');
});
