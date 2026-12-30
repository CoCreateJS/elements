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
const { SourceMapConsumer } = require("source-map");
const args = Object.fromEntries(process.argv.slice(2).map((value, index, all) => value.startsWith("--") ? [value.slice(2), all[index + 1]] : null).filter(Boolean));
for (const key of ["elements", "utils"]) if (!args[key]) throw new Error(`Provide --${key} path`);
const size = Number(args.size || 10000);
const phase = args.phase || "event-execution";
assert(Number.isInteger(size) && size > 0);
if (!["event-execution", "sync-method", "async-method"].includes(phase)) throw new Error("--phase must be event-execution, sync-method or async-method");
const git = (cwd, ...cmd) => require("node:child_process").execFileSync("git", ["-C", cwd, ...cmd], { encoding: "utf8" }).trim();
const revision = { elements: git(args.elements, "rev-parse", "HEAD"), utils: git(args.utils, "rev-parse", "HEAD") };
if (args["elements-sha"] && revision.elements !== args["elements-sha"]) throw new Error(`Elements SHA mismatch: ${revision.elements}`);
if (args["utils-sha"] && revision.utils !== args["utils-sha"]) throw new Error(`Utils SHA mismatch: ${revision.utils}`);
const temp = await mkdtemp(path.join(os.tmpdir(), "cocreate-cp04-profile-"));
const entry = path.join(temp, "entry.js");
await writeFile(entry, `
import CoCreateEvents, { createEngine } from ${JSON.stringify(path.join(args.elements, "src/events.js"))};
import { getData, setData, queryElements } from ${JSON.stringify(path.join(args.utils, "src/browser.js"))};
import { evaluate } from "@cocreate/evaluate";
import { getAttributeAsync } from ${JSON.stringify(path.join(args.elements, "src/prototype/getAttribute.js"))};
import { resolveProperty } from ${JSON.stringify(path.join(args.utils, "src/modules/object/resolveProperty.js"))};
CoCreateEvents.disconnect();
window.CP04 = { createEngine, getData, setData, queryElements, dependencies: { queryElements, evaluate, getAttributeAsync, resolveProperty } };
`);
const config = { mode: "development", devtool: "source-map", target: "web", entry, output: { path: temp, filename: "profile.bundle.js", iife: true }, optimization: { splitChunks: false, runtimeChunk: false }, resolve: { alias: { "@cocreate/utils$": path.join(args.utils, "src/browser.js"), "@cocreate/utils/queryElements$": path.join(args.utils, "src/modules/dom/queryElements.js"), "@cocreate/utils/file$": path.join(args.utils, "src/modules/file/index.js") }, modules: [path.join(projectRoot, "node_modules"), "node_modules"] }, module: { rules: [{ test: /\.css$/, type: "asset/source" }] } };
await new Promise((resolve, reject) => webpack(config, (error, stats) => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve()));
const server = createServer(async (req, res) => {
    const relative = decodeURIComponent(new URL(req.url, "http://localhost").pathname).replace(/^\/+/, "");
    if (!relative) { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><meta charset=utf-8>"); return; }
    const file = path.resolve(temp, relative);
    if (!file.startsWith(temp + path.sep)) { res.writeHead(403); res.end(); return; }
    try { const content = await readFile(file); res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/html" }); res.end(content); }
    catch { res.writeHead(404); res.end(); }
});
let browser;
try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const chromiumRoot = path.join(process.env.HOME || os.homedir(), ".cache/ms-playwright");
    const browserPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (await import("node:fs")).readdirSync(chromiumRoot).filter(name => /^chromium-\d+$/.test(name)).sort((a,b) => Number(b.slice(9))-Number(a.slice(9))).map(name => path.join(chromiumRoot,name,"chrome-linux64/chrome")).find(existsSync);
    if (!browserPath) throw new Error("Chromium not found; set PLAYWRIGHT_CHROMIUM_EXECUTABLE");
    browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.addScriptTag({ url: `http://127.0.0.1:${server.address().port}/profile.bundle.js` });
    await page.evaluate(({ size, phase }) => {
        const root = document.createElement("main"); document.body.append(root);
        const template = phase === "event-execution" ? '<button click click.title="done"></button>' : '<button click click.$model.call="value"></button>';
        for (let i=0;i<size;i++) { const element=document.createElement("div"); element.innerHTML=template; const button=element.firstElementChild; if (phase !== "event-execution") button.model={call(value) { return phase === "async-method" ? Promise.resolve().then(()=>{this.result=value;}) : (this.result=value); }}; root.append(button); }
        window.profileButtons=[...root.querySelectorAll("button")]; window.profileEngine=window.CP04.createEngine(root,{...window.CP04.dependencies,actions:{init(){}}});
    }, { size, phase });
    const session = await page.context().newCDPSession(page);
    await session.send("Profiler.enable"); await session.send("Profiler.start");
    const result = await page.evaluate(async () => {
        const buttons=window.profileButtons;
        const endings=buttons.map(button=>new Promise(resolve=>button.addEventListener("clickEnd",resolve,{once:true})));
        for (const button of buttons) button.click();
        await Promise.all(endings);
        return buttons.every(button => button.title === "done" || button.model.result === "value");
    });
    const profile = await session.send("Profiler.stop");
    assert.equal(result, true, "profile workload output mismatch");
    const mapData = JSON.parse(await readFile(path.join(temp, "profile.bundle.js.map"), "utf8"));
    const consumer = new SourceMapConsumer(mapData);
    const nodes = profile.profile.nodes.map(node => {
        const generated = { line: node.callFrame.lineNumber + 1, column: node.callFrame.columnNumber };
        const original = node.callFrame.url.endsWith("/profile.bundle.js") ? consumer.originalPositionFor(generated) : null;
        return { functionName: node.callFrame.functionName || "(anonymous)", source: original?.source || node.callFrame.url, line: original?.line || generated.line, column: original?.column ?? generated.column, hits: node.hitCount || 0 };
    });
    if (typeof consumer.destroy === "function") consumer.destroy();
    const output = { revision, chromium: browserPath, workload: { phase, size, outputEquivalent: result }, note: "CPU profile nodes are mapped to source locations; hit counts are Chromium sampling counts, not wall-clock timings.", topNodes: nodes.sort((a,b) => b.hits-a.hits).slice(0,100) };
    console.log(JSON.stringify(output, null, 2));
} finally {
    await browser?.close(); await new Promise(resolve => server.close(resolve)); await rm(temp,{recursive:true,force:true});
}
