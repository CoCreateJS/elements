import { getValueAttributeAsync, transformValueAsync, convertValue } from "@cocreate/utils";
import { valueGroup } from "./getValue.js";

/**
 * Set an element's value and dispatch its configured input/change events.
 * @param {any} value
 * @param {{ dataKey?: string, dispatch?: boolean }} [options]
 */
if (!HTMLElement.prototype.setValue)
    HTMLElement.prototype.setValue = async function (value, options) {
        return await setValue(this, value, options);
    };
if (!SVGElement.prototype.setValue)
    SVGElement.prototype.setValue = async function (value, options) {
        return await setValue(this, value, options);
    };

const setValue = async (el, value, options = {}) => {
    const { dataKey, dispatch = true } = typeof options === "boolean" ? { dispatch: options } : options || {};
    let bubbles = ![null, false, "false"].includes(await getValueAttributeAsync(el, "bubbles", "set-value"));
    let valueDispatch = ![null, false, "false"].includes(await getValueAttributeAsync(el, "dispatch", "set-value"));
    if (valueDispatch || valueDispatch === "") {
        if (value === "$false" || value === undefined || value === null)
            return dispatchEvents(el, bubbles, dispatch);
    }

    if (value === null || value === undefined) return;
    value = await transformValueAsync(el, value, "set-value");
    value = convertValue(value, await getValueAttributeAsync(el, "type", "set-value") || "");

    if (typeof value === "object" && !el.hasAttribute("component")) {
        value = JSON.stringify(value, null, 2);
    }

    const nativeValueElement = ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
    const editor = el.editor;
    if (editor?.initialized === true && editor.element === el && Array.isArray(editor.nodes) &&
        typeof editor.init === "function") {
        el.value = value;
        return dispatchEvents(el, bubbles, dispatch, value);
    }
    if (!nativeValueElement && (
        el.hasAttribute("component") ||
        ((el.__cocreateEditor || el.hasAttribute("editor") ||
            (el.hasAttribute("contenteditable") && await el.getAttributeAsync("contenteditable") !== "false")) &&
            el.tagName !== "IFRAME")
    )) {
        el.value = value;
        return dispatchEvents(el, bubbles, dispatch, value);
    }

    if (["date", "time", "datetime", "datetime-local"].includes(await el.getAttributeAsync("type") || el.type)) {
        if (value) {
            const date = new Date(value);
            // If 'use-utc' is present, we shift the time forward by the timezone offset.
            if (el.hasAttribute("use-utc")) {
                date.setMinutes(date.getMinutes() + date.getTimezoneOffset());
            }

            if (el.tagName === "INPUT") {
                if (!isNaN(date.getTime())) {
                    // We no longer need ternary operators or if/else blocks here.
                    const year = date.getFullYear();
                    const month = String(date.getMonth() + 1).padStart(2, "0");
                    const day = String(date.getDate()).padStart(2, "0");
                    const hours = String(date.getHours()).padStart(2, "0");
                    const minutes = String(date.getMinutes()).padStart(2, "0");

                    // 5. Set Value
                    if (el.type === "time") {
                        el.value = `${hours}:${minutes}`;
                    } else if (el.type === "date") {
                        el.value = `${year}-${month}-${day}`;
                    } else {
                        el.value = `${year}-${month}-${day}T${hours}:${minutes}`;
                    }
                } else {
                    console.warn(`Invalid date for input ${el.name}:`, value);
                    el.value = "";
                }
                return dispatchEvents(el, bubbles, dispatch);
            } else if (!isNaN(date.getTime())) {
                value = date.toLocaleString()
            }
        } else {
            el.value = "";
        }
    }

    let valueType = await getValueAttributeAsync(el, "type", "set-value");
    let prefix = await getValueAttributeAsync(el, "prefix", "set-value") || "";
    if (prefix) value = el.hasAttribute("set-value-prefix")
        ? prefix + value
        : value.toString().replace(prefix, "");

    let suffix = await getValueAttributeAsync(el, "suffix", "set-value") || "";
    if (suffix) value = el.hasAttribute("set-value-suffix")
        ? value + suffix
        : value.toString().replace(suffix, "");

    // TODO: el.options vs rendenring options from src
    if (
        el.tagName == "INPUT" ||
        el.tagName == "TEXTAREA" ||
        el.tagName == "SELECT"
    ) {
        if (el.type === "file") return;

        if (el.type == "checkbox") {
            const inputs = await valueGroup(el, dataKey);

            for (let i = 0; i < inputs.length; i++) {
                let inputValue = await inputs[i].getAttributeAsync("value");
                if (inputs[i].value) {
                    if (value === true || value === false)
                        inputs[i].checked = value;
                    else if (value.includes(inputValue) || value === "on") {
                        inputs[i].checked = true;
                    } else {
                        inputs[i].checked = false;
                    }
                } else {
                    if (
                        value === "true" ||
                        value === true ||
                        value === "checked"
                    )
                        inputs[i].checked = true;
                    else inputs[i].checked = false;
                }
            }
        } else if (el.type === "radio") {
            const wasChecked = el.checked;
            if (el.value == value) {
                el.checked = true;
            } else {
                el.checked = false;
            }
            // Only continue if checked state changed
            if (el.checked === wasChecked) return;
        } else if (el.type === "password") {
            el.value = __decryptPassword(value);
        } else if (el.tagName == "SELECT") {
            let options = el.options;
            for (let i = 0; i < options.length; i++) {
                if (value.includes && value.includes(options[i].value)) {
                    options[i].selected = "selected";
                } else {
                    options[i].selected = "";
                }
            }
        } else {
            if (el.value === value && !valueDispatch) {
                return;
            }

            el.value = value;
        }
        // dispatchEvents(el, bubbles, dispatch);
    } else if (el.tagName === "IMG" || el.tagName === "SOURCE") {
        el.src = value;
    } else if (el.tagName === "IFRAME") {
        if (el.hasAttribute("src")) el.src = value;
        else if (el.hasAttribute("srcdoc")) el.srcdoc = value;
        else {
            const doc = el.contentDocument;
            const parsedDocument = new DOMParser().parseFromString(
                String(value),
                "text/html"
            );
            const sourceRoot = parsedDocument.documentElement;
            const targetRoot = doc.documentElement;

            for (const attribute of Array.from(sourceRoot.attributes))
                targetRoot.setAttribute(attribute.name, attribute.value);

            targetRoot.replaceChildren(...Array.from(sourceRoot.childNodes));

            for (const script of targetRoot.querySelectorAll("script"))
                setScript(script, undefined, true);
        }
    } else if (el.tagName === "SCRIPT") {
        setScript(el, value);
    } else if (el.hasAttribute("value")) {
        el.setAttribute("value", value);
    } else {
        if (el.hasAttribute("contenteditable") && el == document.activeElement)
            return;

        if (valueType == "string" || valueType == "text" || valueType == "textContent")
            el.textContent = value;
        else if (valueType == "innerText")
            el.innerText = value;
        else {
            let newElement = document.createElement("div");
            newElement.innerHTML = value;

            let CoCreateJS = newElement.querySelector(
                'script[src*="CoCreate.js"], script[src*="CoCreate.min.js"]'
            );
            if (CoCreateJS) CoCreateJS.remove();

            let CoCreateCSS = newElement.querySelector(
                'link[href*="CoCreate.css"], link[href*="CoCreate.min.css"]'
            );
            if (CoCreateCSS) CoCreateCSS.remove();

            let css = newElement.querySelector("link[array], link[object]");
            if (css) css.remove();

            if (document.head) {
                const stylesheets = newElement.querySelectorAll(
                    'link[rel~="stylesheet"][href]'
                );
                for (const stylesheet of stylesheets) {
                    const exists = Array.from(
                        document.head.querySelectorAll(
                            'link[rel~="stylesheet"][href]'
                        )
                    ).some(
                        (link) =>
                            link.href === stylesheet.href &&
                            link.media === stylesheet.media
                    );
                    if (exists) stylesheet.remove();
                    else document.head.appendChild(stylesheet);
                }
            }

            if (valueType?.toLowerCase() === "outerhtml") {
                let parentNode = el.parentNode;
                if (parentNode) {
                    if (newElement.children.length > 0) {
                        let fragment = document.createDocumentFragment();
                        while (newElement.firstChild) {
                            fragment.appendChild(newElement.firstChild);
                        }
                        parentNode.replaceChild(fragment, el);
                    } else {
                        parentNode.replaceChild(newElement, el);
                    }
                }
            } else el.innerHTML = newElement.innerHTML;

            let scripts = el.querySelectorAll("script");
            for (let script of scripts) {
                setScript(script);
            }
        }

        if (el.hasAttribute("value")) {
            el.setAttribute("value", value);
        }
    }

    // if (await el.getAttributeAsync("contenteditable")) dispatchEvents(el, bubbles, dispatch);

    if (el.tagName == "HEAD" || el.tagName == "BODY") {
        el.removeAttribute("array");
        el.removeAttribute("object");
        el.removeAttribute("state_id");

        let scripts = el.querySelectorAll("script");
        for (let script of scripts) {
            setScript(script);
        }
    }

    dispatchEvents(el, bubbles, dispatch, value);
};

function setScript(script, value, allowCrossOrigin = false) {
    let srcAttribute = script.src;
    if (srcAttribute && !allowCrossOrigin) {
        let pageOrigin = window.location.origin;
        let srcOrigin;

        try {
            srcOrigin = new URL(srcAttribute, document.baseURI).origin;
        } catch (e) {
            // Handle invalid URLs
            console.error("Invalid URL in src attribute:", srcAttribute);
            return;
        }
        if (pageOrigin !== srcOrigin) return;
    }

    let newScript = document.createElement("script");
    for (let attr of script.attributes) {
        newScript.setAttribute(attr.name, attr.value);
    }
    newScript.innerHTML = script.innerHTML;
    if (value) {
        if (script.hasAttribute("src")) newScript.src = value;
        else newScript.innerHTML = value;
    }
    try {
        script.replaceWith(newScript);
    } catch (error) {
        console.log(error);
    }
}

function __decryptPassword(str) {
    if (!str) return "";
    const value = String(str);
    try {
        return atob(value);
    } catch (error) {
        // Password fields may also receive plain-text credentials from CRUD.
        // Preserve those values instead of aborting the response render.
        if (error.name !== "InvalidCharacterError") throw error;
        return value;
    }
}

function dispatchEvents(el, bubbles = true, skip = true, value) {
    let inputEvent = new CustomEvent("input", {
        bubbles,
        detail: {
            skip,
            value
        }
    });

    Object.defineProperty(inputEvent, "target", {
        writable: false,
        value: el
    });
    el.dispatchEvent(inputEvent);

    let changeEvent = new CustomEvent("change", {
        bubbles,
        detail: {
            skip,
            value
        }
    });

    Object.defineProperty(changeEvent, "target", {
        writable: false,
        value: el
    });
    el.dispatchEvent(changeEvent);
}

export { setValue };
