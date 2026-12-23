import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('../src/iframeHandler.js', import.meta.url), 'utf8');
class EventTarget {
    listeners = new Map();
    addEventListener(type, callback) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(callback);
    }
    dispatchEvent(event) {
        for (const callback of this.listeners.get(event.type) ?? []) callback(event);
        return !event.defaultPrevented;
    }
}
class Document extends EventTarget {
    frames = [];
    defaultView = { CustomEvent: class {
        constructor(type, options) { this.type = type; this.defaultPrevented = false; Object.assign(this, options); }
        preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
    } };
    querySelectorAll() { return this.frames; }
}
class Frame extends EventTarget {
    tagName = 'IFRAME';
    constructor(ownerDocument, contentDocument) {
        super(); this.ownerDocument = ownerDocument; this.contentDocument = contentDocument;
        ownerDocument.frames.push(this);
    }
    dispatchEvent(event) {
        event.target ??= this;
        super.dispatchEvent(event);
        if (event.bubbles) this.ownerDocument.dispatchEvent(event);
        return !event.defaultPrevented;
    }
}
async function setup(document) {
    let observer;
    const context = vm.createContext({ document, console });
    const module = new vm.SourceTextModule(source, { context });
    await module.link(() => new vm.SyntheticModule(['default'], function () {
        this.setExport('default', { init(config) { observer = config; } });
    }, { context }));
    await module.evaluate();
    return { relay: module.namespace.relayEvents, observer };
}

test('nested frames relay once per boundary and preserve the deepest event context', async () => {
    const top = new Document(), middle = new Document(), bottom = new Document();
    const outer = new Frame(top, middle), inner = new Frame(middle, bottom);
    const a = await setup(top), b = await setup(middle);
    await setup(bottom);
    a.relay([outer]); b.relay([inner]); a.relay([inner]);
    const target = {};
    const original = { type: 'click', target, clientX: 12, clientY: 34, cancelable: true };
    const received = [];
    top.addEventListener('click', event => received.push(event));
    bottom.dispatchEvent(original);
    assert.equal(received.length, 1);
    assert.equal(received[0].target, outer);
    assert.equal(received[0].detail.target, target);
    assert.equal(received[0].detail.document, bottom);
    assert.equal(received[0].detail.originalEvent, original);
    for (const owner of [top, middle, bottom, outer, inner]) assert.equal(owner.clickedElement, target);
});

test('canceling a relayed event cancels its original when possible', async () => {
    const top = new Document(), child = new Document();
    const frame = new Frame(top, child);
    const { relay } = await setup(top);
    relay([frame]);
    top.addEventListener('beforeinput', event => event.preventDefault());
    const original = { type: 'beforeinput', target: {}, bubbles: true, cancelable: true,
        defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    child.dispatchEvent(original);
    assert.equal(original.defaultPrevented, true);

    top.addEventListener('input', event => event.preventDefault());
    const noncancelable = { type: 'input', target: {}, bubbles: true, cancelable: false,
        defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    child.dispatchEvent(noncancelable);
    assert.equal(noncancelable.defaultPrevented, false);
});

test('added frames and replacement documents initialize once; unavailable documents are safe', async () => {
    const top = new Document();
    const { relay, observer } = await setup(top);
    const first = new Document(), frame = new Frame(top, first);
    observer.callback({ target: frame });
    relay([frame]);
    const target = {};
    first.dispatchEvent({ type: 'click', target });
    assert.equal(frame.clickedElement, target);
    const second = new Document();
    frame.contentDocument = second;
    frame.dispatchEvent({ type: 'load' });
    assert.equal(frame.clickedElement, null);
    assert.equal(frame.hoveredElement, null);
    relay([frame]);
    let count = 0;
    top.addEventListener('click', () => count++);
    second.dispatchEvent({ type: 'click', target });
    assert.equal(count, 1);
    frame.contentDocument = null;
    assert.doesNotThrow(() => frame.dispatchEvent({ type: 'load' }));
    assert.doesNotThrow(() => relay([frame]));
});
