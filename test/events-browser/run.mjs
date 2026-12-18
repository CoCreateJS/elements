import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const webpack = require("webpack");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixtures = path.join(root, "test/events-browser/fixtures/v7");
const archiveTest = await readFile(path.join(fixtures, "isolated.html"), "utf8");
const chromiumRoot = path.join(process.env.HOME || "/home/ubuntu", ".cache/ms-playwright");
const browserPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    readdirSync(chromiumRoot).filter(name => /^chromium-\d+$/.test(name))
        .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
        .map(name => path.join(chromiumRoot, name, "chrome-linux64/chrome"))
        .find(existsSync);
if (!browserPath) throw new Error("Chromium is not installed; set PLAYWRIGHT_CHROMIUM_EXECUTABLE.");

const output = await mkdtemp(path.join(tmpdir(), "cocreate-events-v7-"));
const rewrittenEntry = path.join(fixtures, "rewritten-entry.js");
const editorEntry = path.join(fixtures, "editor-integration-entry.js");
const isolatedEntry = path.join(fixtures, "isolated-entry.js");
const config = {
    mode: "development",
    target: "web",
    entry: { rewritten: rewrittenEntry, editorIntegration: editorEntry, isolated: isolatedEntry },
    output: { path: output, filename: "[name].bundle.js", chunkFilename: "[name].chunk.js", publicPath: "auto", iife: true },
    devtool: false,
    optimization: { minimize: false, splitChunks: false, runtimeChunk: false },
    resolve: {
        modules: [path.join(root, "node_modules"), path.resolve(root, "../../app/node_modules"), "node_modules"],
        alias: {
            "@cocreate/editor": path.resolve(root, "../editor/src/index.js"),
            "@cocreate/element-prototype$": path.resolve(root, "src/prototype/index.js")
        }
    },
    module: { rules: [{ test: /\.css$/, type: "asset/source" }] }
};

function build() {
    return new Promise((resolve, reject) => webpack(config, (error, stats) => {
        if (error) return reject(error);
        if (stats.hasErrors()) return reject(new Error(stats.toString({ all: false, errors: true })));
        resolve(stats.toJson({ all: false, assets: true, modules: false }));
    }));
}

const summary = { browser: browserPath, isolated: {}, integration: { failures: [] } };
const check = (label, actual, expected) => {
    try { assert.deepEqual(actual, expected); }
    catch (error) { summary.integration.failures.push({ label, actual, expected, error: error.message }); }
};
let browser;
const server = createServer(async (request, response) => {
    const relative = decodeURIComponent(new URL(request.url, "http://localhost").pathname).replace(/^\/+/, "");
    if (!relative) {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><meta charset=utf-8><title>Events integration test</title>");
        return;
    }
    const target = path.resolve(output, relative);
    if (!target.startsWith(output + path.sep)) { response.writeHead(403); response.end(); return; }
    try {
        const content = await readFile(target);
        response.writeHead(200, { "content-type": target.endsWith(".js") ? "text/javascript" : "application/octet-stream" });
        response.end(content);
    } catch { response.writeHead(404); response.end(); }
});
try {
    const built = await build();
    summary.bundles = built.assets;
    const rewrittenBundle = await readFile(path.join(output, "rewritten.bundle.js"), "utf8");
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const serverUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: browserPath, headless: true,
        args: ["--no-sandbox", "--disable-dev-shm-usage"] });

    // The 50 migrated regression cases run against the current isolated rewrite engine.
    {
        const page = await browser.newPage();
        const isolatedErrors = [];
        const isolatedNetworkErrors = [];
        page.on("pageerror", error => isolatedErrors.push(error.message));
        page.on("console", message => {
            if (message.type() === "error") isolatedErrors.push(`console: ${message.text()}`);
        });
        page.on("requestfailed", request => isolatedNetworkErrors.push(`${request.url()}: ${request.failure()?.errorText}`));
        page.on("response", response => {
            if (response.status() >= 400) isolatedNetworkErrors.push(`${response.status()} ${response.url()}`);
        });
        await page.goto(serverUrl);
        const inline = archiveTest
            .replace("import {createEngine} from './engine.mjs';", "const {createEngine}=window.CoCreateIsolated;")
            .replace("<script type=module>", `<script src="${serverUrl}/isolated.bundle.js"></script><script type=module>`);
        // The fixture uses top-level await for sequential event completion. Do not
        // make setContent wait for its load event; observe completion below instead.
        await page.setContent(inline, { timeout: 10000, waitUntil: "domcontentloaded" });
        try {
            await page.waitForFunction("document.querySelector('#results')?.textContent.length > 0", null, { timeout: 15000 });
        } catch (error) {
            const state = await page.evaluate(() => ({ isolated: !!window.CoCreateIsolated,
                title: document.title, results: document.querySelector("#results")?.textContent || "missing",
                queryMatches: window.__queryDiagnostic, step: window.__step,
                body: document.body?.innerHTML.slice(0, 240) || "missing" }));
            throw new Error(`${error.message}; state: ${JSON.stringify(state)}; isolated errors: ${isolatedErrors.join(" | ") || "none"}; network: ${isolatedNetworkErrors.join(" | ") || "none"}`);
        }
        const results = JSON.parse(await page.locator("#results").innerText());
        const failed = results.filter(result => !result.pass);
        assert.equal(results.length, 50);
        summary.isolated = { total: results.length, passed: results.length - failed.length, failed };
        console.log("isolated", JSON.stringify(summary.isolated));
        await page.close();
    }

    // The App's lazy-loaded Editor package is loaded here as it is in CoCreate App,
    // then Events resolves its public getStoredEditorDetails API through CoCreate.editor.
    {
        const page = await browser.newPage();
        await page.goto(serverUrl);
        await page.setContent(`<!doctype html><div id="editor-root" editor="dom"><p id="editor-target">hello</p></div>
            <button id="insert" event="click" click-query="$document #editor-target" click.$insertAdjacentText="beforeend" click-value=" world"></button>`);
        const editorErrors = [];
        page.on("console", message => { if (message.type() === "error") editorErrors.push("console: " + message.text()); });
        page.on("pageerror", error => editorErrors.push(error.message));
        await page.addScriptTag({ url: `${serverUrl}/editorIntegration.bundle.js` });
        const result = await page.evaluate(async () => {
            const root = document.querySelector("#editor-root");
            await window.CoCreate.editor.init(root);
            const details = window.CoCreate.editor.getStoredEditorDetails(root);
            const target = document.querySelector("#editor-target");
            const detail = details?.find(item => item.liveNode === target || item.element === target);
            window.__sourceEvents = []; root.addEventListener("editor-source-change", event => window.__sourceEvents.push(event.detail));
            document.querySelector("#insert").click();
            await new Promise(resolve => setTimeout(resolve, 100));
            return { details: Array.isArray(details), detailFound: !!detail, insertionPoint: detail?.getInsertionPoint?.("beforeend")?.offset,
                rootUpdate: typeof root.editor?.updateText, plan: window.CoCreateEventsUnderTest.elements.get(document.querySelector("#insert")), targetText: target.textContent, sourceEvents: window.__sourceEvents, eventName: document.querySelector("#insert").getAttribute("event"), value: document.querySelector("#insert").getAttribute("click-value"), api: typeof window.CoCreate.editor.getStoredEditorDetails };
        });
        result.errors = editorErrors;
        console.log("editor", JSON.stringify(result));
        assert.equal(result.targetText, "hello world");
        summary.integration.editor = result;
        await page.close();
    }

    // Regression coverage: per-element event override/update and public methods.
    {
        const page = await browser.newPage();
        page.on("console", message => { if (message.type() === "log") console.log("compat browser", message.text()); });
        page.on("pageerror", error => console.log("compat pageerror", error.message));
        await page.setContent("<!doctype html><button id='override' event='ping' ping-on='ping' ping ping.title='one,two'></button><button id='manual' event='manual' manual manual.title='first,second'></button>");
        await page.addScriptTag({ url: `${serverUrl}/isolated.bundle.js` });
        await page.evaluate(() => { window.engine = window.CoCreateIsolated.createEngine(document, { actions: { init() {} } }); });
        const result = await page.evaluate(async () => {
            const mark = value => console.log(value);
            const engine = window.engine, override = document.querySelector("#override"), manual = document.querySelector("#manual");
            override.click(); const ignored = override.title;
            const end = element => new Promise(resolve => element.addEventListener("pingEnd", resolve, { once: true }));
            let completed = end(override);
            mark("ping one"); override.dispatchEvent(new Event("ping")); await completed; const first = override.title;
            override.setAttribute("ping-on", "keydown"); await new Promise(resolve => setTimeout(resolve, 0));
            override.dispatchEvent(new Event("ping")); const staleIgnored = override.title;
            completed = end(override);
            mark("keydown"); override.dispatchEvent(new Event("keydown")); await completed; const second = override.title;
            mark("direct setValue"); await engine.setValue(manual, manual, manual, "manual", []); const direct = manual.title;
            const next = engine.__getNextValue(["a", "b"], "a", false);
            const hasMap = engine.elements instanceof Map && engine.elements.has(manual);
            return { ignored, first, staleIgnored, second, direct, next, hasMap };
        });
        assert.deepEqual(result, { ignored: "", first: "one", staleIgnored: "one", second: "two", direct: "first", next: "b", hasMap: true });
        summary.compatibility = result;
        console.log("compatibility", JSON.stringify(result));
        await page.close();
    }

    // Exercise the bundled client with its real local Evaluate, Actions, Observer,
    // Utils, and the Elements Prototype dependencies.
    {
        const page = await browser.newPage();
        await page.setContent(`<!doctype html>
          <button id="direct" click click.title="$this.id"></button>
          <button id="action" actions="click" click click.title="action-ran"></button>
          <button id="ast" click='{"title":"$this.id"}'></button>
          <div id="observed" observe-selector=".v7-observe-target" observe observe.title="observed"></div>
          <input id="element-prototype" change change.$value="through-prototype">`);
        await page.addScriptTag({ content: rewrittenBundle });
        await page.evaluate(() => {
            document.querySelector("#direct").click();
            document.querySelector("#action").click();
            document.querySelector("#ast").click();
            document.querySelector("#element-prototype").dispatchEvent(new Event("change"));
            const target = document.createElement("div"); target.className = "v7-observe-target"; document.body.append(target);
        });
        try {
            await page.waitForFunction(() =>
                document.querySelector("#direct").title === "direct" &&
                document.querySelector("#action").title === "action-ran" &&
                document.querySelector("#ast").title === "ast" &&
                document.querySelector("#element-prototype").value === "through-prototype" &&
                document.querySelector("#observed").title === "observed", null, { timeout: 10000 });
        } catch (error) {
            const state = await page.evaluate(() => Object.fromEntries(["direct", "action", "ast", "element-prototype", "observed"]
                .map(id => { const element = document.getElementById(id); return [id, { title: element.title, value: element.value }]; })));
            summary.integration.failures.push({ label: "bundled client completion", error: error.message, state });
        }
        summary.integration.client = await page.evaluate(() => ({
            direct: document.querySelector("#direct").title,
            action: document.querySelector("#action").title,
            evaluate: document.querySelector("#ast").title,
            elementPrototype: document.querySelector("#element-prototype").value,
            observer: document.querySelector("#observed").title,
            exposedMethods: ["init", "initPrefix", "initElements", "_initObserver", "_initResizeObserver",
                "_initIntersectionObserver", "__updateElements", "setValue", "__getNextValue"].filter(key =>
                typeof window.CoCreateEventsUnderTest[key] === "function")
        }));
        check("bundled direct assignment", summary.integration.client.direct, "direct");
        check("bundled action assignment", summary.integration.client.action, "action-ran");
        check("bundled JSON expression", summary.integration.client.evaluate, "ast");
        check("bundled Elements Prototype value", summary.integration.client.elementPrototype, "through-prototype");
        check("bundled observer", summary.integration.client.observer, "observed");
        check("bundled exposed methods", summary.integration.client.exposedMethods.length, 9);
        console.log("client", JSON.stringify(summary.integration.client));
        await page.close();
    }


    // Rewrite-specific contracts with actual bundled dependencies.
    {
        const page = await browser.newPage();
        await page.setContent(`<!doctype html>
          <input id="source">
          <p id="reverse" input-target="$document #source" input.$textContent="$value"></p>
          <button id="once" event="ready" ready-once="fixture.ready" ready.title="first,second"></button>
          <button id="ordinary" click.textcontent="attribute"></button>
          <button id="explicit" click="" click.$textContent="property"></button>
          <button id="boolean" click.disabled="true,false"></button>
          <button id="trigger" click-query="$document #destination" click.$textContent="updated"></button>
          <p id="destination"></p>`);
        await page.addScriptTag({ content: rewrittenBundle });
        await page.evaluate(async () => {
            const source = document.querySelector("#source");
            source.value = "reverse value";
            source.dispatchEvent(new Event("input", { bubbles: true }));
            document.querySelector("#ordinary").click();
            document.querySelector("#explicit").click();
            document.querySelector("#trigger").click();
            document.querySelector("#boolean").click();
            await window.CoCreate.emit("fixture.ready", { await: true });
            await window.CoCreate.emit("fixture.ready", { await: true });
        });
        await page.waitForFunction(() =>
            document.querySelector("#reverse").textContent === "reverse value" &&
            document.querySelector("#once").title === "first" &&
            document.querySelector("#explicit").textContent === "property" &&
            document.querySelector("#destination").textContent === "updated" &&
            document.querySelector("#boolean").disabled, null, { timeout: 10000 });
        const result = await page.evaluate(async () => {
            const ordinary = document.querySelector("#ordinary");
            const once = document.querySelector("#once");
            once.remove();
            await new Promise(resolve => setTimeout(resolve, 0));
            await window.CoCreate.emit("fixture.ready", { await: true });
            return {
                undiscovered: ordinary.getAttribute("textcontent") === null,
                propertyIndependent: document.querySelector("#explicit").getAttribute("textcontent") === null,
                once: once.title,
                removed: !window.CoCreateEventsUnderTest.elements.has(once)
            };
        });
        check("rewrite contracts", result, { undiscovered: false, propertyIndependent: true, once: "first", removed: true });
        summary.integration.rewriteContracts = result;
        console.log("rewriteContracts", JSON.stringify(result));
        await page.close();
    }

    // Explicit controls use shared collection and assignment.
    {
        const page = await browser.newPage();
        await page.setContent(`<!doctype html>
          <button id="controls" click-controls="first, missing, second, first" click-query="#ignored" click.title="one,two" click.$textContent="updated"></button>
          <p id="first" key="title"></p><p id="second"></p><p id="ignored"></p>
          <button id="whole" click-key="{}" click.title="lower"></button>`);
        await page.addScriptTag({ content: rewrittenBundle });
        const result = await page.evaluate(async () => {
            const whole = document.getElementById("whole");
            whole.getValue = () => ({ title: "higher" });
            for (const button of [document.getElementById("controls"), whole]) {
                const done = new Promise(resolve => button.addEventListener("clickEnd", resolve, { once: true }));
                button.click();
                await done;
            }
            return ["first", "second", "ignored", "whole"].map(id => {
                const element = document.getElementById(id);
                return [element.title, element.textContent];
            });
        });
        check("shared-data controls", result, [["one", "updated"], ["one", "updated"], ["", ""], ["higher", ""]]);
        summary.integration.sharedData = result;
        console.log("sharedData", JSON.stringify(result));
        await page.close();
    }

    // A disposed declaration must stop after a pending operation settles.
    {
        const page = await browser.newPage();
        await page.setContent(`<button click click.$pause="start" click.title="finished"></button>`);
        await page.addScriptTag({ url: `${serverUrl}/isolated.bundle.js` });
        await page.evaluate(() => { window.engine = window.CoCreateIsolated.createEngine(document); });
        const result = await page.evaluate(async () => {
            const button = document.querySelector("button");
            const { engine } = window;
            let completed = 0;
            let release;
            let markStarted;
            let started = new Promise(resolve => { markStarted = resolve; });
            button.pause = () => new Promise(resolve => { release = resolve; markStarted(); });
            button.addEventListener("clickEnd", () => completed++);

            const live = engine.__updateElements(button, "click");
            await started;
            const before = { title: button.title, completed };
            release();
            await live;
            const after = { title: button.title, completed };

            button.title = "";
            started = new Promise(resolve => { markStarted = resolve; });
            const stale = engine.__updateElements(button, "click");
            await started;
            button.remove();
            await Promise.resolve(); // The removal observer disposes the declaration.
            const disposed = !engine.elements.has(button);
            release();
            await stale;
            return { before, after, disposed, stale: { title: button.title, completed } };
        });
        check("disposal", result, {
            before: { title: "", completed: 0 },
            after: { title: "finished", completed: 1 },
            disposed: true,
            stale: { title: "", completed: 1 }
        });
        console.log("disposal", JSON.stringify(result));
        summary.integration.disposal = result;
        await page.close();
    }

    console.log(JSON.stringify(summary, null, 2));
    assert.deepEqual(summary.isolated.failed, []);
    assert.deepEqual(summary.integration.failures, []);
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await rm(output, { recursive: true, force: true });
}
