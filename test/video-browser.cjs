const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

async function main() {
    const bundle = path.join(os.tmpdir(), "cocreate-elements-browser", "fixture.js");
    assert.ok(fs.existsSync(bundle), `Missing browser bundle: ${bundle}; run npm run test:browser first`);
    const fixture = fs.readFileSync(path.join(__dirname, "fixtures/video-api.html"), "utf8");
    const server = http.createServer((request, response) => {
        if (request.url === "/fixture.js") {
            response.setHeader("content-type", "text/javascript");
            fs.createReadStream(bundle).pipe(response);
            return;
        }
        response.setHeader("content-type", "text/html");
        response.end(`${fixture}<script src="/fixture.js"></script>`);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.evaluate(() => window.__elementsReady);
        const media = await page.evaluate(async () => {
            if (typeof HTMLVideoElement.prototype.requestVideoFrameCallback !== "function")
                throw new Error("requestVideoFrameCallback is unavailable");
            const canvas = document.createElement("canvas");
            canvas.width = 32;
            canvas.height = 24;
            const context = canvas.getContext("2d");
            const stream = canvas.captureStream(10);
            const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
            const chunks = [];
            recorder.addEventListener("dataavailable", event => { if (event.data.size) chunks.push(event.data); });
            const stopped = new Promise(resolve => recorder.addEventListener("stop", resolve, { once: true }));
            recorder.start();
            const started = performance.now();
            const paint = now => {
                context.fillStyle = `rgb(${Math.floor((now - started) / 8) % 255},40,180)`;
                context.fillRect(0, 0, canvas.width, canvas.height);
                if (now - started < 1400) requestAnimationFrame(paint);
            };
            requestAnimationFrame(paint);
            await new Promise(resolve => setTimeout(resolve, 1600));
            recorder.stop();
            await stopped;
            stream.getTracks().forEach(track => track.stop());
            const blob = new Blob(chunks, { type: recorder.mimeType });
            const source = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
            for (const video of document.querySelectorAll("video")) {
                video.muted = true;
                video.src = source;
            }
            return { bytes: blob.size, mime: blob.type };
        });
        assert.ok(media.bytes > 0, "Chromium should create a playable WebM fixture");
        assert.match(media.mime, /video\/webm/);

        await page.waitForFunction(() => document.querySelector("#progress-video").readyState >= 1);
        const playback = await page.evaluate(async () => {
            const progress = document.querySelector("#progress-video");
            const frame = document.querySelector("#frame-video");
            const waitFor = (element, name) => new Promise(resolve => element.addEventListener(name, resolve, { once: true }));
            await Promise.all([progress.play(), frame.play()]);
            await pageWaitForTime(progress, 0.25);
            const firstPosition = Number(document.querySelector("#progress").value);
            const timeAtProgressRead = progress.currentTime;
            const duration = progress.duration;
            const seekForward = waitFor(progress, "seeked");
            progress.currentTime = Math.min(duration * 0.8, Math.max(0.55, firstPosition + 0.3));
            await seekForward;
            const forward = progress.currentTime;
            const seekBackward = waitFor(progress, "seeked");
            progress.currentTime = Math.min(0.25, duration * 0.25);
            await seekBackward;
            const backward = progress.currentTime;
            await pageWaitForTime(progress, backward + 0.15);
            await new Promise(resolve => setTimeout(resolve, 150));
            return {
                firstPosition,
                timeAtProgressRead,
                duration,
                forward,
                backward,
                continued: progress.currentTime > backward,
                widthValue: document.querySelector("#width").value,
                progressValue: document.querySelector("#progress").value,
                frameAttribute: document.querySelector("#preview").getAttribute("canvas"),
                frameReferenceIsVideo: document.querySelector("#frame-reference").frame === frame,
                requestVideoFrameCallback: typeof frame.requestVideoFrameCallback
            };
            function pageWaitForTime(video, target) {
                return new Promise((resolve, reject) => {
                    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for currentTime ${target}`)), 3000);
                    const check = () => {
                        if (video.currentTime >= target) {
                            clearTimeout(timeout);
                            resolve();
                        } else requestAnimationFrame(check);
                    };
                    check();
                });
            }
        });
        console.log(`Chromium native video observed: WebM ${media.bytes} bytes; width binding ${JSON.stringify(playback.widthValue)}; progress binding ${JSON.stringify(playback.progressValue)} at currentTime ${playback.timeAtProgressRead.toFixed(2)}s; seek ${playback.forward.toFixed(2)}s -> ${playback.backward.toFixed(2)}s; continued ${playback.continued}; frame reference identity ${playback.frameReferenceIsVideo}`);
        assert.ok(Math.abs(playback.firstPosition - playback.timeAtProgressRead) < 0.15,
            "video.value should receive currentTime on timeupdate");
        assert.ok(playback.duration > playback.forward);
        assert.ok(playback.forward > playback.backward, "forward and backward seeking should change currentTime");
        assert.equal(playback.continued, true, "playback should continue after seeking");
        assert.equal(playback.widthValue, "32", "video.value should receive videoWidth on loadedmetadata");
        assert.equal(playback.requestVideoFrameCallback, "function");
        assert.equal(playback.frameReferenceIsVideo, true,
            "the existing $property assignment should preserve the native video object identity");
        assert.match(playback.frameAttribute || "", /HTMLVideoElement/,
            "the Events pipeline should evaluate $this.frame and attempt assignment to the canvas target");
        assert.deepEqual(errors, [], `Browser errors: ${errors.join(" | ")}`);
        console.log(`Chromium native video: PASS (WebM ${media.bytes} bytes; ${playback.width}x24; duration ${playback.duration.toFixed(2)}s; seek ${playback.forward.toFixed(2)}s -> ${playback.backward.toFixed(2)}s; frame assignment reached existing Events pipeline)`);
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
