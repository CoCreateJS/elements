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

import evaluate from "@cocreate/evaluate";
import { getValueAttribute, transformValue, parseJson, toBoolean, toArray } from "@cocreate/utils";

if (!HTMLElement.prototype.getValue)
    HTMLElement.prototype.getValue = function (options) {
        return getValue(this, options);
    };
if (!SVGElement.prototype.getValue)
    SVGElement.prototype.getValue = function (options) {
        return getValue(this, options);
    };

/**
 * Retrieves and processes the value from an HTML element asynchronously.
 *
 * @param {HTMLElement} element - The HTML element to process for its value.
 * @param {{ dataKey?: string }} [options] - Optional namespace for a `{dataKey}-key` group.
 * @returns {any} - The processed value.
 */
const getValue = async (element, options = {}) => {
    const { dataKey } = options || {};
    let valueType = typeof options === "string" ? options : undefined;
    if (!valueType) {
        valueType = getValueAttribute(element, "type", "get-value") || "";
    }

    const evaluateValue = getValueAttribute(element, "evaluate", "get-value", true) !== "false";
    const readValueAttribute = async () => evaluateValue
        ? await element.getAttributeAsync("value")
        : element.attributes.getNamedItem("value")?.value;
    let value = element.value || await readValueAttribute() || "";

    const contenteditable = await element.getAttributeAsync("contenteditable");
    const typeAttribute = await element.getAttributeAsync("type");

    if (
        (!["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName) && (
            element.hasAttribute("component") ||
            ((element.__cocreateEditor || element.hasAttribute("editor") ||
                (element.hasAttribute("contenteditable") && contenteditable !== "false")) &&
                "value" in element)
        )) ||
        element.type === "file" ||
        typeAttribute === "file"
    ) {
        return element.value;
    }

    let prefix = getValueAttribute(element, "prefix", "get-value") || "";
    let suffix = getValueAttribute(element, "suffix", "get-value") || "";

    const elementType = typeAttribute || element.type;
    const tagName = element.tagName.toUpperCase();

    switch (elementType) {
        case "checkbox":
            value = await handleCheckbox(element, prefix, suffix, valueType, dataKey);
            break;

        case "radio": {
            const selected = (await valueGroup(element, dataKey)).find(input => input.checked);
            if (!selected) return undefined;
            value = selected.value;
            break;
        }

        case "number":
            value = value === "" ? "" : Number(value);
            break;
        case "range":
            value = element.min
                ? [Number(element.min), Number(element.value)]
                : Number(element.value);
            break;

        case "password":
            value = btoa(value || "");
            break;

        case "email":
            value = value.toLowerCase();
            break;

        case "url":
            break;

        case "time":
        case "date":
        case "datetime":
        case "datetime-local":
            value = await handleDateTime(element, value, valueType);
            break;

        default:
            switch (tagName) {
                case "INPUT":
                case "OPTION":
                    value = element.value;
                    break;

                case "SELECT":
                    value = handleSelectedValues(element,
                        await Promise.all(Array.from(element.selectedOptions, option => getValue(option))),
                        prefix, suffix);
                    break;

                case "TEXTAREA":
                    value = element.hasAttribute("value")
                        ? await readValueAttribute()
                        : element.value;
                    break;

                case "IFRAME":
                    value = readFrame(element);
                    break;

                case "IMG":
                    value = element.src;
                    break;

                default:
                    value = await handleElement(element, valueType, evaluateValue);
                    break;
            }
            break;
    }

    if (valueType === "boolean") {
        return toBoolean(value);
    }

    if (value) {
        if (evaluateValue) {
            value = await evaluate({ executeAST: value, node: element, exclude: ["$value"] });
        }
        value = transformValue(element, value, "get-value");
    }

    if (typeof value === "string" || typeof value === "number") {
        if (prefix || suffix) {
            value = prefix + value + suffix;
        }
    }

    value = parseJson(value, valueType);
    value = toArray(value, valueType);

    return value;
};

/**
 * Processes a checkbox or a group of checkboxes to determine their checked values.
 */
export async function valueGroup(element, dataKey) {
    const attribute = dataKey ? dataKey + "-key" : "key";
    const key = await element.getAttributeAsync(attribute);
    if (!key) return [element];
    const boundary = dataKey ? element.closest("[data-prefix]") : null;
    const root = boundary || element.form || element.getRootNode();
    const candidates = new Set([element, ...Array.from(root.elements || []),
        ...root.querySelectorAll("input")]);
    const selected = [];
    for (const input of candidates) {
        if (input.type === element.type && await input.getAttributeAsync(attribute) === key &&
            input.form === element.form && (!dataKey || input.closest("[data-prefix]") === boundary) &&
            !input.closest("[template]")) selected.push(input);
    }
    return selected;
}

const handleCheckbox = async (element, prefix = "", suffix = "", valueType = "", dataKey) => {
    const inputs = await valueGroup(element, dataKey);

    if (inputs.length === 1) {
        if (valueType.startsWith("array"))
            return element.checked ? [element.value || true] : [];
        return element.checked ? element.value || true : false;
    } else {
        return Array.from(inputs)
            .filter((el) => el.checked)
            .map((el) => `${prefix}${el.value}${suffix}`);
    }
};

/**
 * Handles and transforms a date/time value based on the specified valueType.
 */
const handleDateTime = async (element, value, valueType) => {
    if ((value === "" || value === null || value === undefined) && !element.hasAttribute("now")) return "";
    const inputType = (await element.getAttributeAsync("type") || element.type || "").toLowerCase();
    let date;

    if (value === "$now" || element.hasAttribute("now")) {
        date = new Date();
    } else if (value instanceof Date) {
        date = new Date(value.getTime());
    } else if (value) {
        if (
            typeof value === "string" &&
            /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(
                value
            )
        ) {
            if (inputType === "datetime-local" && /^[0-9T:-]{16}$/.test(value)) {
                value = `${value}:00`;
            }
            date = new Date(value);
        } else {
            date = new Date(value);
        }
    } else {
        console.warn("Provided date is invalid:", value);
        return "";
    }

    if (date instanceof Date && !isNaN(date.getTime())) {
        switch (valueType) {
            case "startOfDay":
                date.setHours(0, 0, 0, 0);
                break;
            case "startOfWeek": {
                const startWkOff = parseInt(await element.getAttributeAsync("week-start-day") || 0, 10);
                date.setDate(date.getDate() - date.getDay() + startWkOff);
                date.setHours(0, 0, 0, 0);
                break;
            }
            case "endOfWeek": {
                const endWkOff = parseInt(await element.getAttributeAsync("week-start-day") || 0, 10);
                date.setDate(date.getDate() - date.getDay() + 6 + endWkOff);
                date.setHours(23, 59, 59, 999);
                break;
            }
            case "startOfMonth":
                date.setDate(1);
                date.setHours(0, 0, 0, 0);
                break;
            case "endOfMonth":
                date.setMonth(date.getMonth() + 1, 0);
                date.setHours(23, 59, 59, 999);
                break;
            case "startOfYear":
                date.setMonth(0, 1);
                date.setHours(0, 0, 0, 0);
                break;
            case "endOfYear":
                date.setMonth(11, 31);
                date.setHours(23, 59, 59, 999);
                break;
        }

        const getVal = async attr => parseInt(await element.getAttributeAsync(attr) || "0", 10);

        const addYears = await getVal("add-years") - await getVal("subtract-years");
        if (addYears) date.setFullYear(date.getFullYear() + addYears);

        const addMonths = await getVal("add-months") - await getVal("subtract-months");
        if (addMonths) date.setMonth(date.getMonth() + addMonths);

        const addWeeks = await getVal("add-weeks") - await getVal("subtract-weeks");
        if (addWeeks) date.setDate(date.getDate() + addWeeks * 7);

        const addDays = await getVal("add-days") - await getVal("subtract-days");
        if (addDays) date.setDate(date.getDate() + addDays);

        const addHours = await getVal("add-hours") - await getVal("subtract-hours");
        if (addHours) date.setHours(date.getHours() + addHours);

        const addMinutes = await getVal("add-minutes") - await getVal("subtract-minutes");
        if (addMinutes) date.setMinutes(date.getMinutes() + addMinutes);

        const addSeconds = await getVal("add-seconds") - await getVal("subtract-seconds");
        if (addSeconds) date.setSeconds(date.getSeconds() + addSeconds);

        switch (valueType) {
            case "getDayName": {
                const days = [
                    "Sunday", "Monday", "Tuesday", "Wednesday",
                    "Thursday", "Friday", "Saturday",
                ];
                return days[date.getDay()];
            }

            case "getMonthName": {
                const months = [
                    "January", "February", "March", "April", "May", "June",
                    "July", "August", "September", "October", "November", "December",
                ];
                return months[date.getMonth()];
            }

            case "getYear":
            case "getFullYear":
                return date.getFullYear();

            case "getTime": {
                let hours = date.getHours();
                const minutes = String(date.getMinutes()).padStart(2, "0");
                const ampm = hours >= 12 ? "PM" : "AM";
                hours = hours % 12 || 12;
                return `${hours}:${minutes} ${ampm}`;
            }

            case "timeTo": {
                const diffMs = date.getTime() - Date.now();
                let totalSeconds = Math.floor(Math.abs(diffMs) / 1000);

                const unitsAttr = await element.getAttributeAsync("time-to-units") || "years,months,days,hours,minutes,seconds";
                const requestedUnits = unitsAttr.split(',').map(u => u.trim().toLowerCase());

                const result = {};

                const unitValues = {
                    years: 31536000,
                    months: 2592000,
                    weeks: 604800,
                    days: 86400,
                    hours: 3600,
                    minutes: 60,
                    seconds: 1
                };

                const order = ["years", "months", "weeks", "days", "hours", "minutes", "seconds"];

                for (const unit of order) {
                    if (requestedUnits.includes(unit)) {
                        const val = Math.floor(totalSeconds / unitValues[unit]);
                        result[unit] = val;
                        totalSeconds -= val * unitValues[unit];
                    }
                }

                return result;
            }

            case "timeAgo": {
                const diffMs = Date.now() - date.getTime();
                const absSecs = Math.floor(Math.abs(diffMs) / 1000);

                const limitAttr = await element.getAttributeAsync("time-ago-limit");
                if (limitAttr) {
                    const match = limitAttr.match(/^(\d+)([a-z]+)$/i);
                    if (match) {
                        const amount = parseInt(match[1], 10);
                        const limitUnit = match[2].toLowerCase();
                        let multiplier = 0;

                        switch (limitUnit) {
                            case 's': multiplier = 1; break;
                            case 'm': multiplier = 60; break;
                            case 'h': multiplier = 3600; break;
                            case 'd': multiplier = 86400; break;
                            case 'w': multiplier = 604800; break;
                            case 'mo': multiplier = 2592000; break;
                            case 'y': multiplier = 31536000; break;
                        }

                        const limitInSeconds = amount * multiplier;

                        if (absSecs > limitInSeconds) {
                            const locale = await element.getAttributeAsync("locale") || "en-US";
                            return date.toLocaleString(locale);
                        }
                    }
                }

                let value, unit;
                if (absSecs < 60) { value = absSecs; unit = 'second'; }
                else if (absSecs < 3600) { value = Math.floor(absSecs / 60); unit = 'minute'; }
                else if (absSecs < 86400) { value = Math.floor(absSecs / 3600); unit = 'hour'; }
                else if (absSecs < 604800) { value = Math.floor(absSecs / 86400); unit = 'day'; }
                else if (absSecs < 2592000) { value = Math.floor(absSecs / 604800); unit = 'week'; }
                else if (absSecs < 31536000) { value = Math.floor(absSecs / 2592000); unit = 'month'; }
                else { value = Math.floor(absSecs / 31536000); unit = 'year'; }

                const plural = value !== 1 ? 's' : '';
                return `${value} ${unit}${plural}`;
            }

            case "toUnixTimestamp":
                return Math.floor(date.getTime() / 1000);

            case "toLocaleString": {
                const locale = await element.getAttributeAsync("locale") || "en-US";
                return date.toLocaleString(locale);
            }

            default:
                if (valueType && typeof date[valueType] === "function") {
                    return date[valueType]();
                }

                const pad = (n) => String(n).padStart(2, "0");
                if (inputType === "datetime-local") {
                    return `${date.getFullYear()}-${pad(
                        date.getMonth() + 1
                    )}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(
                        date.getMinutes()
                    )}:${pad(date.getSeconds())}`;
                }
                return date.toISOString();
        }
    }
};

/**
 * Collects processed option values, retaining select-level multi-value affixes.
 */
const handleSelectedValues = (element, values, prefix, suffix) => {
    if (!element.hasAttribute("multiple")) return values.length ? values[0] : "";
    return prefix || suffix
        ? values.map(value => prefix + value + suffix)
        : values;
};

/**
 * Retrieves a value from a standard element.
 */
const readFrame = (element) => {
    if ("value" in element) return element.value;
    if (element.hasAttribute("srcdoc")) return element.srcdoc;
    const doc = element.contentDocument;
    const declaration = doc.doctype
        ? new element.ownerDocument.defaultView.XMLSerializer().serializeToString(doc.doctype)
        : "";
    return declaration + doc.documentElement.outerHTML;
};

const handleElement = async (element, valueType, evaluateValue) => {
    const readDOM = [
        "text", "innerText", "textContent", "innerHTML", "outerHTML", "element", "node"
    ].includes(valueType);

    // Explicit DOM reads bypass stored values. Conversion types retain the
    // normal attribute -> property -> DOM precedence, including empty values.
    if (!readDOM) {
        if (element.hasAttribute("value")) {
            return evaluateValue
                ? await element.getAttributeAsync("value")
                : element.attributes.getNamedItem("value")?.value;
        }
        if ("value" in element) return element.value;
    }

    let targetElement = element;
    const excludeSelector = getValueAttribute(element, "remove-query", "get-value");

    if (excludeSelector) {
        targetElement = element.cloneNode(true);
        targetElement
            .querySelectorAll(excludeSelector)
            .forEach((el) => el.remove());
    }

    switch (valueType) {
        case "text":
        case "innerText":
            return targetElement.innerText;
        case "textContent":
            return targetElement.textContent;
        case "outerHTML":
        case "element":
        case "node":
            return targetElement.outerHTML;
        default:
            return targetElement.innerHTML;
    }
};

export { getValue };
