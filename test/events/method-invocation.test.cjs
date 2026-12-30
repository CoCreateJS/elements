const assert = require("node:assert/strict");
const test = require("node:test");
const factorySource = require("./helpers/client-factory.cjs");

let context;

function addDomAttributeSurface(element, source = false) {
    if (!element) return element;
    const values = new Map();
    const initial = name => element.attributes?.find(attribute => attribute.name === name)?.value ?? null;
    const define = (name, value) => {
        if (source || typeof element[name] !== "function") Object.defineProperty(element, name, { configurable: true, value });
    };
    define("getAttribute", name => values.has(name) ? values.get(name) : initial(name));
    define("setAttribute", (name, value) => values.set(name, String(value)));
    define("hasAttribute", name => values.has(name) || initial(name) !== null);
    define("toggleAttribute", (name, force) => {
            const enabled = force === undefined ? !values.has(name) && initial(name) === null : force;
            if (enabled) values.set(name, "");
            else values.delete(name);
            return enabled;
        });
    return element;
}

test.before(async () => {
    const previousWindow = globalThis.window;
    const previousMutationObserver = globalThis.MutationObserver;
    // The unit fixtures are plain objects; the factory still installs its root
    // observer, so provide the smallest observer surface it needs.
    globalThis.MutationObserver = class {
        observe() {}
        disconnect() {}
    };
    globalThis.window = {};
    try {
        const [{ on, off }, { default: evaluate }, { resolveProperty }, { getData }, { queryElements }, { setData }] = await Promise.all([
            import("../../../utils/src/events.js"),
            import("../../../evaluate/src/client.js"),
            import("../../../utils/src/modules/object/resolveProperty.js"),
            import("../../../utils/src/modules/dom/getData.js"),
            import("../../../utils/src/modules/dom/queryElements.js"),
            import("../../../utils/src/modules/dom/setData.js")
        ]);
        const createEngine = new Function("on", "off", "getData", "queryElements", "setData", factorySource + "\nreturn createEngine;")(on, off, getData, queryElements, setData);
        const root = { querySelectorAll: () => [], contains: () => false };
        context = { queryElements: () => [] };
        const engine = createEngine(root, {
            evaluate,
            resolveProperty,
            queryElements: options => context.queryElements(options),
            getAttributeAsync: async (element, name) => {
                const value = element.getAttribute?.(name);
                return typeof value === "string" && value.includes("$")
                    ? await evaluate({ executeAST: value, node: element, sandbox: { $this: element } })
                    : value;
            }
        });
        const setValue = engine.setValue.bind(engine);
        engine.setValue = (rootElement, sourceElement, targetElement, ...args) =>
            setValue(rootElement, addDomAttributeSurface(sourceElement, true), addDomAttributeSurface(targetElement), ...args);
        context.CoCreateEvents = engine;
    } finally {
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
        if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
        else globalThis.MutationObserver = previousMutationObserver;
    }
});

test("prefix objects and dotted attributes follow Utils precedence and declaration order", async () => {
    const entries = [
        ["click.$record", "before"],
        ["click", JSON.stringify({ "$record": "inside", "$other": "second" })],
        ["click.$finish", "after"]
    ];
    const calls = [];
    const source = {
        attributes: entries.map(([name, value]) => ({ name, value })),
        getAttribute(name) {
            assert.notEqual(name, "click", "Read the prefix through raw attributes");
            return entries.find(([key]) => key === name)?.[1] ?? null;
        }
    };
    const target = {
        record: value => calls.push(value),
        other: value => calls.push(value),
        finish: value => calls.push(value)
    };
    await context.CoCreateEvents.setValue(source, source, target, "click");
    assert.deepEqual(calls, ["second", "before", "after"]);
});

test("prefix values evaluate at execution time without executing their keys on the source", async () => {
    const source = {
        attributes: [{ name: "input", value: JSON.stringify({ "$copy": "$value", "$textContent": "$this.current" }) }],
        current: "before",
        getValue() { return this.current; },
        copy() { assert.fail("Do not execute object keys on the source"); },
        getAttribute() { assert.fail("Object entries are not DOM attributes"); }
    };
    const target = { textContent: "", copy(value) { this.received = value; source.current = "after"; } };
    await context.CoCreateEvents.setValue(source, source, target, "input");
    assert.equal(target.received, "before");
    assert.equal(target.textContent, "after");
});

test("prefix assignments retain typed values, rotation, and attribute fallback", async () => {
    const source = {
        attributes: [{ name: "click", value: JSON.stringify({
            "$count": 0, "$enabled": false, "$options": { nested: true },
            "$selected": ["one", "two"], "data-state": "active"
        }) }],
        getAttribute() { assert.fail("Must use raw prefix data"); }
    };
    const target = {
        selected: "one",
        getAttribute: () => null,
        setAttribute(name, value) { this.attribute = { name, value }; }
    };
    await context.CoCreateEvents.setValue(source, source, target, "click");
    assert.equal(target.count, 0);
    assert.equal(target.enabled, false);
    assert.equal(target.options.nested, true);
    assert.equal(target.selected, "two");
    assert.deepEqual(target.attribute, { name: "data-state", value: "active" });
});

test("bare markers and unrelated attributes do not become assignments", async () => {
    for (const value of ["", "marker"]) {
        const source = {
            attributes: [{ name: "click", value }, { name: "click-query", value: "#target" }],
            getAttribute() { assert.fail("No assignments to read"); }
        };
        const target = {};
        await context.CoCreateEvents.setValue(source, source, target, "click");
        assert.deepEqual(target, {});
    }
});

test("object insertion bindings use their passed position instead of reading a missing attribute", async () => {
    const source = {
        attributes: [{ name: "input", value: JSON.stringify({ "$insertAdjacentHTML": "beforeend" }) }],
        hasAttribute: () => false,
        getValue: () => "<span>Content</span>",
        getAttribute() { assert.fail("Object insertion is not a dotted DOM attribute"); }
    };
    source.attributes.getNamedItem = () => null;
    let received;
    await context.CoCreateEvents.setValue(source, source, {
        insertAdjacentHTML(position, content) { received = { position, content }; }
    }, "input");
    assert.deepEqual(received, { position: "beforeend", content: "<span>Content</span>" });
});

function bindingSource(name, value) {
    return { attributes: [{ name, value }], getAttribute: () => value };
}

function editorInsertionSource(position, content) {
    const entries = {
        "click.$insertAdjacentHTML": position,
        "click-value": content
    };
    const attributes = Object.entries(entries).map(([name, value]) => ({ name, value }));
    return {
        attributes,
        hasAttribute: name => Object.hasOwn(entries, name),
        getAttribute: name => entries[name] ?? null
    };
}

test("editor adjacency submits each shared source boundary without mutating the DOM", async () => {
    const editorDetails = { start: 0, contentStart: 5, contentEnd: 12, end: 18 };
    for (const [position, start] of Object.entries({ beforebegin: 0, afterbegin: 5, beforeend: 12, afterend: 18 })) {
        let received;
        const editor = { editor: { async updateText(data) { await Promise.resolve(); received = data; } } };
        editorDetails.editorElement = editor;
        const target = {
            editorDetails,
            parentElement: { closest() { assert.fail("Ownership should come from editorDetails"); } },
            insertAdjacentHTML() { assert.fail("Editor insertion must update source first"); }
        };
        const source = editorInsertionSource(position, "<p>new</p>");
        await context.CoCreateEvents.setValue(source, source, target, "click");
        assert.equal(received.start, start);
        assert.equal(received.length, 0);
        assert.equal(received.value, "<p>new</p>");
        assert.equal(target.editorDetails, editorDetails);
    }
});

test("insertion inside an editor host uses its own API and current shared position", async () => {
    let received;
    const target = {
        editorDetails: { contentStart: 0, contentEnd: 20 },
        editor: { updateText(data) { received = data; } },
        insertAdjacentHTML() { assert.fail("Must use editor source insertion"); }
    };
    target.editorDetails.editorElement = target;
    const source = editorInsertionSource("BEFOREEND", "tail");
    target.editorDetails.contentEnd = 25;
    await context.CoCreateEvents.setValue(source, source, target, "click");
    assert.equal(received.start, 25);
    assert.equal(received.value, "tail");
});

test("iframe descendants send source insertions to the wrapper's editor API", async () => {
    let received;
    const frame = { editor: { updateText(data) { received = data; } } };
    const target = { editorDetails: { end: 37, editorElement: frame } };
    const source = editorInsertionSource("afterend", "<hr />");
    await context.CoCreateEvents.setValue(source, source, target, "click");
    assert.equal(received.start, 37);
    assert.equal(received.value, "<hr />");
});

test("missing editor details and rejected updates never fall through to DOM insertion", async () => {
    const source = editorInsertionSource("afterbegin", "text");
    const target = {
        editor: { updateText() { assert.fail("Missing positions must not be submitted"); } },
        insertAdjacentHTML() { assert.fail("Must not bypass the editor"); }
    };
    target.editorDetails = { editorElement: target };
    await assert.rejects(context.CoCreateEvents.setValue(source, source, target, "click"), /source range/);
    target.editorDetails.contentStart = 5;
    target.editor.updateText = async () => { throw new Error("commit failed"); };
    await assert.rejects(context.CoCreateEvents.setValue(source, source, target, "click"), /commit failed/);
});

test("lowercased bindings resolve inherited methods and preserve their receiver", async () => {
    class Target {
        customMethod(value) { this.received = value; }
    }
    for (const name of ["click.$custommethod"]) {
        const source = bindingSource(name, "argument");
        const target = new Target();
        await context.CoCreateEvents.setValue(source, source, target, "click");
        assert.equal(target.received, "argument");
        assert.equal(Object.hasOwn(target, "custommethod"), false);
    }
});

test("lowercased bindings write mixed-case properties, including undefined properties", async () => {
    for (const initial of ["", undefined]) {
        const source = bindingSource("input.$textcontent", "updated");
        const target = { textContent: initial };
        await context.CoCreateEvents.setValue(source, source, target, "input");
        assert.equal(target.textContent, "updated");
        assert.equal(Object.hasOwn(target, "textcontent"), false);
    }
});

test("unmatched ordinary bindings retain attribute fallback", async () => {
    const source = bindingSource("click.data-state", "active");
    let received;
    const target = {
        getAttribute: () => null,
        setAttribute(name, value) { received = { name, value }; }
    };
    await context.CoCreateEvents.setValue(source, source, target, "click");
    assert.deepEqual(received, { name: "data-state", value: "active" });
});

test("ambiguous explicit JavaScript bindings reject", async () => {
    for (const name of ["click.$custommethod"]) {
        const source = bindingSource(name, "argument");
        await assert.rejects(context.CoCreateEvents.setValue(source, source, {
            customMethod() {}, custommethod() {}
        }, "click"), /Ambiguous property/);
    }
});

test("$ bindings assign new and existing properties without falling back to attributes", async () => {
    const source = bindingSource("click.$customproperty", "updated");
    for (const initial of [{}, { customProperty: "old" }, { customProperty: undefined }]) {
        const reads = [];
        const target = Object.assign(initial, {
            getAttribute(name) { reads.push(name); return null; },
            setAttribute() { assert.fail("Must not write an attribute"); }
        });
        const key = Object.hasOwn(target, "customProperty") ? "customProperty" : "customproperty";
        await context.CoCreateEvents.setValue(source, source, target, "click");
        assert.equal(target[key], "updated");
        assert.equal(Object.hasOwn(target, "$customproperty"), false);
        assert.deepEqual(reads, ["set-data", "set-data"], "only assignment opt-out attributes are read");
    }
});

test("$ bindings can assign a function value to a new property without invoking it", async () => {
    const callback = () => assert.fail("Assigned function must not execute");
    const source = bindingSource("click.$callback", callback);
    const target = {};
    await context.CoCreateEvents.setValue(source, source, target, "click");
    assert.equal(target.callback, callback);
});

test("$undefined is passed to a method as undefined", async () => {
    let args;
    const source = {
        attributes: [{ name: "focus.$focus", value: "$undefined" }],
        getAttribute: () => undefined
    };
    const target = {
        focus(...received) {
            args = received;
        }
    };

    await context.CoCreateEvents.setValue(source, source, target, "focus");
    assert.deepEqual(args, [undefined]);
});

test("an explicit method attribute preserves a provided argument", async () => {
    let args;
    const source = {
        attributes: [{ name: "click.$method", value: "value" }],
        getAttribute: () => "value"
    };
    const target = {
        method(...received) {
            args = received;
        }
    };

    await context.CoCreateEvents.setValue(source, source, target, "click");
    assert.deepEqual(args, ["value"]);
});

test("insertAdjacentElement moves the queried element without reading its value", async () => {
    const movedElement = { id: "preview" };
    let query;
    let inserted;
    const attributes = [
        { name: "click.$insertAdjacentElement", value: "beforeend" },
        { name: "click-element", value: "$document #preview" }
    ];
    attributes.getNamedItem = name => attributes.find(attribute => attribute.name === name);
    context.queryElements = options => {
        query = options;
        return [movedElement];
    };
    const source = {
        attributes,
        getAttribute(name) {
            if (name === "click.$insertAdjacentElement") return "beforeend";
            if (name === "click-element") return "$document #preview";
            return null;
        },
        getValue() {
            throw new Error("insertAdjacentElement must use the element itself");
        }
    };
    const target = {
        insertAdjacentElement(position, element) {
            inserted = { position, element };
        }
    };

    await context.CoCreateEvents.setValue(source, source, target, "click");

    assert.equal(query.prefix, "click-");
    assert.equal(query.selector, "$document #preview");
    assert.deepEqual(inserted, { position: "beforeend", element: movedElement });
});

test("an empty method attribute preserves an empty-string argument", async () => {
    let args;
    const source = {
        attributes: [{ name: "click.$method", value: "" }],
        getAttribute: () => ""
    };
    const target = {
        method(...received) {
            args = received;
        }
    };

    await context.CoCreateEvents.setValue(source, source, target, "click");
    assert.deepEqual(args, [""]);
});

test("ordinary attributes never invoke same-named JavaScript methods", async () => {
    let calls = 0;
    const source = {
        attributes: [{ name: "input.save", value: "false" }],
        getAttribute: () => false
    };
    const target = {
        save() {
            calls++;
        }
    };

    await context.CoCreateEvents.setValue(source, source, target, "input");
    assert.equal(calls, 0);
    assert.equal(target.getAttribute("save"), "false");
});

test("an explicit $method binding can pass false intentionally", async () => {
    let args;
    const source = {
        attributes: [{ name: "input", value: '{"$method":false}' }],
        getAttribute: () => '{"$method":false}'
    };
    const target = {
        method(...received) {
            args = received;
        }
    };

    await context.CoCreateEvents.setValue(source, source, target, "input");
    assert.deepEqual(args, [false]);
});

function insertionSource(action, options = {}) {
    const entries = { [`input.$${action}`]: "beforeend", ...options };
    const attributes = Object.entries(entries).map(([name, value]) => ({ name, value }));
    attributes.getNamedItem = name => attributes.find(attribute => attribute.name === name);
    return {
        attributes,
        hasAttribute: name => Object.hasOwn(entries, name),
        getAttribute: name => entries[name] ?? null,
        getValue: () => "event source"
    };
}

test("HTML and text insertion prefer explicit input-value, including empty values", async () => {
    for (const action of ["insertAdjacentHTML", "insertAdjacentText"]) {
        for (const value of ["<span>Explicit content</span>", "", false, 0]) {
            const source = insertionSource(action, { "input-value": value, "input-element": "#other" });
            source.getValue = () => { throw new Error("Should not read the event source"); };
            context.queryElements = () => [{ getValue: () => "ignored selected element" }];
            let received;
            const target = { [action](position, content) { received = { position, content }; } };
            await context.CoCreateEvents.setValue(source, source, target, "input");
            assert.deepEqual(received, { position: "beforeend", content: value });
        }
    }
});

test("input-element supplies getValue content while the source element stays in place", async () => {
    const source = insertionSource("insertAdjacentHTML", { "input-element": "$parent $next" });
    const contentSource = { getValue: () => "<span>Copied chip</span>" };
    context.queryElements = ({ element, selector }) => {
        assert.equal(element, source);
        assert.equal(selector, "$parent $next");
        return [contentSource];
    };
    let content;
    await context.CoCreateEvents.setValue(source, source, {
        insertAdjacentHTML(position, value) { content = value; }
    }, "input");
    assert.equal(content, "<span>Copied chip</span>");
});

test("a missing input-element does not fall back to unrelated event-source content", async () => {
    const source = insertionSource("insertAdjacentHTML", { "input-element": "#missing" });
    context.queryElements = () => [];
    let calls = 0;
    await context.CoCreateEvents.setValue(source, source, {
        insertAdjacentHTML() { calls++; }
    }, "input");
    assert.equal(calls, 0);
});

test("insertion retains the event-source fallback and awaits asynchronous content", async () => {
    for (const explicit of [false, true]) {
        const source = insertionSource("insertAdjacentHTML", explicit
            ? { "input-value": Promise.resolve("asynchronous content") }
            : {});
        let content;
        await context.CoCreateEvents.setValue(source, source, {
            insertAdjacentHTML(position, value) { content = value; }
        }, "input");
        assert.equal(content, explicit ? "asynchronous content" : "event source");
    }
});

test("a changed checkbox state propagates after a previous input event", async () => {
    const listeners = new Map();
    const attributes = [{ name: "input", value: "" }];
    attributes.getNamedItem = () => null;
    const source = {
        type: "checkbox",
        isConnected: true,
        checked: true,
        attributes,
        getAttribute: () => null,
        addEventListener: (name, listener) => listeners.set(name, listener),
        removeEventListener() {},
        dispatchEvent(event) { listeners.get(event.type)?.(event); }
    };
    const events = context.CoCreateEvents;
    const states = [];
    source.addEventListener("inputEnd", () => states.push(source.checked));
    events.initElements([source], "input", ["input"]);
    const input = listeners.get("input");
    const waitForEnd = () => new Promise(resolve => {
        const previous = listeners.get("inputEnd");
        listeners.set("inputEnd", event => { previous?.(event); resolve(); });
    });
    let ended = waitForEnd();
    input({ currentTarget: source, type: "input", detail: { skip: false } });
    await ended;
    source.checked = false;
    ended = waitForEnd();
    input({ currentTarget: source, type: "input", detail: { skip: true } });
    await ended;
    input({ currentTarget: source, type: "input", detail: { skip: true } });
    await Promise.resolve();
    assert.deepEqual(states, [true, false]);
});

test("ordinary and explicit bindings distinguish an attribute from a same-named property", async () => {
    const target = { textContent: "original" };
    const ordinary = bindingSource("click.textcontent", "attribute");
    await context.CoCreateEvents.setValue(ordinary, ordinary, target, "click");
    assert.equal(target.textContent, "original");
    assert.equal(target.getAttribute("textcontent"), "attribute");
    const source = bindingSource("click.$textcontent", "property");
    await context.CoCreateEvents.setValue(source, source, target, "click");
    assert.equal(target.textContent, "property");
    assert.equal(target.getAttribute("textcontent"), "attribute");
});

test("explicit value operations preserve literal dollar expressions", async () => {
    const source = {};
    const attributes = new Map();
    const target = {
        getAttribute: key => attributes.get(key) ?? null,
        setAttribute: (key, value) => attributes.set(key, String(value))
    };
    await context.CoCreateEvents.execute({ name: "click", ops: [["title", "$this.id", "value"]] }, {
        source,
        eventRoot: source,
        eventSource: source,
        destinations: [target]
    });
    assert.equal(target.getAttribute("title"), "$this.id");
});
