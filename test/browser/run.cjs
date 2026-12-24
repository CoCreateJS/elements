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
        assert.deepEqual(await page.evaluate(() => ["init", "initPrefix", "initElements", "disconnect"].map(key => typeof window.__elementsHarness.events?.[key])),
            ["function", "function", "function", "function"], "Elements must expose the initialized declarative Events module");
        // Preserve the initialized document and its delegated event listeners.
        const setContent = html => page.evaluate(markup => { document.body.innerHTML = markup; }, html);

        const foreignRealm = await page.evaluate(async () => {
            const frame = document.createElement("iframe");
            const loaded = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
            frame.srcdoc = "<!doctype html><body></body>";
            document.body.append(frame);
            await loaded;

            const foreignDocument = frame.contentDocument;
            const literal = foreignDocument.createElement("input");
            literal.setAttribute("title", "literal");
            const evaluated = foreignDocument.createElement("input");
            evaluated.value = "true";
            evaluated.setAttribute("input.value", "$this.value");
            const detached = foreignDocument.createElement("p");
            detached.setAttribute("title", "detached");

            const adopted = foreignDocument.createElement("p");
            adopted.setAttribute("title", "adopted");
            document.adoptNode(adopted);

            const svg = foreignDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
            svg.setAttribute("title", "svg");

            const nestedFrame = foreignDocument.createElement("iframe");
            const nestedLoaded = new Promise(resolve => nestedFrame.addEventListener("load", resolve, { once: true }));
            nestedFrame.srcdoc = "<!doctype html><body></body>";
            foreignDocument.body.append(nestedFrame);
            await nestedLoaded;
            const nested = nestedFrame.contentDocument.createElement("p");
            nested.setAttribute("title", "nested");

            const read = async (element, name) => [
                Element.prototype.getAttribute.call(element, name),
                await Element.prototype.getAttributeAsync.call(element, name)
            ];
            const invalid = [null, {}, { nodeType: 1 }, document.createTextNode("text"), document];
            const rejects = method => Promise.all(invalid.map(async element => {
                try {
                    await method.call(element, "title");
                    return false;
                } catch (error) {
                    return error.message === "First argument must be an Element";
                }
            }));
            return {
                literal: await read(literal, "title"),
                evaluated: await read(evaluated, "input.value"),
                detached: await read(detached, "title"),
                adopted: await read(adopted, "title"),
                svg: await read(svg, "title"),
                nested: await read(nested, "title"),
                invalidSync: await rejects(Element.prototype.getAttribute),
                invalidAsync: await rejects(Element.prototype.getAttributeAsync),
                iframeCoCreate: typeof frame.contentWindow.CoCreate
            };
        });
        assert.deepEqual(foreignRealm, {
            literal: ["literal", "literal"],
            evaluated: ["$this.value", "true"],
            detached: ["detached", "detached"],
            adopted: ["adopted", "adopted"],
            svg: ["svg", "svg"],
            nested: ["nested", "nested"],
            invalidSync: [true, true, true, true, true],
            invalidAsync: [true, true, true, true, true],
            iframeCoCreate: "undefined"
        }, "attribute getters support same-origin foreign-realm elements without initializing another runtime");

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
        const originalRenderNode = await page.evaluate(() => document.querySelector(".rendered-contact"));
        await page.evaluate(() => {
            const source = document.querySelector("#render-source");
            const template = document.createElement("template");
            template.id = "late-contact-template";
            template.setAttribute("render-key", "$data.object");
            template.setAttribute("render-as", "contact");
            template.innerHTML = `<aside class="late-rendered-contact">$contact.name</aside>`;
            document.body.append(template);
            source.setAttribute("render-query", "$document #contact-template, $document #late-contact-template");
        });
        await page.evaluate(() => document.querySelector("#render-source").read());
        await page.waitForFunction(() => [...document.querySelectorAll(".late-rendered-contact")]
            .some(node => node.textContent.trim() === "Ada Lovelace"));
        await page.evaluate(id => window.__elementsHarness.notifyObject(id, { uuid: id, name: "Both templates" }), created.object);
        await page.waitForFunction(() => document.querySelector(".rendered-contact")?.textContent.trim() === "Both templates" &&
            document.querySelector(".late-rendered-contact")?.textContent.trim() === "Both templates");
        await page.evaluate(() => {
            window.__lateTemplate = document.querySelector("#late-contact-template");
            window.__lateTemplate.remove();
        });
        await page.evaluate(id => window.__elementsHarness.notifyObject(id, { uuid: id, name: "Late template detached" }), created.object);
        await page.waitForFunction(() => document.querySelector(".rendered-contact")?.textContent.trim() === "Late template detached");
        assert.equal(await page.locator(".late-rendered-contact").count(), 1);
        assert.equal(await page.locator(".late-rendered-contact").textContent(), "Both templates",
            "removing a template stops future awareness delivery to it without deleting its rendered output");
        await page.evaluate(() => document.body.append(window.__lateTemplate));
        await page.evaluate(() => document.querySelector("#render-source").read());
        await page.waitForFunction(() => [...document.querySelectorAll(".late-rendered-contact")]
            .some(node => node.textContent.trim() === "Ada Lovelace"));
        assert.equal(await page.evaluate(() => document.querySelector(".rendered-contact")) === originalRenderNode, true,
            "updates and template reconnects preserve the existing Render node identity");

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

        // Independent data-prefix namespaces work without a DB binding.
        await setContent(`<form id="data" data-prefix="stripe"><input stripe-key="$data.execute" value="stripe.charge"><input stripe-key="amount" value="42"></form>`);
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

        // Filter position queries use the Elements request and consume metadata-only DB responses.
        await page.evaluate(() => {
            const records = new Map(Array.from({ length: 100 }, (_, index) => [`p${index}`, {
                uuid: `p${index}`, active: true, price: index, name: `Product ${index}`, meta: { keep: true }
            }]));
            const probe = { records, requests: [], positionResponses: [] };
            window.__filterProbe = probe;
            const db = window.CoCreate.db;
            const original = db.execute.bind(db);
            db.execute = async (request, options) => {
                if (request.array !== "products") return original(request, options);
                probe.requests.push({ request: structuredClone(request), options: options && structuredClone(options) });
                const all = [...records.values()].filter(record => request.filter?.query?.active === undefined ||
                    record.active === request.filter.query.active);
                for (const { key, direction } of [...(request.filter?.sort ?? [])].reverse())
                    all.sort((a, b) => direction === "desc" ? b[key] - a[key] : a[key] - b[key]);
                if (request.filter?.position) {
                    const start = request.filter.index ?? 0;
                    const limit = request.filter.limit ?? 50;
                    const position = Object.fromEntries(Object.keys(request.filter.position).map(uuid => {
                        const index = all.findIndex(record => record.uuid === uuid);
                        return [uuid, index >= start && (limit === 0 || index < start + limit) ? index : null];
                    }));
                    const response = { success: true, execute: request.execute, array: request.array,
                        filter: { index: start, limit, position } };
                    probe.positionResponses.push(structuredClone(response));
                    return response;
                }
                if (request.object?.length && request.object[0]?.uuid) {
                    const object = request.object.map(({ uuid }) => records.get(uuid)).filter(Boolean).map(record => structuredClone(record));
                    return { success: true, execute: request.execute, array: request.array, object };
                }
                const start = request.filter?.startingIndex ?? request.filter?.index ?? 0;
                const limit = request.filter?.limit ?? 50;
                const object = all.slice(start, limit === 0 ? undefined : start + limit).map(record => structuredClone(record));
                return { success: true, execute: request.execute, array: request.array, object,
                    awareness: ["products-branch", ...object.map(record => record.uuid)],
                    filter: { ...request.filter, startingIndex: start, index: start + object.length, limit, count: all.length } };
            };
        });
        await setContent(`<template id="products-template" render-key="$data.object" render-as="product">
          <article class="position-product" data-id="$product.uuid">$product.name</article>
        </template>
        <div id="products" storage="dev" database="app" array="products" object=""
          filter='{"query":{"active":true},"sort":[{"key":"price","direction":"asc"}],"limit":50}'
          render-query="$document #products-template"></div>`);
        await page.waitForFunction(() => document.querySelectorAll(".position-product").length === 50);
        const initialPositionWindow = await page.evaluate(() => ({
            filter: document.querySelector("#products").filter.get(),
            cursor: document.querySelector("#products").filter.index,
            loaded: document.querySelector("#products").awareness.response.object.length,
            requests: window.__filterProbe.requests
        }));
        assert.equal(initialPositionWindow.filter.index, 50);
        assert.equal(initialPositionWindow.cursor, 50);
        assert.equal(initialPositionWindow.loaded, 50);
        assert.equal(initialPositionWindow.requests.length, 1);
        assert.equal(initialPositionWindow.requests[0].request.filter.index, 0);
        assert.equal(initialPositionWindow.requests[0].request.filter.limit, 50);

        await page.evaluate(() => {
            window.__product49Node = document.querySelector('[data-id="p49"]');
            window.__filterProbe.records.set("new-product", {
                uuid: "new-product", active: true, price: 48.5, name: "Inserted product", meta: { keep: true }
            });
            window.__elementsHarness.emit("awareness.products-branch", {
                execute: "db.object.create", success: true, array: "products",
                object: [{ uuid: "new-product", active: true, price: 48.5, name: "Inserted product", meta: { keep: true } }]
            });
        });
        await page.waitForFunction(() => document.querySelector("#products").filter.index === 51);
        const positionReconciliation = await page.evaluate(() => {
            const target = document.querySelector("#products");
            const ids = [...target.awareness.response.object].map(record => record.uuid);
            const positionRequest = window.__filterProbe.requests.find(entry => entry.request.filter?.position)?.request;
            const targetedRead = window.__filterProbe.requests.find(entry => entry.request.object?.[0]?.uuid === "new-product")?.request;
            return { ids, cursor: target.filter.index, responseIndex: target.awareness.response.filter.index,
                count: target.awareness.response.filter.count, rendered: document.querySelectorAll(".position-product").length,
                sameDomNode: window.__product49Node === document.querySelector('[data-id="p49"]'),
                positionRequest, positionResponse: window.__filterProbe.positionResponses[0], targetedRead };
        });
        assert.equal(positionReconciliation.ids.length, 51);
        assert.equal(positionReconciliation.ids[49], "new-product");
        assert.equal(positionReconciliation.ids[50], "p49");
        assert.equal(positionReconciliation.cursor, 51);
        assert.equal(positionReconciliation.responseIndex, 51);
        assert.equal(positionReconciliation.count, 100, "Awareness must not fabricate filter.count");
        assert.equal(positionReconciliation.rendered, 51);
        assert.equal(positionReconciliation.sameDomNode, true, "Render should retain unaffected DOM identity");
        assert.deepEqual(positionReconciliation.positionRequest.object, []);
        assert.equal(positionReconciliation.positionRequest.filter.index, 0);
        assert.equal(positionReconciliation.positionRequest.filter.limit, 50);
        assert.deepEqual(positionReconciliation.positionRequest.filter.position, { "new-product": null });
        assert.deepEqual(positionReconciliation.positionResponse.filter.position, { "new-product": 49 });
        assert.equal(Object.hasOwn(positionReconciliation.positionResponse, "object"), false);
        assert.equal(positionReconciliation.targetedRead.object[0].uuid, "new-product");
        assert.equal(positionReconciliation.targetedRead.filter?.position, undefined);

        await page.evaluate(() => {
            window.__filterProbe.records.set("outside-window", {
                uuid: "outside-window", active: true, price: 500, name: "Outside", meta: { keep: true }
            });
            window.__elementsHarness.emit("awareness.products-branch", {
                execute: "db.object.create", success: true, array: "products",
                object: [{ uuid: "outside-window", active: true, price: 500, name: "Outside", meta: { keep: true } }]
            });
        });
        await page.waitForFunction(() => window.__filterProbe.positionResponses.length === 2);
        const outsideWindow = await page.evaluate(() => ({
            cursor: document.querySelector("#products").filter.index,
            length: document.querySelector("#products").awareness.response.object.length,
            position: window.__filterProbe.positionResponses.at(-1).filter.position
        }));
        assert.equal(outsideWindow.cursor, 51);
        assert.equal(outsideWindow.length, 51);
        assert.deepEqual(outsideWindow.position, { "outside-window": null });

        await page.evaluate(() => {
            const target = document.querySelector("#products");
            target.setAttribute("filter", JSON.stringify({ query: { active: false }, limit: 50 }));
        });
        await page.waitForFunction(() => document.querySelector("#products").awareness.response?.object.length === 0);
        const positionCountAtEmptyWindow = await page.evaluate(() => window.__filterProbe.positionResponses.length);
        await page.evaluate(() => window.__elementsHarness.emit("awareness.products-branch", {
            execute: "db.object.create", success: true, array: "products",
            object: [{ uuid: "inactive", active: false, price: 1, name: "Inactive" }]
        }));
        await page.waitForTimeout(30);
        assert.equal(await page.evaluate(() => window.__filterProbe.positionResponses.length), positionCountAtEmptyWindow,
            "An empty loaded window must not issue an unrestricted position query.");

        await page.evaluate(() => {
            const target = document.createElement("div");
            target.id = "dynamic-keyless-filter-target";
            target.setAttribute("storage", "dev");
            target.setAttribute("database", "app");
            target.setAttribute("array", "products");
            target.setAttribute("object", "");
            document.body.append(target);
        });
        await page.waitForTimeout(20);
        const beforeDynamicFilter = await page.evaluate(() => window.__filterProbe.requests.length);
        await page.evaluate(() => {
            const control = document.createElement("input");
            control.setAttribute("filter-query", "$document #dynamic-keyless-filter-target");
            control.setAttribute("filter-key", "query.active");
            control.setAttribute("filter-value", "true");
            document.body.append(control);
        });
        await page.waitForTimeout(50);
        const dynamicFilterActivation = await page.evaluate(before => ({
            associated: document.querySelector("#dynamic-keyless-filter-target").filter?.elements.size,
            hasRead: typeof document.querySelector("#dynamic-keyless-filter-target").read === "function",
            requestDelta: window.__filterProbe.requests.length - before,
            query: window.__filterProbe.requests.at(-1)?.request.filter?.query
        }), beforeDynamicFilter);
        assert.equal(dynamicFilterActivation.associated, 1);
        assert.equal(dynamicFilterActivation.hasRead, true);
        assert.ok(dynamicFilterActivation.requestDelta > 0, "a dynamic external filter activates the target read");
        assert.deepEqual(dynamicFilterActivation.query, { active: "true" });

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
