import observer from "@cocreate/observer";

const relayedEvents = [
	"beforeinput", "input", "change", "compositionstart", "compositionupdate", "compositionend",
	"keydown", "keypress", "keyup", "focus", "blur", "focusin", "focusout", "select", "selectstart", "selectionchange",
	"pointerover", "pointerout", "pointerenter", "pointerleave", "pointermove", "pointerdown", "pointerup", "pointercancel",
	"mouseover", "mouseout", "mouseenter", "mouseleave", "mousemove", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "wheel",
	"copy", "cut", "paste", "touchstart", "touchmove", "touchend", "touchcancel",
	"dragstart", "drag", "dragenter", "dragover", "dragleave", "drop", "dragend", "submit", "reset", "scroll"
];


// Retain the shared key during migration so Utils and Elements do not relay twice.
const relayStateKey = Symbol.for("CoCreate.utils.iframeRelay");
const trackingKey = Symbol.for("CoCreate.elements.interactionTracking");
const interactionEvents = ["click", "mouseover", "mousemove", "mouseout"];

function eventContext(event, doc) {
    let original = event;
    let detail;
    while (original.detail?.originalEvent && original.detail.originalEvent !== original) {
        detail = original.detail;
        original = detail.originalEvent;
    }
    return {
        target: detail?.target ?? original.target,
        relatedTarget: detail ? detail.relatedTarget : original.relatedTarget,
        document: detail?.document ?? doc,
        cursor: detail?.cursor ?? (Number.isFinite(original.clientX) && Number.isFinite(original.clientY)
            ? { x: original.clientX, y: original.clientY } : null),
        originalEvent: original
    };
}

function updateInteraction(owner, type, context) {
    if (type === "click") owner.clickedElement = context.target;
    else if (type === "mouseover" || type === "mousemove") owner.hoveredElement = context.target;
    else if (type === "mouseout") owner.hoveredElement = context.relatedTarget ?? null;
}

function initializeState(owner) {
    owner.clickedElement ??= null;
    owner.hoveredElement ??= null;
}

function trackInteractions(doc) {
    if (doc[trackingKey]) return;
    Object.defineProperty(doc, trackingKey, { value: true });
    initializeState(doc);
    for (const type of interactionEvents) {
        doc.addEventListener(type, event => {
            const context = eventContext(event, doc);
            // Also support frames initialized by the legacy Utils relay during migration.
            if (event.target?.tagName === "IFRAME" && event.detail?.originalEvent)
                updateInteraction(event.target, type, context);
            updateInteraction(doc, type, context);
        }, true);
    }
}

function relayDocument(frame, frameDocument) {
    const state = frame[relayStateKey];
    if (state.documents.has(frameDocument)) return;
    state.documents.add(frameDocument);
    for (const type of relayedEvents) {
        frameDocument.addEventListener(type, event => {
            const context = eventContext(event, frameDocument);
            updateInteraction(frame, type, context);
            const CustomEvent = frame.ownerDocument.defaultView.CustomEvent;
            const relayedEvent = new CustomEvent(type, {
                bubbles: true,
                cancelable: event.cancelable,
                composed: true,
                detail: context
            });
            if (!frame.dispatchEvent(relayedEvent) && event.cancelable)
                event.preventDefault();
        }, true);
    }
}

export function relayEvents(frames) {
    for (const frame of frames) {
        if (!frame || frame.ownerDocument !== document) continue;
        try {
            initializeState(frame);
            if (!frame[relayStateKey])
                Object.defineProperty(frame, relayStateKey, {
                    value: { documents: new WeakSet(), loadListener: null }
                });
            const state = frame[relayStateKey];
            if (!state.loadListener) {
                state.loadListener = () => {
                    try {
                        if (frame.contentDocument) relayDocument(frame, frame.contentDocument);
                    } catch (error) {
                        console.log("Cross-origin frame event relay failed", error);
                    }
                };
                frame.addEventListener("load", state.loadListener);
            }
            if (!frame[trackingKey]) {
                Object.defineProperty(frame, trackingKey, { value: true });
                frame.addEventListener("load", () => {
                    frame.clickedElement = null;
                    frame.hoveredElement = null;
                });
            }
            if (frame.contentDocument) relayDocument(frame, frame.contentDocument);
        } catch (error) {
            console.log("Cross-origin frame event relay failed", error);
        }
    }
}

trackInteractions(document);
relayEvents(document.querySelectorAll("iframe"));

observer.init({
    name: "CoCreateIframes",
    types: ["addedNodes"],
    selector: "iframe",
    callback: mutation => relayEvents([mutation.target])
});

export default { relayEvents };
