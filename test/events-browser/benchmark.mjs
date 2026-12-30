import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "../..");
const require = createRequire(path.join(projectRoot, "package.json"));
const webpack = require("webpack");
const DEFAULT_PINS = {
    baselineElements: "2ce9a89b1624a2bb004b6fbcfe1400372387ecfc",
    baselineUtils: "2b1419cb0a147939fdea0dadba54ee5a69d4f10b",
    currentElements: "0879286e2b75229de240d1abc49fea7c276ac480",
    currentUtils: "19b96513c71f862bf83b3daa13a5f326321d3e1b"
};

function parseArgs(argv) {
    const values = { sizes: [100, 1000, 10000], runs: 5, warmups: 1 };
    for (let i = 0; i < argv.length; i++) {
        const key = argv[i];
        if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${key}`);
        const value = argv[++i];
        if (!value || value.startsWith("--")) throw new Error(`Missing value for ${key}`);
        const name = key.slice(2);
        if (name === "sizes") values.sizes = value.split(",").map(Number);
        else if (name === "runs" || name === "warmups") values[name] = Number(value);
        else if (["baseline-elements", "baseline-utils", "current-elements", "current-utils"].includes(name)) values[name] = path.resolve(value);
        else if (name.endsWith("-sha")) values[name] = value;
        else throw new Error(`Unknown option: ${key}`);
    }
    for (const name of ["baseline-elements", "baseline-utils", "current-elements", "current-utils"]) {
        if (!values[name]) throw new Error(`Required option missing: --${name}`);
    }
    if (!Number.isInteger(values.runs) || values.runs < 5) throw new Error("--runs must be an integer of at least 5");
    if (!Number.isInteger(values.warmups) || values.warmups < 1) throw new Error("--warmups must be an integer of at least 1");
    if (!values.sizes.length || values.sizes.some(size => !Number.isInteger(size) || size < 1)) throw new Error("--sizes must be positive integers");
    return values;
}

function gitHead(directory) {
    const result = require("node:child_process").execFileSync("git", ["-C", directory, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    return result;
}

function verifyRevision(directory, label, requested, defaultPin) {
    if (!existsSync(path.join(directory, "package.json"))) throw new Error(`${label} is not a package checkout: ${directory}`);
    const actual = gitHead(directory);
    const expected = requested || defaultPin;
    if (actual !== expected) throw new Error(`${label} revision mismatch: expected ${expected}, found ${actual}`);
    return actual;
}

const options = parseArgs(process.argv.slice(2));
const revisions = {
    baselineElements: verifyRevision(options["baseline-elements"], "baseline Elements", options["baseline-elements-sha"], DEFAULT_PINS.baselineElements),
    baselineUtils: verifyRevision(options["baseline-utils"], "baseline Utils", options["baseline-utils-sha"], DEFAULT_PINS.baselineUtils),
    currentElements: verifyRevision(options["current-elements"], "current Elements", options["current-elements-sha"], DEFAULT_PINS.currentElements),
    currentUtils: verifyRevision(options["current-utils"], "current Utils", options["current-utils-sha"], DEFAULT_PINS.currentUtils)
};

const output = await mkdtemp(path.join(os.tmpdir(), "cocreate-cp04-benchmark-"));
const variants = [
    { name: "baseline", elements: options["baseline-elements"], utils: options["baseline-utils"], oldResolver: true },
    { name: "current", elements: options["current-elements"], utils: options["current-utils"], oldResolver: false }
];
async function buildVariant(variant) {
    const entry = path.join(output, `${variant.name}-entry.js`);
    const attributeImport = variant.oldResolver
        ? `import { getAttribute } from ${JSON.stringify(path.join(variant.elements, "src/prototype/getAttribute.js"))};\n`
        : `import { getAttributeAsync } from ${JSON.stringify(path.join(variant.elements, "src/prototype/getAttribute.js"))};\n`;
    const attributeOption = variant.oldResolver ? "getAttribute" : "getAttributeAsync";
    const resolverImport = variant.oldResolver
        ? `import { resolveProperty } from ${JSON.stringify(path.join(variant.utils, "src/modules/object/resolveProperty.js"))};\n`
        : "";
    const resolverOption = variant.oldResolver ? ", resolveProperty" : "";
    await writeFile(entry, `
        import CoCreateEvents, { createEngine } from ${JSON.stringify(path.join(variant.elements, "src/events.js"))};
        import { getData, setData, queryElements } from ${JSON.stringify(path.join(variant.utils, "src/browser.js"))};
        import { evaluate } from "@cocreate/evaluate";
        ${attributeImport}
        ${resolverImport}
        CoCreateEvents.disconnect();
        window.CP04 = { createEngine, getData, setData, queryElements,
            dependencies: { queryElements, evaluate, ${attributeOption}${resolverOption} } };
    `);
    const config = {
        mode: "production", target: "web", entry: { [variant.name]: entry },
        output: { path: output, filename: "[name].bundle.js", iife: true },
        devtool: false,
        optimization: { minimize: true, splitChunks: false, runtimeChunk: false },
        resolve: {
            alias: { "@cocreate/utils$": path.join(variant.utils, "src/browser.js"), "@cocreate/utils/queryElements$": path.join(variant.utils, "src/modules/dom/queryElements.js"), "@cocreate/utils/file$": path.join(variant.utils, "src/modules/file/index.js") },
            modules: [path.join(projectRoot, "node_modules"), "node_modules"]
        },
        module: { rules: [{ test: /\.css$/, type: "asset/source" }] }
    };
    await new Promise((resolve, reject) => webpack(config, (error, stats) => {
        if (error || stats.hasErrors()) reject(error || new Error(stats.toString({ all: false, errors: true })));
        else resolve();
    }));
}

const html = `<!doctype html><meta charset="utf-8"><body></body>`;
const serve = createServer(async (request, response) => {
    const relative = decodeURIComponent(new URL(request.url, "http://localhost").pathname).replace(/^\/+/, "");
    if (!relative) { response.writeHead(200, { "content-type": "text/html" }); response.end(html); return; }
    const target = path.resolve(output, relative);
    if (!target.startsWith(output + path.sep)) { response.writeHead(403); response.end(); return; }
    try {
        const content = await readFile(target);
        response.writeHead(200, { "content-type": target.endsWith(".js") ? "text/javascript" : "text/html" });
        response.end(content);
    } catch { response.writeHead(404); response.end(); }
});

const phases = [
    "initialization", "collection", "collection-normalize", "direct-assignment",
    "event-execution", "multiple-operations", "multiple-destinations",
    "sync-method", "async-method", "listener-removal-disposal", "dom-removal-disposal"
];

async function measure(page, phase, size) {
    return page.evaluate(async ({ phase, size }) => {
        const { createEngine, getData, queryElements, dependencies } = window.CP04;
        const root = document.createElement("main");
        document.body.replaceChildren(root);
        const make = html => {
            const template = document.createElement("template");
            template.innerHTML = html;
            const element = template.content.firstElementChild;
            root.append(element);
            return element;
        };
        const time = async operation => {
            const start = performance.now();
            const value = await operation();
            return { ms: performance.now() - start, value };
        };
        let source;
        let targets = [];

        if (phase === "initialization") {
            for (let i = 0; i < size; i++) make('<button click click.title="a,b"></button>');
            const result = await time(() => createEngine(root, { ...dependencies, actions: { init() {} } }));
            const ok = result.value.elements.size === size;
            result.value.disconnect();
            return { ms: result.ms, ok };
        }
        if (phase === "collection" || phase === "collection-normalize") {
            targets = Array.from({ length: size }, () => make('<div collect.value="v"></div>'));
            const result = await time(() => getData({ elements: targets, prefix: "collect", normalize: phase === "collection-normalize" }));
            return { ms: result.ms, ok: Object.keys(result.value).length === 1 && result.value.value === "v" };
        }
        if (phase === "direct-assignment") {
            const engine = createEngine(root, { ...dependencies, actions: { init() {} } });
            const pairs = Array.from({ length: size }, () => [make('<button click click.$textContent="assigned"></button>'), make("<div></div>")]);
            const result = await time(async () => {
                for (const [from, to] of pairs) await engine.setValue(from, from, to, "click", []);
            });
            const ok = pairs.every(([, target]) => target.textContent === "assigned");
            engine.disconnect();
            return { ms: result.ms, ok };
        }
        if (["event-execution", "multiple-operations", "sync-method", "async-method"].includes(phase)) {
            const markup = phase === "event-execution" ? '<button click click.title="done"></button>'
                : phase === "multiple-operations" ? '<button click click.title="done" click.$textContent="done"></button>'
                    : '<button click click.$model.call="value"></button>';
            targets = Array.from({ length: size }, () => make(markup));
            if (phase === "sync-method") for (const element of targets) element.model = { call(value) { this.result = value; } };
            if (phase === "async-method") for (const element of targets) element.model = { call(value) { return Promise.resolve().then(() => { this.result = value; }); } };
            const engine = createEngine(root, { ...dependencies, actions: { init() {} } });
            const result = await time(async () => {
                const completions = targets.map(element => new Promise(resolve => element.addEventListener("clickEnd", resolve, { once: true })));
                for (const element of targets) element.click();
                await Promise.all(completions);
            });
            const ok = phase === "event-execution" ? targets.every(element => element.title === "done")
                : phase === "multiple-operations" ? targets.every(element => element.title === "done" && element.textContent === "done")
                    : targets.every(element => element.model.result === "value");
            engine.disconnect();
            return { ms: result.ms, ok };
        }
        if (phase === "multiple-destinations") {
            for (let i = 0; i < size; i++) make(`<div id="d${i}" class="dest"></div>`);
            source = make('<button click click-query="$document .dest[]" click.title="done"></button>');
            const engine = createEngine(root, { ...dependencies, actions: { init() {} } });
            const result = await time(async () => {
                const completion = new Promise(resolve => source.addEventListener("clickEnd", resolve, { once: true }));
                source.click();
                await completion;
            });
            const ok = [...root.querySelectorAll(".dest")].every(element => element.title === "done");
            engine.disconnect();
            return { ms: result.ms, ok };
        }
        if (phase === "listener-removal-disposal" || phase === "dom-removal-disposal") {
            for (let i = 0; i < size; i++) make('<button click click.title="done"></button>');
            const engine = createEngine(root, { ...dependencies, actions: { init() {} } });
            const result = await time(async () => {
                if (phase === "listener-removal-disposal") engine.disconnect();
                else {
                    root.replaceChildren();
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            });
            const ok = engine.elements.size === 0;
            engine.disconnect();
            return { ms: result.ms, ok };
        }
        throw new Error(`Unknown benchmark phase: ${phase}`);
    }, { phase, size });
}

let browser;
try {
    for (const variant of variants) await buildVariant(variant);
    await new Promise(resolve => serve.listen(0, "127.0.0.1", resolve));
    const chromiumRoot = path.join(process.env.HOME || os.homedir(), ".cache/ms-playwright");
    const browserPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
        (await import("node:fs")).readdirSync(chromiumRoot).filter(name => /^chromium-\d+$/.test(name))
            .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
            .map(name => path.join(chromiumRoot, name, "chrome-linux64/chrome")).find(existsSync);
    if (!browserPath) throw new Error("Chromium not found. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE.");
    browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });

    const results = { revisions, chromium: browserPath, runs: options.runs, warmups: options.warmups, measurements: {} };
    const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    for (const size of options.sizes) {
        results.measurements[size] = {};
        for (const phase of phases) {
            const row = results.measurements[size][phase] = {};
            for (const variant of variants) {
                const page = await browser.newPage();
                await page.goto(`http://127.0.0.1:${serve.address().port}/`);
                await page.addScriptTag({ url: `http://127.0.0.1:${serve.address().port}/${variant.name}.bundle.js` });
                const times = [];
                for (let i = 0; i < options.warmups + options.runs; i++) {
                    const trial = await measure(page, phase, size);
                    assert.equal(trial.ok, true, `${variant.name}/${phase}/${size} output mismatch`);
                    if (i >= options.warmups) times.push(trial.ms);
                }
                await page.close();
                row[variant.name] = { medianMs: median(times), minMs: Math.min(...times), maxMs: Math.max(...times), runsMs: times };
            }
            const base = row.baseline.medianMs;
            row.percentDifference = base === 0 ? null : (row.current.medianMs - base) / base * 100;
        }
    }
    console.log(JSON.stringify(results, null, 2));
} finally {
    await browser?.close();
    await new Promise(resolve => serve.close(resolve));
    await rm(output, { recursive: true, force: true });
}
