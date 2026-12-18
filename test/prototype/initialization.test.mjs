import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

class Element {
    getAttribute() { return null; }
}
class HTMLElement extends Element {}
class SVGElement extends Element {}
const registrations = [];
const moduleSources = {
    "@cocreate/utils": `
        export const queryElement = () => null;
        export const queryElements = () => [];
        export const getAttributes = () => ({});
        export const getValueAttribute = () => null;
        export const transformValue = value => value;
        export const convertValue = value => value;
        export const parseJson = value => value;
        export const toBoolean = value => Boolean(value);
        export const toArray = value => Array.isArray(value) ? value : [value];
    `,
    "@cocreate/evaluate": `
        export const evaluateSync = ({ executeAST }) => executeAST;
        export const evaluateAsync = async ({ executeAST }) => executeAST;
    `
};
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (Object.hasOwn(moduleSources, specifier))
            return { url: "data:text/javascript," + encodeURIComponent(moduleSources[specifier]), shortCircuit: true };
        return nextResolve(specifier, context);
    }
});

globalThis.Element = Element;
globalThis.HTMLElement = HTMLElement;
globalThis.SVGElement = SVGElement;
globalThis.window = { addEventListener: name => registrations.push(name) };

test("local initialization reuses the standalone Prototype already loaded in the realm", async () => {
    await import("../../src/prototype/index.js");
    const getAttribute = Element.prototype.getAttribute;
    const getAttributeAsync = Element.prototype.getAttributeAsync;
    const methods = [
        HTMLElement.prototype.getValue, HTMLElement.prototype.getValueAsync, HTMLElement.prototype.setValue,
        SVGElement.prototype.getValue, SVGElement.prototype.getValueAsync, SVGElement.prototype.setValue,
        Element.prototype.getAttributes, Element.prototype.queryElement, Element.prototype.queryElements
    ];
    const listenerCount = registrations.length;

    await import("../../src/prototype/index.js");

    assert.equal(Element.prototype.getAttribute, getAttribute);
    assert.equal(Element.prototype.getAttributeAsync, getAttributeAsync);
    assert.deepEqual([
        HTMLElement.prototype.getValue, HTMLElement.prototype.getValueAsync, HTMLElement.prototype.setValue,
        SVGElement.prototype.getValue, SVGElement.prototype.getValueAsync, SVGElement.prototype.setValue,
        Element.prototype.getAttributes, Element.prototype.queryElement, Element.prototype.queryElements
    ], methods);
    assert.equal(registrations.length, listenerCount);
});
