/********************************************************************************
 * Copyright (C) 2026 CoCreate and Contributors.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 ********************************************************************************/

import { evaluateSync, evaluateAsync } from "@cocreate/evaluate";

// Reuse an already initialized standalone or local Prototype implementation when present.
const existingGetAttribute = Element.prototype.getAttribute;
const existingGetAttributeAsync = Element.prototype.getAttributeAsync;
const prototypeAlreadyInitialized = typeof existingGetAttributeAsync === "function";
const originalGetAttribute = existingGetAttribute;

// Map to store attribute binding details for dynamic storage syncs
const attributes = new Map();

if (typeof window !== "undefined" && !prototypeAlreadyInitialized) {
    // Add an event listener for storage changes to update local attributes dynamically
    window.addEventListener("storage", updateAttributes);
    
    // Custom event bridge to update attributes from script environments
    window.addEventListener("updateAttributes", function (e) {
        updateAttributes(e.detail);
    });
}

/**
 * Function to update attributes on registered elements based on specific storage keys
 * @param {Object} e - The event object containing changed key and newValue
 */
function updateAttributes(e) {
    if (!e) return;
    const keys = ["organizationId", "userId", "clientId", "session_id"];
    if (keys.includes(e.key)) {
        let attr = attributes.get(e.key) || [];
        for (let attribute of attr) {
            if (attribute && attribute.element) {
                attribute.element.setAttribute(attribute.name, e.newValue);
            }
        }
    }
}

function parseObjectValue(value) {
    if (typeof value !== "string") return value;

    const firstCharacter = value.trimStart()[0];
    if (firstCharacter !== "{" && firstCharacter !== "[") return value;

    try {
        const parsed = JSON.parse(value);
        return parsed !== null && typeof parsed === "object" ? parsed : value;
    } catch {
        return value;
    }
}

/**
 * Custom getAttribute function that processes the attribute value synchronously
 * @param {Element} element - The element from which to get the attribute
 * @param {string} name - The attribute name
 * @returns {string|any} - The processed attribute value
 */
function getAttribute(element, name) {
    if (prototypeAlreadyInitialized) return existingGetAttribute.call(element, name);
    if (!(element instanceof Element)) {
        throw new Error("First argument must be an Element");
    }
    
    const rawValue = originalGetAttribute.call(element, name);
    if (typeof rawValue !== "string") return rawValue;
    // Preserve a whole literal for its next consumer without evaluating operators.
    if (
        rawValue.length >= 2 &&
        rawValue.startsWith("`") &&
        rawValue.indexOf("`", 1) === rawValue.length - 1
    ) return rawValue.slice(1, -1);
    if (!rawValue.includes("$")) return rawValue;
    const value = parseObjectValue(rawValue);
    
    // Evaluate formulas or step paths synchronously via the unified AST Engine
    return evaluateSync({
        executeAST: value,
        node: element,
        sandbox: { $this: element }
    });
}

/**
 * Asynchronously gets an attribute and processes its value through our async AST pipelines.
 * @param {Element} element - The element from which to get the attribute.
 * @param {string} name - The attribute name.
 * @returns {Promise<string|any>} - A promise that resolves to the processed attribute value.
 */
async function getAttributeAsync(element, name) {
    if (prototypeAlreadyInitialized) return existingGetAttributeAsync.call(element, name);
    if (!(element instanceof Element)) {
        throw new Error("First argument must be an Element");
    }
    
    const rawValue = originalGetAttribute.call(element, name);
    if (typeof rawValue !== "string") return rawValue;
    // Preserve a whole literal for its next consumer without evaluating operators.
    if (
        rawValue.length >= 2 &&
        rawValue.startsWith("`") &&
        rawValue.indexOf("`", 1) === rawValue.length - 1
    ) return rawValue.slice(1, -1);
    if (!rawValue.includes("$")) return rawValue;
    const value = parseObjectValue(rawValue);
    
    // Evaluate async formulas, database lookups, or template blocks asynchronously
    return await evaluateAsync({
        executeAST: value,
        node: element,
        sandbox: { $this: element }
    });
}

// Override the native getAttribute method on the global Element prototype
if (!prototypeAlreadyInitialized) {
    Element.prototype.getAttribute = function (name) {
        return getAttribute(this, name);
    };

    // Add getAttributeAsync directly to the global Element prototype
    Element.prototype.getAttributeAsync = function (name) {
        return getAttributeAsync(this, name);
    };
}

// Export the customized attribute getters
export { getAttribute, getAttributeAsync };