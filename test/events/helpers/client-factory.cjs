const { readFileSync } = require("node:fs");
const path = require("node:path");

// Load the factory in isolated fixtures without starting the browser client.
const source = readFileSync(path.join(__dirname, "../../../src/events.js"), "utf8");
const start = source.indexOf("export function createEngine(");
const end = source.indexOf("\nexport { on, once, off, emit };", start);

if (start === -1 || end === -1) throw new Error("Events client factory not found");
module.exports = source.slice(start, end).replace("export function", "function");
