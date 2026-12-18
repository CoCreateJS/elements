import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const webpack = require("webpack");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = await mkdtemp(path.join(tmpdir(), "cocreate-state-candidate-"));
const config = {
    mode: "development",
    target: "web",
    entry: path.join(root, "test/state-candidate.browser-entry.js"),
    output: { path: output, filename: "candidate.js", iife: true },
    devtool: false,
    resolve: { modules: [path.join(root, "node_modules"), "node_modules"] }
};
const build = () => new Promise((resolve, reject) => webpack(config, (error, stats) => {
    if (error) return reject(error);
    if (stats.hasErrors()) return reject(new Error(stats.toString({ all: false, errors: true })));
    resolve();
}));
let browser;
const server = createServer(async (request, response) => {
    if (request.url === "/candidate.js") {
        response.setHeader("content-type", "text/javascript");
        response.end(await readFile(path.join(output, "candidate.js")));
        return;
    }
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>State candidate fixture</title><body></body>");
});

try {
    await build();
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const page = await browser.newPage();
    page.on("pageerror", error => { throw error; });
    await page.addInitScript(() => {
        const messages = [];
        const service = new EventTarget();
        service.controller = { postMessage: message => messages.push(message) };
        service.ready = Promise.resolve({ active: service.controller });
        Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: service });
        let dark = false;
        const media = new EventTarget();
        Object.defineProperty(media, "matches", { get: () => dark });
        window.matchMedia = () => media;
        window.__stateMessages = messages;
        window.__setDark = value => { dark = value; media.dispatchEvent(new Event("change")); };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.setContent(`<!doctype html><title>Original</title>
      <button id="source" state-on="click" state-controls="attrs,prop,method,value,multi,opted,templateTarget"
        state-query="#queryTarget" state='{"jsonOnly":"json","winner":"json","$assigned":"property","$MixedCase":"case-value"}'
        state.winner="dotted" state.$assigned="dotted-property"
        state.$value="new-value" state.$record="called" state-key="explicit">apply</button>
      <div id="attrs" title="old"></div>
      <div id="prop"></div>
      <div id="method"></div>
      <input id="value">
      <div id="multi" state-id="multi,multi-alias"></div>
      <div id="opted" set-data="false"></div>
      <div id="templateTarget" template></div>
      <div id="queryTarget"></div><div data-query-target></div>
      <div id="self" state state.self-value="self"></div>
      <button id="empty" state state-on="click"></button>`);
    await page.addScriptTag({ url: `${await page.evaluate(() => location.origin)}/candidate.js` });
    const result = await page.evaluate(async () => {
        const root = document;
        const source = document.querySelector("#source");
        source.getValue = async () => "explicit-value";
        const method = document.querySelector("#method");
        method.record = value => { method.called = value; };
        const input = document.querySelector("#value");
        input.setValue = async value => { await new Promise(resolve => setTimeout(resolve, 5)); input.value = value; };
        let persistedBeforeAssignment = false;
        const attrs = document.querySelector("#attrs");
        const set = attrs.setAttribute.bind(attrs);
        attrs.setAttribute = (name, value) => {
            persistedBeforeAssignment ||= !!sessionStorage.getItem("state");
            return set(name, value);
        };
        const state = createStateCandidate({ root, window });
        await state.init();
        await state.init();
        const initialHistoryLength = history.length;
        const finish = new Promise(resolve => source.addEventListener("stateEnd", resolve, { once: true }));
        source.click();
        await finish;
        const stored = JSON.parse(sessionStorage.getItem("state"));
        const before = {
            persistedBeforeAssignment,
            jsonOnly: attrs.getAttribute("jsonOnly"),
            winner: attrs.getAttribute("winner"),
            explicit: attrs.getAttribute("explicit"),
            property: document.querySelector("#prop").assigned,
            mixedCase: document.querySelector("#prop").MixedCase,
            method: method.called,
            value: input.value,
            queryUntouched: document.querySelector("#queryTarget").getAttribute("jsonOnly"),
            opted: document.querySelector("#opted").getAttribute("jsonOnly"),
            template: document.querySelector("#templateTarget").getAttribute("jsonOnly"),
            multiIds: [Object.hasOwn(stored, "multi"), Object.hasOwn(stored, "multi-alias")],
            messages: window.__stateMessages.slice()
        };
        before.activationHistoryDelta = history.length - initialHistoryLength;
        const querySource = document.createElement("button");
        querySource.id = "querySource";
        querySource.setAttribute("state", '{"queryValue":"query"}');
        querySource.setAttribute("state-query", "$document [data-query-target]");
        document.body.append(querySource);
        const queryMatches = queryStateCandidate({ element: querySource, prefix: "state-" })
            .map(element => element.getAttribute("data-query-target"));
        await state.activate(querySource);
        const queryTarget = document.querySelector("[data-query-target]").getAttribute("queryValue");
        await state.activate(document.querySelector("#self"));
        const selfValue = document.querySelector("#self").getAttribute("self-value");
        const beforeEmpty = history.length;
        await state.activate(document.querySelector("#empty"));
        const emptyHistoryDelta = history.length - beforeEmpty;
        const dynamic = document.createElement("div");
        dynamic.id = "attrs";
        document.body.append(dynamic);
        await new Promise(resolve => setTimeout(resolve, 30));
        const dynamicRestore = dynamic.getAttribute("winner");
        const historyBeforeDuplicate = history.length;
        const duplicateActivation = new Promise(resolve => source.addEventListener("stateEnd", resolve, { once: true }));
        source.click();
        await duplicateActivation;
        const duplicateHistoryDelta = history.length - historyBeforeDuplicate;
        await state.write({ attrs: { $unset: ["winner", "jsonOnly"] } });
        const unset = { winner: attrs.getAttribute("winner"), jsonOnly: attrs.getAttribute("jsonOnly") };
        const waitSync = () => new Promise(resolve => setTimeout(resolve, 0));
        window.dispatchEvent(new Event("focus"));
        await waitSync();
        const syncTimeline = { focus: window.__stateMessages.at(-1) };
        document.dispatchEvent(new Event("visibilitychange"));
        await waitSync();
        syncTimeline.visibility = window.__stateMessages.at(-1);
        window.dispatchEvent(new Event("pageshow"));
        await waitSync();
        syncTimeline.pageshow = window.__stateMessages.at(-1);
        navigator.serviceWorker.dispatchEvent(new Event("controllerchange"));
        await waitSync();
        syncTimeline.controller = window.__stateMessages.at(-1);
        window.__setDark(true);
        await waitSync();
        syncTimeline.theme = window.__stateMessages.at(-1);
        const entriesBeforePop = history.length;
        const prior = { sessionState: JSON.stringify({ attrs: { title: "back" } }), title: "Back" };
        window.dispatchEvent(new PopStateEvent("popstate", { state: prior }));
        await new Promise(resolve => setTimeout(resolve, 20));
        syncTimeline.history = window.__stateMessages.at(-1);
        const pop = { title: document.title, attrTitle: attrs.getAttribute("title"), stored: sessionStorage.getItem("state") };
        const nativeTarget = document.createElement("div");
        nativeTarget.id = "nativeTarget";
        const nativeSource = document.createElement("input");
        nativeSource.id = "nativeSource";
        nativeSource.setAttribute("state", '{"eventValue":"native"}');
        nativeSource.setAttribute("state-on", "input,change");
        nativeSource.setAttribute("state-controls", "nativeTarget");
        document.body.append(nativeTarget, nativeSource);
        await new Promise(resolve => setTimeout(resolve, 10));
        const fire = async type => {
            const done = new Promise(resolve => nativeSource.addEventListener("stateEnd", resolve, { once: true }));
            nativeSource.dispatchEvent(new Event(type));
            await done;
        };
        await fire("input");
        const inputEventValue = nativeTarget.getAttribute("eventValue");
        await fire("change");
        const changeEventValue = nativeTarget.getAttribute("eventValue");
        const frame = document.createElement("iframe");
        frame.srcdoc = '<!doctype html><div data-target></div>';
        document.body.append(frame);
        await new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
        const crossSource = document.createElement("button");
        crossSource.id = "crossSource";
        crossSource.setAttribute("state", '{"crossValue":"frame"}');
        crossSource.setAttribute("state-query", "$document #frame $contentDocument [data-target]");
        frame.id = "frame";
        document.body.append(crossSource);
        await state.activate(crossSource);
        const crossDocumentValue = frame.contentDocument.querySelector("[data-target]").getAttribute("crossValue");
        await state.write({ attrs: { historyKey: "one" } }, { title: "One" });
        await state.write({ attrs: { historyKey: "two" } }, { title: "Two" });
        const travel = async direction => {
            const popped = new Promise(resolve => window.addEventListener("popstate", resolve, { once: true }));
            history[direction]();
            await popped;
            await new Promise(resolve => setTimeout(resolve, 10));
            return { title: document.title, value: attrs.getAttribute("historyKey") };
        };
        const actualBack = await travel("back");
        const actualForward = await travel("forward");
        state.dispose();
        const count = window.__stateMessages.length;
        window.dispatchEvent(new Event("focus"));
        return { before, queryMatches, queryTarget, selfValue, emptyHistoryDelta, dynamicRestore, duplicateHistoryDelta,
            unset, syncTimeline, entriesBeforePop, pop, inputEventValue, changeEventValue, crossDocumentValue,
            actualBack, actualForward,
            disposedSyncCount: window.__stateMessages.length - count };
    });
    assert.equal(result.before.persistedBeforeAssignment, true);
    assert.equal(result.before.activationHistoryDelta, 1, "repeated init must not duplicate listeners");
    assert.equal(result.before.jsonOnly, "json");
    assert.equal(result.before.winner, "dotted");
    assert.equal(result.before.explicit, "explicit-value");
    assert.equal(result.before.property, "dotted-property");
    assert.equal(result.before.mixedCase, "case-value");
    assert.equal(result.before.method, "called");
    assert.equal(result.before.value, "new-value");
    assert.equal(result.before.queryUntouched, null, "controls take precedence over query");
    assert.equal(result.before.opted, null);
    assert.equal(result.before.template, null);
    assert.deepEqual(result.before.multiIds, [true, true]);
    assert.deepEqual(result.queryMatches, [""]);
    assert.equal(result.queryTarget, "query");
    assert.equal(result.selfValue, "self");
    assert.equal(result.emptyHistoryDelta, 0);
    assert.equal(result.dynamicRestore, "dotted");
    assert.equal(result.duplicateHistoryDelta, 1, "candidate currently records an identical repeated activation");
    assert.deepEqual(result.unset, { winner: null, jsonOnly: null });
    for (const [event, sync] of Object.entries(result.syncTimeline))
        assert.equal(sync.action, "setActiveState", `${event} should synchronize state`);
    assert.equal(Object.hasOwn(JSON.parse(result.syncTimeline.theme.state).attrs, "winner"), false);
    assert.equal(result.syncTimeline.theme.theme, "dark");
    assert.equal(result.pop.title, "Back");
    assert.equal(result.pop.attrTitle, "back");
    assert.equal(result.inputEventValue, "native");
    assert.equal(result.changeEventValue, "native");
    assert.equal(result.crossDocumentValue, "frame");
    assert.deepEqual(result.actualBack, { title: "One", value: "one" });
    assert.deepEqual(result.actualForward, { title: "Two", value: "two" });
    assert.equal(result.disposedSyncCount, 0);
    console.log("State candidate browser:", JSON.stringify(result));
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await rm(output, { recursive: true, force: true });
}
