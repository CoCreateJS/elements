const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

async function main() {
    const fixture = process.env.COCREATE_ELEMENTS_BROWSER_FIXTURE || path.join(os.tmpdir(), "cocreate-elements-browser", "fixture.js");
    assert.ok(fs.existsSync(fixture), `Missing browser fixture: ${fixture}`);
    const server = http.createServer((request, response) => {
        if (request.url === "/fixture.js") {
            response.setHeader("content-type", "text/javascript");
            fs.createReadStream(fixture).pipe(response);
            return;
        }
        response.setHeader("content-type", "text/html");
        response.end("<!doctype html><html><head></head><body><script src='/fixture.js'></script></body></html>");
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.evaluate(() => window.__elementsReady);
        // Preserve the initialized document and its delegated event listeners.
        const setContent = html => page.evaluate(markup => { document.body.innerHTML = markup; }, html);

        // CRUD creation adopts the DB UUID, then saves subsequent changes by update.
        await setContent(`<form id="create" storage="test" database="elements" array="contacts" object="">
          <input id="name" key="name" value="Ada">
          <input id="tags" key="tags[]" value="math">
        </form>`);
        await page.waitForFunction(() => document.querySelector("#name").save);
        const formSaveProbe = await page.evaluate(async () => {
            const before = window.__elementsHarness.requests.length;
            const result = await document.querySelector("#create").save();
            return { result, creates: window.__elementsHarness.requests.slice(before).filter(request => request.execute === "db.object.create").length };
        });
        assert.equal(formSaveProbe.result.success, true);
        assert.equal(formSaveProbe.creates, 1);
        const created = await page.evaluate(() => ({
            object: document.querySelector("#create").getAttribute("object"),
            request: [...window.__elementsHarness.requests].reverse().find(request => request.execute === "db.object.create")
        }));
        assert.ok(created.object, "create response should assign a UUID to the form");
        assert.equal(created.request.execute, "db.object.create");
        assert.equal(created.request.array, "contacts");
        assert.equal(created.request.object[0].name, "Ada");
        assert.deepEqual(created.request.object[0].tags, ["math"]);
        assert.ok(created.request.uuid, "Socket envelope must carry a correlation UUID");

        await page.evaluate(() => {
            document.querySelector("#name").value = "Ada Lovelace";
            return document.querySelector("#name").save();
        });
        const updated = await page.evaluate(() => [...window.__elementsHarness.requests].reverse().find(request => request.execute === "db.object.update"));
        assert.equal(updated.execute, "db.object.update");
        assert.equal(updated.object[0].uuid, created.object);
        assert.equal(updated.object[0].name, "Ada Lovelace");

        // An actual shared Events awareness event updates a matching element.
        await page.evaluate(async id => {
            await window.__elementsHarness.notifyObject(id, { uuid: id, name: "Grace Hopper" });
        }, created.object);
        assert.equal(await page.locator("#name").inputValue(), "Grace Hopper");

        // The form owns awareness; inherited fields retain their individual save methods.
        assert.deepEqual(await page.evaluate(() => ({
            form: !!document.querySelector("#create").awareness,
            name: !!document.querySelector("#name").awareness,
            tags: !!document.querySelector("#tags").awareness
        })), { form: true, name: false, tags: false });

        // A late inherited field receives a delegated read without resetting siblings.
        await page.evaluate(() => {
            document.querySelector("#name").value = "Unsaved sibling";
            const field = document.createElement("input");
            field.id = "late-name";
            field.setAttribute("key", "name");
            document.querySelector("#create").append(field);
        });
        await page.waitForFunction(() => document.querySelector("#late-name").value === "Ada Lovelace");
        assert.equal(await page.locator("#name").inputValue(), "Unsaved sibling");
        assert.equal(await page.evaluate(() => !!document.querySelector("#late-name").awareness), false);

        // Ordinary non-awaited Events emissions serialize overlapping form updates.
        await page.evaluate(id => window.__elementsHarness.records.get("contacts").get(id).email = "frank@example.test", created.object);
        await setContent(`<form id="sequence-form" storage="test" database="elements" array="contacts" object="${created.object}">
          <input id="sequence-name" key="name">
          <input id="sequence-email" key="email">
        </form>`);
        await page.waitForFunction(() => document.querySelector("#sequence-email").value === "frank@example.test");
        await page.evaluate(() => {
            const name = document.querySelector("#sequence-name");
            const original = name.setValue.bind(name);
            window.__sequenceGate = {};
            window.__sequenceGate.started = new Promise(resolve => { window.__sequenceGate.start = resolve; });
            window.__sequenceGate.release = new Promise(resolve => { window.__sequenceGate.releaseNow = resolve; });
            name.setValue = async (value, skip) => {
                if (value === "older") {
                    window.__sequenceGate.start();
                    await window.__sequenceGate.release;
                }
                return original(value, skip);
            };
            const send = (nameValue, emailValue) => window.__elementsHarness.emit(`awareness.${document.querySelector("#sequence-form").getAttribute("object")}`, {
                execute: "db.object.update", success: true, array: "contacts",
                object: [{ uuid: document.querySelector("#sequence-form").getAttribute("object"), name: nameValue, email: emailValue }]
            });
            send("older", "older@example.test");
            return window.__sequenceGate.started.then(() => {
                send("newer", "newer@example.test");
            });
        });
        assert.equal(await page.locator("#sequence-email").inputValue(), "frank@example.test");
        await page.evaluate(() => window.__sequenceGate.releaseNow());
        await page.waitForFunction(() => document.querySelector("#sequence-name").value === "newer" &&
            document.querySelector("#sequence-email").value === "newer@example.test");
        await page.evaluate(() => {
            const name = document.querySelector("#sequence-name");
            const original = name.setValue.bind(name);
            window.__awaitedGate = {};
            window.__awaitedGate.started = new Promise(resolve => { window.__awaitedGate.start = resolve; });
            window.__awaitedGate.release = new Promise(resolve => { window.__awaitedGate.releaseNow = resolve; });
            name.setValue = async (value, skip) => {
                if (value === "awaited") {
                    window.__awaitedGate.start();
                    await window.__awaitedGate.release;
                }
                return original(value, skip);
            };
            const id = document.querySelector("#sequence-form").getAttribute("object");
            window.__awaitedEmissionDone = false;
            window.__awaitedEmission = window.__elementsHarness.emit(`awareness.${id}`, {
                await: true, execute: "db.object.update", success: true, array: "contacts",
                object: [{ uuid: id, name: "awaited", email: "awaited@example.test" }]
            }).then(() => { window.__awaitedEmissionDone = true; });
            return window.__awaitedGate.started;
        });
        assert.equal(await page.evaluate(() => window.__awaitedEmissionDone), false);
        await page.evaluate(() => window.__awaitedGate.releaseNow());
        await page.evaluate(() => window.__awaitedEmission);
        assert.equal(await page.evaluate(() => window.__awaitedEmissionDone), true);
        assert.equal(await page.locator("#sequence-name").inputValue(), "awaited");
        await page.evaluate(() => {
            const name = document.querySelector("#sequence-name");
            const original = name.setValue.bind(name);
            name.setValue = async (value, skip) => {
                if (value === "reject-in-events") throw new Error("expected awareness setter rejection");
                return original(value, skip);
            };
            window.__eventFailure = null;
            window.reportError = error => { window.__eventFailure = { message: error.message }; };
            const id = document.querySelector("#sequence-form").getAttribute("object");
            window.__elementsHarness.emit(`awareness.${id}`, {
                execute: "db.object.update", success: true, array: "contacts",
                object: [{ uuid: id, name: "reject-in-events", email: "rejected@example.test" }]
            });
        });
        await page.waitForFunction(() => window.__eventFailure?.message === "expected awareness setter rejection");
        const eventFailure = await page.evaluate(() => window.__eventFailure);
        assert.equal(eventFailure.message, "expected awareness setter rejection");
        await page.evaluate(() => {
            const id = document.querySelector("#sequence-form").getAttribute("object");
            window.__elementsHarness.emit(`awareness.${id}`, {
                execute: "db.object.update", success: true, array: "contacts",
                object: [{ uuid: id, name: "after-rejection", email: "after-rejection@example.test" }]
            });
        });
        await page.waitForFunction(() => document.querySelector("#sequence-name").value === "after-rejection");
        assert.deepEqual(errors, [], `Browser errors after awareness delivery: ${errors.join(" | ")}`);

        // Actual Render owns the source method; Elements delivers the DB response.
        await setContent(`<template id="contact-template" render-key="$data.object" render-as="contact">
          <article class="rendered-contact">$contact.name</article>
        </template>
        <div id="render-source" storage="test" database="elements" array="contacts" render-query="$document #contact-template"></div>`);
        await page.waitForFunction(() => typeof document.querySelector("#render-source").renderData === "function");
        await page.evaluate(id => document.querySelector("#render-source").setAttribute("object", id), created.object);
        await page.waitForFunction(() => document.querySelector(".rendered-contact")?.textContent.trim() === "Ada Lovelace");
        await page.evaluate(id => window.__elementsHarness.notifyObject(id, { uuid: id, name: "Rendered update" }), created.object);
        await page.waitForFunction(() => document.querySelector(".rendered-contact")?.textContent.trim() === "Rendered update");
        assert.equal(await page.locator(".rendered-contact").count(), 1);

        // read=false and update=false are independent opt-outs; detached nodes lose updates.
        await setContent(`<input id="read-disabled" storage="test" database="elements" array="contacts" object="${created.object}" key="name" read="false" value="local">
          <input id="update-disabled" storage="test" database="elements" array="contacts" object="${created.object}" key="name" update="false" value="keep">`);
        assert.equal(await page.locator("#read-disabled").inputValue(), "local");
        await page.waitForFunction(() => document.querySelector("#update-disabled").value === "Ada Lovelace");
        assert.equal(await page.locator("#read-disabled").inputValue(), "local");
        await page.evaluate(async id => window.__elementsHarness.notifyObject(id, { uuid: id, name: "Another value" }), created.object);
        assert.equal(await page.locator("#update-disabled").inputValue(), "Ada Lovelace");
        assert.ok(await page.evaluate(() => window.__elementsHarness.requests.some(request => request.execute === "db.object.read")));

        // save=false blocks explicit writes; realtime=true saves user input, not programmatic assignment.
        await setContent(`<input id="save-disabled" storage="test" database="elements" array="contacts" object="${created.object}" key="name" save="false" value="blocked">
          <input id="realtime" storage="test" database="elements" array="contacts" object="${created.object}" key="name" realtime="true">`);
        await page.waitForFunction(() => document.querySelector("#realtime").value === "Ada Lovelace");
        const beforeBlockedSave = await page.evaluate(() => window.__elementsHarness.requests.length);
        await page.evaluate(() => document.querySelector("#save-disabled").save());
        assert.equal(await page.evaluate(() => window.__elementsHarness.requests.length), beforeBlockedSave);
        await page.locator("#realtime").fill("Realtime edit");
        await page.waitForFunction(() => window.__elementsHarness.requests.some(request =>
            request.execute === "db.object.update" && request.object?.[0]?.name === "Realtime edit"));

        // A failed update response leaves the element callable for retry.
        await page.evaluate(() => window.__elementsHarness.failNext("db.object.update"));
        const failedSave = await page.evaluate(() => {
            const input = document.querySelector("#realtime");
            input.value = "Retry value";
            return input.save();
        });
        assert.equal(failedSave.success, false);
        const retrySave = await page.evaluate(() => document.querySelector("#realtime").save());
        assert.equal(retrySave.success, true);
        assert.equal(retrySave.object[0].name, "Retry value");

        // A real same-origin nested browsing context relays user events and tracks the clicked node.
        await setContent(`<iframe id="frame" srcdoc="<button id='inside'>inside</button>"></iframe>`);
        const frame = page.frameLocator("#frame");
        await frame.locator("#inside").click();
        await page.waitForFunction(() => document.querySelector("#frame").clickedElement?.id === "inside");

        // Reloading a frame clears interaction state and relays the new document once.
        await page.evaluate(() => {
            window.__frameClicks = [];
            document.addEventListener("click", event => {
                if (event.detail?.originalEvent)
                    window.__frameClicks.push(event.detail.target.id);
            });
            document.querySelector("#frame").srcdoc = "<button id='replacement'>replacement</button>";
        });
        await frame.locator("#replacement").waitFor();
        await page.waitForFunction(() => document.querySelector("#frame").clickedElement === null);
        await frame.locator("#replacement").click();
        await page.waitForFunction(() => document.querySelector("#frame").clickedElement?.id === "replacement");
        assert.deepEqual(await page.evaluate(() => window.__frameClicks), ["replacement"]);

        // Removing a frame must not propagate events from its former document.
        const detached = await page.evaluate(() => {
            const frame = document.querySelector("#frame");
            const oldDocument = frame.contentDocument;
            const oldTarget = oldDocument.querySelector("#replacement");
            const before = window.__frameClicks.length;
            const event = new oldDocument.defaultView.MouseEvent("click", { bubbles: true });
            frame.remove();
            oldTarget.dispatchEvent(event);
            return { before, after: window.__frameClicks.length,
                connected: frame.isConnected };
        });
        assert.equal(detached.connected, false);
        assert.equal(detached.after, detached.before);

        // An opaque sandboxed document is not accessible to the parent relay.
        await setContent(`<iframe id="opaque" sandbox srcdoc="<button>opaque</button>"></iframe>
          <button id="outside">outside</button>`);
        await page.frameLocator("#opaque").locator("button").click();
        assert.equal(await page.evaluate(() => document.querySelector("#opaque").contentDocument), null);
        await page.locator("#outside").click();
        assert.equal(await page.evaluate(() => document.clickedElement?.id), "outside");

        // Independent data-key namespaces work without a DB binding.
        await setContent(`<form id="data" data-key="stripe"><input stripe-key="$data.execute" value="stripe.charge"><input stripe-key="amount" value="42"></form>`);
        await page.waitForFunction(() => typeof document.querySelector("#data").getData === "function");
        const data = await page.evaluate(() => document.querySelector("#data").getData());
        assert.equal(data.execute, "stripe.charge");
        assert.equal(String(data.stripe.amount), "42");
        await page.evaluate(() => document.querySelector("#data").setData({ stripe: { amount: "99" } }));
        assert.equal(await page.locator("[stripe-key=amount]").inputValue(), "99");

        // Form reset uses setValue and does not replace the resource identity.
        await setContent(`<form id="reset" storage="test" database="elements" array="contacts" object="${created.object}"><input id="reset-name" key="name" value="before"><button type="reset">Reset</button></form>`);
        await page.locator("button[type=reset]").click();
        assert.equal(await page.locator("#reset").getAttribute("object"), created.object);
        assert.equal(await page.locator("#reset-name").inputValue(), "");

        // Explicit delete dispatches through Actions without an element.delete method.
        await setContent(`<button id="delete" storage="test" database="elements" array="contacts" object="${created.object}" actions="delete">Delete</button>`);
        await page.waitForTimeout(50);
        const beforeDelete = await page.evaluate(() => window.__elementsHarness.requests.filter(request => request.execute === "db.object.delete").length);
        await page.locator("#delete").click();
        await page.waitForFunction(before => window.__elementsHarness.requests.filter(request =>
            request.execute === "db.object.delete").length === before + 1, beforeDelete);
        const deleted = await page.evaluate(() => window.__elementsHarness.requests.filter(request =>
            request.execute === "db.object.delete").at(-1));
        assert.equal(deleted.object[0].uuid, created.object);

        assert.deepEqual(errors, [], `Browser errors: ${errors.join(" | ")}`);
        console.log("Chromium regression: PASS (form create, individual update/retry, UUID correlation, Events awareness, behavior flags, explicit delete, iframe relay, form reset)");
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
