import Events from "./events.js";
import observer from "@cocreate/observer";

const states = new WeakMap();
const activeVideos = new Set();
const observerName = "CoCreateVideoFrames";
const frameEvents = [
    "play",
    "playing",
    "pause",
    "seeking",
    "seeked",
    "ended",
    "emptied",
    "loadstart",
    "loadedmetadata"
];

function eventNames(value) {
    return (value || "").split(",").map(name => name.trim()).filter(Boolean);
}

function frameOptions(video) {
    const on = eventNames(video.getAttribute("video-on"));
    const once = eventNames(video.getAttribute("video-once"));
    if (!on.includes("frame") && !once.includes("frame")) return null;

    return {
        signature: JSON.stringify([on, once]),
        once: once.includes("frame"),
        continuous: on.includes("frame") && !once.includes("frame")
    };
}

function matchesVideoEvent(payload, _source, video) {
    return (payload?.video || payload?.target) === video;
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

    const callbackId = state.callbackId;
    state.callbackId = null;
    state.video.cancelVideoFrameCallback?.(callbackId);
}

function canObserve(state) {
    const { video } = state;
    return !state.disposed && video.isConnected &&
        !video.paused && !video.ended && !video.seeking &&
        !state.awaitingMetadata && !state.onceFired;
}

function requestFrame(state) {
    if (!canObserve(state) || state.callbackId !== null ||
        typeof state.video.requestVideoFrameCallback !== "function") return;

    const generation = state.generation;
    const callbackId = state.video.requestVideoFrameCallback(async (now, metadata) => {
        if (generation !== state.generation) return;
        state.callbackId = null;
        if (!canObserve(state)) return;

        if (state.once) state.onceFired = true;
        try {
            await Events.emit("frame", {
                video: state.video,
                frame: state.video,
                now,
                metadata,
                await: true
            });
        } catch (error) {
            console.error("CoCreate video frame event failed:", error);
        }

        if (generation === state.generation && state.continuous && canObserve(state))
            requestFrame(state);
    });
    state.callbackId = callbackId;
}

function listen(state) {
    const { video } = state;
    for (const type of frameEvents) {
        const listener = () => {
            if (type === "pause" || type === "ended") {
                cancelFrame(state);
            } else if (type === "seeking") {
                cancelFrame(state);
            } else if (type === "seeked") {
                requestFrame(state);
            } else if (type === "emptied" || type === "loadstart") {
                state.awaitingMetadata = true;
                cancelFrame(state);
            } else if (type === "loadedmetadata") {
                state.awaitingMetadata = false;
                requestFrame(state);
            } else {
                requestFrame(state);
            }
        };
        video.addEventListener(type, listener);
        state.listeners.push([type, listener]);
    }
}

export function disposeVideo(video) {
    const state = states.get(video);
    if (!state) return;

    state.disposed = true;
    cancelFrame(state);
    for (const [type, listener] of state.listeners)
        video.removeEventListener(type, listener);
    states.delete(video);
    activeVideos.delete(video);
}

export function initializeVideo(video) {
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
            signature: options.signature,
            callbackId: null,
            generation: 0,
            listeners: [],
            once: options.once,
            continuous: options.continuous,
            onceFired: false,
            awaitingMetadata: false,
            disposed: false
        };
        states.set(video, state);
        activeVideos.add(video);
        listen(state);
    } else if (state.signature !== options.signature) {
        cancelFrame(state);
        state.signature = options.signature;
        state.once = options.once;
        state.continuous = options.continuous;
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

export function disconnectVideoFrames() {
    observer.uninit(observerName);
    for (const video of activeVideos) disposeVideo(video);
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
