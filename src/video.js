import Events from "./events.js";
import observer from "@cocreate/observer";

const states = new WeakMap();
const observerName = "CoCreateVideoFrames";
const lifecycleEvents = [
    "playing",
    "pause",
    "seeking",
    "seeked",
    "ended",
    "emptied",
    "loadstart",
    "loadedmetadata"
];

function hasEvent(value, event) {
    return (value || "").split(",").some(name => name.trim() === event);
}

function frameOptions(video) {
    const on = hasEvent(video.getAttribute("video-on"), "frame");
    const once = hasEvent(video.getAttribute("video-once"), "frame");
    return on || once ? { on: on && !once, once } : null;
}

function matchesVideoEvent(payload, _source, video) {
    return payload?.video === video || payload?.target === video;
}

function exposeFrame(video) {
    if ("frame" in video) return;
    Object.defineProperty(video, "frame", {
        configurable: true,
        get() { return this; }
    });
}

function cancelFrame(state) {
    state.generation++;
    if (state.callbackId === null) return;

    state.video.cancelVideoFrameCallback?.(state.callbackId);
    state.callbackId = null;
}

function canObserve(state) {
    const video = state.video;
    return video.isConnected && !video.paused && !video.ended && !video.seeking &&
        !state.awaitingMetadata && !state.onceFired;
}

function requestFrame(state) {
    const video = state.video;
    if (!canObserve(state) || state.callbackId !== null ||
        typeof video.requestVideoFrameCallback !== "function") return;

    const generation = state.generation;
    state.callbackId = video.requestVideoFrameCallback(async (now, metadata) => {
        if (generation !== state.generation) return;
        state.callbackId = null;
        if (!canObserve(state)) return;

        if (state.once) state.onceFired = true;
        try {
            await Events.emit("frame", {
                video,
                frame: video,
                now,
                metadata,
                await: true
            });
        } catch (error) {
            console.error("CoCreate video frame event failed:", error);
        }

        if (generation === state.generation && state.on && canObserve(state))
            requestFrame(state);
    });
}

function disposeVideo(video) {
    const state = states.get(video);
    if (!state) return;

    cancelFrame(state);
    for (const [type, listener] of state.listeners)
        video.removeEventListener(type, listener);
    states.delete(video);
}

function initializeVideo(video) {
    if (!video || video.tagName !== "VIDEO") return;
    const options = frameOptions(video);
    if (!options) {
        disposeVideo(video);
        return;
    }

    exposeFrame(video);
    let state = states.get(video);
    if (!state) {
        state = {
            video,
            callbackId: null,
            generation: 0,
            listeners: [],
            on: options.on,
            once: options.once,
            onceFired: false,
            awaitingMetadata: false
        };
        states.set(video, state);
        for (const type of lifecycleEvents) {
            const listener = () => {
                if (type === "pause" || type === "seeking" || type === "ended") {
                    cancelFrame(state);
                } else if (type === "emptied" || type === "loadstart") {
                    state.awaitingMetadata = true;
                    cancelFrame(state);
                } else {
                    if (type === "loadedmetadata") state.awaitingMetadata = false;
                    requestFrame(state);
                }
            };
            video.addEventListener(type, listener);
            state.listeners.push([type, listener]);
        }
    } else if (state.on !== options.on || state.once !== options.once) {
        cancelFrame(state);
        state.on = options.on;
        state.once = options.once;
        state.onceFired = false;
    }

    requestFrame(state);
}

function onMutation(mutation) {
    const video = mutation.target;
    if (mutation.type === "removedNodes") {
        if (!video.isConnected) disposeVideo(video);
        return;
    }

    if (mutation.type === "attributes" && mutation.attributeName === "src") {
        const state = states.get(video);
        if (state) {
            state.awaitingMetadata = true;
            cancelFrame(state);
        }
    }
    initializeVideo(video);
}

Events.initPrefix("video", [], matchesVideoEvent);

observer.init({
    name: observerName,
    types: ["addedNodes", "removedNodes", "attributes"],
    selector: "video",
    attributeFilter: ["src", "video-on", "video-once"],
    callback: onMutation
});

for (const video of document.querySelectorAll("video")) initializeVideo(video);
