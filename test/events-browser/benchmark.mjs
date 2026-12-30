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
    baselineElements: "5b6e34d13800d4295fa719a4640ea4cff6b144a3",
    baselineUtils: "3a6d3f004ba3de627fb6091e035d8f6cc85070fb",
    currentElements: null,
    currentUtils: "3a6d3f004ba3de627fb6091e035d8f6cc85070fb"
};
const phaseNames = ["literal-events", "expression-events", "mixed-events", "multiple-elements", "repeated-events"];

function parseArgs(argv) {
    const values = { sizes: [100, 1000, 10000], runs: 5, warmups: 1, phases: phaseNames };
    for (let i = 0; i < argv.length; i++) {
        const key = argv[i];
        if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${key}`);
        const value = argv[++i];
        if (!value || value.startsWith("--")) throw new Error(`Missing value for ${key}`);
        const name = key.slice(2);
        if (name === "sizes") values.sizes = value.split(",").map(Number);
        else if (name === "phases") values.phases = value.split(",");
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
    if (!values.phases.length || values.phases.some(phase => !phaseNames.includes(phase))) throw new Error(`--phases must be selected from: ${phaseNames.join(", ")}`);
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
    if (!expected) throw new Error(`${label} revision SHA is required`);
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
    { name: "baseline", elements: options["baseline-elements"], utils: options["baseline-utils"] },
    { name: "current", elements: options["current-elements"], utils: options["current-utils"] }
];
async function buildVariant(variant) {
    const entry = path.join(output, `${variant.name}-entry.js`);
    await writeFile(entry, `
        import CoCreateEvents, { createEngine } from ${JSON.stringify(path.join(variant.elements, "src/events.js"))};
        import { getData, setData, queryElements } from ${JSON.stringify(path.join(variant.utils, "src/browser.js"))};
        import { evaluate } from "@cocreate/evaluate";
        import { getAttributeAsync } from ${JSON.stringify(path.join(variant.elements, "src/prototype/getAttribute.js"))};
        CoCreateEvents.disconnect();
        window.CP04 = { createEngine, getData, setData, queryElements,
            dependencies: { queryElements, evaluate, getAttributeAsync } };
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

async function measure(page, phase, size) {
    return page.evaluate(async ({ phase, size }) => {
        const { createEngine, dependencies } = window.CP04;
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
        let targets = [];
        if (["literal-events", "expression-events", "mixed-events", "multiple-elements"].includes(phase)) {
            const markup = phase === "literal-events" ? '<button click click.title="done"></button>'
                : phase === "expression-events" ? '<button click click.title="$this.id"></button>'
                    : phase === "mixed-events" ? '<button click click.title="done" click.$textContent="$this.id"></button>'
                        : '<button click click.title="done"></button>';
            targets = Array.from({ length: size }, (_, index) => {
                const element = make(markup);
                element.id = `event-${index}`;
                return element;
            });
            const engine = createEngine(root, { ...dependencies, actions: { init() {} } });
            const result = await time(async () => {
                const completions = targets.map(element => new Promise(resolve => element.addEventListener("clickEnd", resolve, { once: true })));
                for (const element of targets) element.click();
                await Promise.all(completions);
            });
            const ok = phase === "expression-events" ? targets.every(element => element.title === element.id)
                : phase === "mixed-events" ? targets.every(element => element.title === "done" && element.textContent === element.id)
                    : targets.every(element => element.title === "done");
            engine.disconnect();
            return { ms: result.ms, ok, completedAssignments: size * (phase === "mixed-events" ? 2 : 1) };
        }
        if (phase === "repeated-events") {
            const source = make('<button click click.title="done"></button>');
            const engine = createEngine(root, { ...dependencies, actions: { init() {} } });
            const result = await time(async () => {
                for (let i = 0; i < size; i++) {
                    const completion = new Promise(resolve => source.addEventListener("clickEnd", resolve, { once: true }));
                    source.click();
                    await completion;
                }
            });
            const ok = source.title === "done";
            engine.disconnect();
            return { ms: result.ms, ok, completedAssignments: size };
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

    const results = { revisions, chromium: browserPath, runs: options.runs, warmups: options.warmups, order: "alternating per trial", measurements: {} };
    const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    for (const size of options.sizes) {
        results.measurements[size] = {};
        for (const phase of options.phases) {
            const row = results.measurements[size][phase] = {};
            const pages = {};
            const times = Object.fromEntries(variants.map(variant => [variant.name, []]));
            let completedAssignments;
            for (const variant of variants) {
                const page = await browser.newPage();
                await page.goto(`http://127.0.0.1:${serve.address().port}/`);
                await page.addScriptTag({ url: `http://127.0.0.1:${serve.address().port}/${variant.name}.bundle.js` });
                pages[variant.name] = page;
            }
            for (let i = 0; i < options.warmups + options.runs; i++) {
                const order = i % 2 ? [...variants].reverse() : variants;
                for (const variant of order) {
                    const trial = await measure(pages[variant.name], phase, size);
                    assert.equal(trial.ok, true, `${variant.name}/${phase}/${size} output mismatch`);
                    if (trial.completedAssignments !== undefined) {
                        completedAssignments ??= trial.completedAssignments;
                        assert.equal(trial.completedAssignments, completedAssignments);
                    }
                    if (i >= options.warmups) times[variant.name].push(trial.ms);
                }
            }
            for (const page of Object.values(pages)) await page.close();
            for (const variant of variants) {
                const measured = times[variant.name];
                const medianMs = median(measured);
                row[variant.name] = {
                    medianMs,
                    minMs: Math.min(...measured),
                    maxMs: Math.max(...measured),
                    runsMs: measured,
                    completedAssignments,
                    assignmentsPerSecond: completedAssignments === undefined ? null : Math.round(completedAssignments * 1000 / medianMs)
                };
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
