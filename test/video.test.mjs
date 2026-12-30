import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
const source = readFileSync(new URL("../src/video.js", import.meta.url), "utf8")
    .replace(/^import Events from \"\.\/events\.js\";\s*/m, "")
    .replace(/^import observer from \"@cocreate\/observer\";\s*/m, "")
    .replaceAll("export function ", "function ");

function createHarness() {
    const prefixRegistrations = [];
    const observers = new Map();
    const emitted = [];
    let nextCallback = 1;
    const Events = {
        initPrefix: (...args) => prefixRegistrations.push(args),
        async emit(name, payload) { emitted.push({ name, payload }); }
    };
    const observer = {
        init(config) { observers.set(config.name, config); },
        uninit(name) { observers.delete(name); }
    };
    const document = { querySelectorAll: () => [] };
    const api = new Function("Events", "observer", "document", `${source}\nreturn { initializeVideo, disposeVideo, disconnectVideoFrames };`)(Events, observer, document);
    class Video {
        constructor(attributes = {}) {
            this.tagName = "VIDEO";
            this.attributes = new Map(Object.entries(attributes));
            this.isConnected = true;
            this.paused = true;
            this.ended = false;
            this.seeking = false;
            this.listeners = new Map();
            this.callbacks = new Map();
            this.cancelled = [];
            this.addCount = 0;
        }
        getAttribute(name) { return this.attributes.get(name) ?? null; }
        setAttribute(name, value) { this.attributes.set(name, String(value)); }
        addEventListener(type, listener) {
            this.addCount++;
            const listeners = this.listeners.get(type) || new Set();
            listeners.add(listener);
            this.listeners.set(type, listeners);
        }
        removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
        dispatch(type) { for (const listener of [...(this.listeners.get(type) || [])]) listener({ type, target: this }); }
        requestVideoFrameCallback(callback) {
            const id = nextCallback++;
            this.callbacks.set(id, callback);
            return id;
        }
        cancelVideoFrameCallback(id) { this.cancelled.push(id); this.callbacks.delete(id); }
        async fireFrame(id = this.callbacks.keys().next().value, now = 10, metadata = { mediaTime: 1 }) {
            const callback = this.callbacks.get(id);
            this.callbacks.delete(id);
            await callback?.(now, metadata);
        }
    }
    return { api, Video, prefixRegistrations, observers, emitted };
}

test("registers video prefix and observes only explicitly declared frame events", () => {
    const { api, Video, prefixRegistrations, observers } = createHarness();
    const ordinary = new Video();
    api.initializeVideo(ordinary);
    assert.equal(ordinary.addCount, 0);
    assert.equal(ordinary.callbacks.size, 0);
    assert.equal(prefixRegistrations.length, 1);
    assert.equal(prefixRegistrations[0][0], "video");
    assert.deepEqual(prefixRegistrations[0][1], []);
    assert.equal(typeof prefixRegistrations[0][2], "function");
    assert.deepEqual(observers.get("CoCreateVideoFrames").attributeFilter, ["src", "video-on", "video-once"]);
});

test("continuous frame callbacks emit native video and metadata references repeatedly", async () => {
    const { api, Video, emitted } = createHarness();
    const video = new Video({ "video-on": "frame" });
    api.initializeVideo(video);
    video.paused = false;
    video.dispatch("playing");
    assert.equal(video.callbacks.size, 1);
    await video.fireFrame();
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].name, "frame");
    assert.equal(emitted[0].payload.video, video);
    assert.equal(emitted[0].payload.frame, video);
    assert.deepEqual(emitted[0].payload.metadata, { mediaTime: 1 });
    assert.equal(video.callbacks.size, 1);
    await video.fireFrame();
    assert.equal(emitted.length, 2);
    assert.equal(Object.getOwnPropertyDescriptor(video, "frame").get.call(video), video);
});

test("once frame declaration emits once and source options do not create duplicate listeners", async () => {
    const { api, Video, emitted } = createHarness();
    const video = new Video({ "video-once": "frame" });
    api.initializeVideo(video);
    const listenerCount = video.addCount;
    api.initializeVideo(video);
    assert.equal(video.addCount, listenerCount);
    video.paused = false;
    video.dispatch("playing");
    await video.fireFrame();
    video.dispatch("playing");
    assert.equal(emitted.length, 1);
    assert.equal(video.callbacks.size, 0);
});

test("pause, seek, source replacement, and removal cancel pending frame callbacks", async () => {
    const { api, Video, observers } = createHarness();
    const video = new Video({ src: "/a.mp4", "video-on": "frame" });
    api.initializeVideo(video);
    video.paused = false;
    video.dispatch("playing");
    const first = video.callbacks.keys().next().value;
    video.dispatch("seeking");
    assert.ok(video.cancelled.includes(first));
    video.seeking = false;
    video.dispatch("seeked");
    assert.equal(video.callbacks.size, 1);
    video.dispatch("pause");
    assert.equal(video.callbacks.size, 0);
    video.dispatch("playing");
    const second = video.callbacks.keys().next().value;
    observers.get("CoCreateVideoFrames").callback({ type: "attributes", target: video, attributeName: "src" });
    assert.ok(video.cancelled.includes(second));
    assert.equal(video.callbacks.size, 0);
    video.isConnected = false;
    observers.get("CoCreateVideoFrames").callback({ type: "removedNodes", target: video });
    assert.equal(video.listeners.get("playing").size, 0);
    video.isConnected = true;
    observers.get("CoCreateVideoFrames").callback({ type: "addedNodes", target: video });
    assert.equal(video.listeners.get("playing").size, 1);
});

test("declarative changes enable and disable frame callbacks", async () => {
    const { api, Video, emitted } = createHarness();
    const video = new Video();
    api.initializeVideo(video);
    video.attributes.set("video-on", "frame");
    api.initializeVideo(video);
    video.paused = false;
    video.dispatch("playing");
    assert.equal(video.callbacks.size, 1);
    video.attributes.delete("video-on");
    api.initializeVideo(video);
    assert.equal(video.callbacks.size, 0);
    assert.equal(video.listeners.get("playing").size, 0);
    await video.fireFrame();
    assert.equal(emitted.length, 0);
});

test("multiple video elements keep independent callback state", async () => {
    const { api, Video, emitted } = createHarness();
    const first = new Video({ "video-on": "frame" });
    const second = new Video({ "video-on": "frame" });
    api.initializeVideo(first);
    api.initializeVideo(second);
    first.paused = second.paused = false;
    first.dispatch("playing");
    second.dispatch("playing");
    await first.fireFrame(1);
    assert.equal(first.callbacks.size, 1);
    assert.equal(second.callbacks.size, 1);
    assert.equal(emitted[0].payload.video, first);
    api.disposeVideo(first);
    assert.equal(first.callbacks.size, 0);
    assert.equal(second.callbacks.size, 1);
});

test("fixture demonstrates position, dimensions, and frame declarations", () => {
    const fixture = readFileSync(new URL("./fixtures/video-api.html", import.meta.url), "utf8");
    assert.match(fixture, /video-on="timeupdate"[\s\S]*video\.value="\$this\.currentTime"/);
    assert.match(fixture, /video-on="loadedmetadata"[\s\S]*video\.value="\$this\.videoWidth"/);
    assert.match(fixture, /video-on="frame"[\s\S]*video\.canvas="\$this\.frame"/);
});
