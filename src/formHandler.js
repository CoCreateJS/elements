import Observer from "@cocreate/observer";
import { queryElements } from "@cocreate/utils";
import Action from "@cocreate/actions";
import "@cocreate/element-prototype";

function init(form) {
    form.addEventListener("keydown", handleEnter);
    form.addEventListener("submit", event => {
        if (!form.hasAttribute("action")) event.preventDefault();
    });
    form.addEventListener("reset", event => {
        event.preventDefault();
        reset({ form });
    });
}

function handleEnter(event) {
    if (event.key !== "Enter" || event.defaultPrevented || event.isComposing ||
        event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

    const input = event.target;
    const form = event.currentTarget;
    if (input.tagName !== "INPUT" || input.form !== form ||
        !["text", "search", "email", "url", "tel", "password", "number"].includes(input.type) ||
        input.isContentEditable || input.closest(
            '[role="combobox"], [role="listbox"], [role="tree"], [role="grid"], ' +
            '[role="tablist"], [role="menu"], [aria-activedescendant], [aria-multiline="true"], input[list]'
        )) return;

    const source = input.closest("[submit-query]");
    if (!source || (source !== form && !form.contains(source))) return;

    // An opted-in shortcut must not fall through to implicit submission, even
    // when its target is disabled, missing, or the key is being held down.
    event.preventDefault();
    if (event.repeat) return;
    const selector = source.getAttribute("submit-query");
    if (!selector?.trim()) return;
    const targets = queryElements({ element: source, selector });
    if (targets.length !== 1) return;
    const target = targets[0];
    if (!target.hasAttribute("actions") || typeof target.click !== "function" ||
        (target.form || target.closest("form")) !== form ||
        target.matches(":disabled, [disabled], [aria-disabled='true']") ||
        target.closest("[hidden], [inert], [aria-hidden='true']") ||
        !target.getClientRects().length || getComputedStyle(target).visibility !== "visible") return;

    target.click();
}

async function reset(action) {
    const form = action.form;
    if (!form) return;

    const mode = form.getAttribute("reset");
    if (mode === "false") return;
    if ((!mode || mode === "object") && form.hasAttribute("object"))
        form.setAttribute("object", "");

    if (mode === "object") return;

    const elements = new Set([...form.elements, ...form.querySelectorAll("[key]")]);
    for (const element of elements) {
        if (["BUTTON", "FIELDSET"].includes(element.tagName)) continue;
        const resetMode = element.getAttribute("reset");
        if (resetMode === "false" || resetMode === "object") continue;
        await element.setValue("", true);
    }
}

Observer.init({
    name: "CoCreateForm",
    types: ["addedNodes"],
    selector: "form",
    callback: ({ target }) => init(target)
});

Action.init({
    name: "reset",
    endEvent: "reset",
    callback: async (action) => {
        try {
            await reset(action);
            action.end({});
        } catch (error) {
            action.abort({ code: "reset-failed", message: error.message, cause: error });
        }
    }
});

for (const form of document.querySelectorAll("form")) init(form);

export { reset };
