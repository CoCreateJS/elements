import { queryElement as baseQueryElement, queryElements as baseQueryElements } from "@cocreate/utils";

export function queryElement(options = {}) {
    if (this?.nodeType !== 1)
        throw new TypeError("queryElement must be called on an Element instance");

    return baseQueryElement({ ...options, element: this });
}

export function queryElements(options = {}) {
    if (this?.nodeType !== 1)
        throw new TypeError("queryElements must be called on an Element instance");

    return baseQueryElements({ element: this, ...options });
}

if (!Element.prototype.queryElement)
    Element.prototype.queryElement = queryElement;

if (!Element.prototype.queryElements)
    Element.prototype.queryElements = queryElements;
