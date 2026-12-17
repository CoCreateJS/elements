const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

async function main() {
    const fixture = path.join(os.tmpdir(), "cocreate-elements-browser", "fixture.js");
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

        // CRUD creation adopts the DB UUID, then saves subsequent changes by update.
        await page.setContent(`<form id="create" storage="test" database="elements" array="contacts" object="">
          <input id="name" key="name" value="Ada">
          <input id="tags" key="tags[]" value="math">
        </form>`);
        await page.waitForFunction(() => document.querySelector("#name").save);
        const formSaveProbe = await page.evaluate(async () => {
            const before = window.__elementsHarness.requests.length;
            const result = await document.querySelector("#create").save();
            return { result, before, after: window.__elementsHarness.requests.length };
        });
        assert.equal(formSaveProbe.result.success, true);
        assert.equal(formSaveProbe.after, formSaveProbe.before + 1);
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

        // read=false and update=false are independent opt-outs; detached nodes lose updates.
        const readsBeforeBehavior = await page.evaluate(() => window.__elementsHarness.requests.filter(request => request.execute === "db.object.read").length);
        await page.setContent(`<input id="read-disabled" storage="test" database="elements" array="contacts" object="${created.object}" key="name" read="false" value="local">
          <input id="update-disabled" storage="test" database="elements" array="contacts" object="${created.object}" key="name" update="false" value="keep">`);
        assert.equal(await page.locator("#read-disabled").inputValue(), "local");
        await page.waitForFunction(() => document.querySelector("#update-disabled").value === "Ada Lovelace");
        assert.equal(await page.evaluate(() => window.__elementsHarness.requests.filter(request => request.execute === "db.object.read").length), readsBeforeBehavior + 1);
        await page.evaluate(async id => window.__elementsHarness.notifyObject(id, { uuid: id, name: "Another value" }), created.object);
        assert.equal(await page.locator("#update-disabled").inputValue(), "Ada Lovelace");
        assert.ok(await page.evaluate(() => window.__elementsHarness.requests.some(request => request.execute === "db.object.read")));

        // save=false blocks explicit writes; realtime=true saves user input, not programmatic assignment.
        await page.setContent(`<input id="save-disabled" storage="test" database="elements" array="contacts" object="${created.object}" key="name" save="false" value="blocked">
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

        // Delete is registered as an action, but the target API is absent on this revision.
        await page.setContent(`<button id="delete" storage="test" database="elements" array="contacts" object="${created.object}" actions="delete">Delete</button>`);
        await page.waitForTimeout(50);
        const deleteOutcome = await page.evaluate(() => new Promise(resolve => {
            const button = document.querySelector("#delete");
            button.addEventListener("actionsAbort", event => resolve(event.detail.error));
            setTimeout(() => resolve({ code: "timeout", message: "delete action did not settle" }), 1000);
            button.click();
        }));
        assert.equal(deleteOutcome.code, "delete-failed");
        assert.match(deleteOutcome.message, /delete is not a function/);
        assert.equal(await page.evaluate(() => window.__elementsHarness.requests.filter(request => request.execute === "db.object.delete").length), 0);

        // A real same-origin nested browsing context relays user events and tracks the clicked node.
        await page.setContent(`<iframe id="frame" srcdoc="<button id='inside'>inside</button>"></iframe>`);
        const frame = page.frameLocator("#frame");
        await frame.locator("#inside").click();
        await page.waitForFunction(() => document.querySelector("#frame").clickedElement?.id === "inside");

        // Form reset uses setValue and does not replace the resource identity.
        await page.setContent(`<form id="reset" storage="test" database="elements" array="contacts" object="${created.object}"><input id="reset-name" key="name" value="before"><button type="reset">Reset</button></form>`);
        await page.locator("button[type=reset]").click();
        assert.equal(await page.locator("#reset").getAttribute("object"), created.object);
        assert.equal(await page.locator("#reset-name").inputValue(), "");

        assert.deepEqual(errors, [], `Browser errors: ${errors.join(" | ")}`);
        console.log("Chromium regression: PASS (form create, individual update/retry, UUID correlation, Events awareness, behavior flags, delete gap reproduced, iframe relay, form reset)");
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
