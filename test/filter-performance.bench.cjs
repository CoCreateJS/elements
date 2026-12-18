const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

// Build the browser fixture with the test/browser webpack config before running
// this benchmark. Results are written to stdout; generated files stay in tmpdir.

async function main() {
    const fixture = path.join(os.tmpdir(), 'cocreate-elements-browser', 'fixture.js');
    const server = http.createServer((request, response) => {
        if (request.url === '/fixture.js') {
            response.setHeader('content-type', 'text/javascript');
            fs.createReadStream(fixture).pipe(response);
        } else {
            response.setHeader('content-type', 'text/html');
            response.end('<!doctype html><html><body><script src="/fixture.js"></script></body></html>');
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({ headless: true });
    const results = [];
    try {
        for (const size of [50, 500, 5000, 10000]) {
            for (let trial = 1; trial <= 3; trial++) {
                const page = await browser.newPage();
                const errors = [];
                page.on('pageerror', error => errors.push(error.message));
                await page.goto(`http://127.0.0.1:${server.address().port}`);
                await page.evaluate(() => window.__elementsReady);
                await page.evaluate(n => {
                    const records = new Map(Array.from({ length: n }, (_, i) => [`p${i}`, {
                        uuid: `p${i}`, active: true, rank: i, name: `Record ${i}`, nested: { label: `Label ${i}` }
                    }]));
                    const metrics = { records, requests: [], positionResponses: [], dbMs: 0, dbWorkMs: 0, domAdded: 0, domRemoved: 0 };
                    window.__bench = metrics;
                    const db = window.CoCreate.db;
                    const original = db.execute.bind(db);
                    const filtered = request => {
                        const query = request.filter?.query ?? {};
                        const values = [...records.values()].filter(record => Object.entries(query).every(([key, value]) => {
                            if (key === 'active') return record.active === (value === 'true' ? true : value === 'false' ? false : value);
                            return record[key] === value;
                        }));
                        const sorts = request.filter?.sort ?? [];
                        for (const { key, direction } of [...sorts].reverse())
                            values.sort((a, b) => direction === 'desc' ? b[key] - a[key] : a[key] - b[key]);
                        return values;
                    };
                    db.execute = async (request, options) => {
                        if (request.array !== 'bench') return original(request, options);
                        const begin = performance.now();
                        await new Promise(resolve => setTimeout(resolve, 1));
                        metrics.dbMs += performance.now() - begin;
                        metrics.requests.push(structuredClone(request));
                        const workStarted = performance.now();
                        const finish = result => { metrics.dbWorkMs += performance.now() - workStarted; return result; };
                        const all = filtered(request);
                        if (request.filter?.position) {
                            const start = request.filter.index ?? 0;
                            const limit = request.filter.limit ?? 0;
                            const position = Object.fromEntries(Object.keys(request.filter.position).map(uuid => {
                                const index = all.findIndex(record => record.uuid === uuid);
                                return [uuid, index >= start && (!limit || index < start + limit) ? index : null];
                            }));
                            const response = { success: true, execute: request.execute, array: request.array,
                                filter: { index: start, limit, position } };
                            metrics.positionResponses.push(structuredClone(response));
                            return finish(response);
                        }
                        if (request.object?.[0]?.uuid) {
                            return finish({ success: true, execute: request.execute, array: request.array,
                                object: request.object.map(({ uuid }) => records.get(uuid)).filter(Boolean).map(record => structuredClone(record)) });
                        }
                        const start = request.filter?.index ?? 0;
                        const limit = request.filter?.limit ?? 50;
                        const object = all.slice(start, limit === 0 ? undefined : start + limit).map(record => structuredClone(record));
                        return finish({ success: true, execute: request.execute, array: request.array, object,
                            awareness: ['bench-branch', ...object.map(record => record.uuid)],
                            filter: { ...request.filter, startingIndex: start, index: start + object.length, limit, count: all.length } });
                    };
                    metrics.started = performance.now();
                    new MutationObserver(entries => {
                        for (const entry of entries) {
                            for (const node of entry.addedNodes) if (node.nodeType === 1) metrics.domAdded += (node.matches?.('.bench-row') ? 1 : 0) + (node.querySelectorAll?.('.bench-row').length ?? 0);
                            for (const node of entry.removedNodes) if (node.nodeType === 1) metrics.domRemoved += (node.matches?.('.bench-row') ? 1 : 0) + (node.querySelectorAll?.('.bench-row').length ?? 0);
                        }
                    }).observe(document.body, { childList: true, subtree: true });
                    document.body.innerHTML = `<template id="bench-template" render-key="$data.object" render-as="record">
                      <article class="bench-row" data-id="$record.uuid"><span class="name">$record.name</span><span class="label">$record.nested.label</span></article>
                    </template><div id="source" class="source" storage="dev" database="app" array="bench" object="" filter-limit="${n}" render-query="$document #bench-template"></div>`;
                }, size);
                await page.waitForFunction(n => document.querySelectorAll('.bench-row').length === n, size, { timeout: 60000 });
                const initial = await page.evaluate(() => ({
                    ms: performance.now() - window.__bench.started,
                    dbMs: window.__bench.dbMs,
                    dbWorkMs: window.__bench.dbWorkMs,
                    clientMs: performance.now() - window.__bench.started - window.__bench.dbMs - window.__bench.dbWorkMs,
                    memoryBytes: performance.memory?.usedJSHeapSize ?? null,
                    requests: window.__bench.requests.length,
                    rows: document.querySelectorAll('.bench-row').length,
                    cursor: document.querySelector('#source').filter.index,
                    domAdded: window.__bench.domAdded
                }));

                const contribution = await page.evaluate(async () => {
                    const control = document.createElement('input');
                    control.id = 'bench-filter';
                    const nativeAdd = control.addEventListener.bind(control);
                    let inputListeners = 0;
                    control.addEventListener = (type, callback, options) => { if (type === 'input') inputListeners++; return nativeAdd(type, callback, options); };
                    control.setAttribute('filter-query', '$document .source[]');
                    control.setAttribute('filter-query-key', 'active');
                    control.setAttribute('filter-query-value', 'true');
                    control.setAttribute('filter-sort-key', 'rank');
                    control.setAttribute('filter-sort-direction', 'asc');
                    const before = window.__bench.requests.length;
                    const start = performance.now();
                    document.body.append(control);
                    while (window.__bench.requests.length === before || document.querySelector('#source').data?.filter?.sort?.[0]?.direction !== 'asc')
                        await new Promise(resolve => setTimeout(resolve, 0));
                    return { ms: performance.now() - start, dbMs: window.__bench.dbMs, requests: window.__bench.requests.length - before,
                        dbWorkMs: window.__bench.dbWorkMs,
                        inputListeners, elements: document.querySelector('#source').filter.elements.size,
                        targets: control.filter.targets.size, subscriptions: document.querySelector('#source').awareness.branchEvents.size };
                });
                const repeated = await page.evaluate(async () => {
                    const control = document.querySelector('#bench-filter');
                    const target = document.querySelector('#source');
                    const before = window.__bench.requests.length;
                    let start = performance.now();
                    for (let i = 0; i < 5; i++) await window.__filterTest.initialize(control);
                    const initializeMs = performance.now() - start;
                    const afterInitialize = window.__bench.requests.length;
                    start = performance.now();
                    for (let i = 0; i < 5; i++) window.__filterTest.getFilters();
                    const discoveryMs = performance.now() - start;
                    await new Promise(resolve => setTimeout(resolve, 20));
                    return { initializeMs, discoveryMs, dbRequests: window.__bench.requests.length - before,
                        initializeRequests: afterInitialize - before, filterAssociations: target.filter.elements.size,
                        controlTargets: control.filter.targets.size };
                });
                const contributionUpdate = await page.evaluate(async () => {
                    const target = document.querySelector('#source');
                    const control = document.querySelector('#bench-filter');
                    const before = window.__bench.requests.length;
                    const beforeDb = window.__bench.dbMs;
                    const beforeDbWork = window.__bench.dbWorkMs;
                    const start = performance.now();
                    control.setAttribute('filter-sort-direction', 'desc');
                    while (target.data?.filter?.sort?.[0]?.direction !== 'desc' ||
                        target.awareness.response.object[0]?.uuid !== `p${window.__bench.records.size - 1}`)
                        await new Promise(resolve => setTimeout(resolve, 0));
                    return { ms: performance.now() - start, dbMs: window.__bench.dbMs - beforeDb, dbWorkMs: window.__bench.dbWorkMs - beforeDbWork,
                        requests: window.__bench.requests.length - before,
                        first: target.awareness.response.object[0].uuid, last: target.awareness.response.object.at(-1).uuid,
                        cursor: target.filter.index };
                });
                const stationarity = await page.evaluate(async () => {
                    const target = document.querySelector('#source');
                    const array = target.awareness.response.object;
                    let splices = 0;
                    const originalSplice = array.splice.bind(array);
                    array.splice = (...args) => { splices++; return originalSplice(...args); };
                    const index = Math.floor(array.length / 2);
                    const beforeObject = array[index];
                    const uuid = beforeObject.uuid;
                    const node = document.querySelector(`[data-id="${uuid}"]`);
                    const record = { ...window.__bench.records.get(uuid), name: 'Stationary updated' };
                    window.__bench.records.set(uuid, record);
                    const before = window.__bench.requests.length;
                    const beforeDb = window.__bench.dbMs;
                    const beforeDbWork = window.__bench.dbWorkMs;
                    const start = performance.now();
                    window.__elementsHarness.emit('awareness.bench-branch', {
                        execute: 'db.object.update', success: true, array: 'bench', object: [{ uuid, name: record.name }]
                    });
                    while (array[index]?.name !== 'Stationary updated') await new Promise(resolve => setTimeout(resolve, 0));
                    return { ms: performance.now() - start, dbMs: window.__bench.dbMs - beforeDb, dbWorkMs: window.__bench.dbWorkMs - beforeDbWork,
                        requests: window.__bench.requests.length - before, splices, sameObject: array[index] === beforeObject,
                        sameNode: document.querySelector(`[data-id="${uuid}"]`) === node,
                        subscriptions: target.awareness.branchEvents.size };
                });
                const boundary = await page.evaluate(async n => {
                    const target = document.querySelector('#source');
                    const beforeLength = target.awareness.response.object.length;
                    const beforeCursor = target.filter.index;
                    const record = { uuid: 'inserted-at-window-end', active: true, rank: -1, name: 'Boundary', nested: { label: 'Boundary' } };
                    window.__bench.records.set(record.uuid, record);
                    const before = window.__bench.requests.length;
                    const beforePosition = window.__bench.positionResponses.length;
                    const beforeDb = window.__bench.dbMs;
                    const beforeDbWork = window.__bench.dbWorkMs;
                    const start = performance.now();
                    window.__elementsHarness.emit('awareness.bench-branch', {
                        execute: 'db.object.create', success: true, array: 'bench', object: [record]
                    });
                    while (window.__bench.positionResponses.length === beforePosition) await new Promise(resolve => setTimeout(resolve, 0));
                    return { ms: performance.now() - start, dbMs: window.__bench.dbMs - beforeDb, dbWorkMs: window.__bench.dbWorkMs - beforeDbWork,
                        requests: window.__bench.requests.length - before,
                        position: window.__bench.positionResponses.at(-1).filter.position[record.uuid],
                        lengthUnchanged: target.awareness.response.object.length === beforeLength,
                        cursorUnchanged: target.filter.index === beforeCursor };
                }, size);

                const insertion = await page.evaluate(async n => {
                    const target = document.querySelector('#source');
                    const beforeArray = target.awareness.response.object;
                    const oldAt49 = beforeArray[49].uuid;
                    const nodeAt49 = document.querySelector(`[data-id="${oldAt49}"]`);
                    const rank = n - 49.5;
                    const record = { uuid: 'inserted-in-window', active: true, rank, name: 'Inserted', nested: { label: 'Inserted' } };
                    window.__bench.records.set(record.uuid, record);
                    const before = window.__bench.requests.length;
                    const beforeDb = window.__bench.dbMs;
                    const beforeDbWork = window.__bench.dbWorkMs;
                    const start = performance.now();
                    window.__elementsHarness.emit('awareness.bench-branch', {
                        execute: 'db.object.create', success: true, array: 'bench', object: [record]
                    });
                    while (target.awareness.response.object.length !== n + 1) await new Promise(resolve => setTimeout(resolve, 0));
                    const array = target.awareness.response.object;
                    return { ms: performance.now() - start, dbMs: window.__bench.dbMs - beforeDb, dbWorkMs: window.__bench.dbWorkMs - beforeDbWork,
                        requests: window.__bench.requests.length - before,
                        positionResponse: window.__bench.positionResponses.at(-1),
                        insertedIndex: array.findIndex(item => item.uuid === record.uuid),
                        previous49Now50: array[50]?.uuid === oldAt49,
                        sameDomNode: document.querySelector(`[data-id="${oldAt49}"]`) === nodeAt49,
                        cursor: target.filter.index, count: target.data.filter.count };
                }, size);
                const outside = await page.evaluate(async n => {
                    const target = document.querySelector('#source');
                    const beforeLength = target.awareness.response.object.length;
                    const beforeCursor = target.filter.index;
                    const record = { uuid: 'inserted-outside-window', active: true, rank: -1, name: 'Outside', nested: { label: 'Outside' } };
                    window.__bench.records.set(record.uuid, record);
                    const before = window.__bench.requests.length;
                    const beforePosition = window.__bench.positionResponses.length;
                    const beforeDb = window.__bench.dbMs;
                    const beforeDbWork = window.__bench.dbWorkMs;
                    const start = performance.now();
                    window.__elementsHarness.emit('awareness.bench-branch', {
                        execute: 'db.object.create', success: true, array: 'bench', object: [record]
                    });
                    while (window.__bench.positionResponses.length === beforePosition) await new Promise(resolve => setTimeout(resolve, 0));
                    return { ms: performance.now() - start, dbMs: window.__bench.dbMs - beforeDb, dbWorkMs: window.__bench.dbWorkMs - beforeDbWork,
                        requests: window.__bench.requests.length - before,
                        positionResponse: window.__bench.positionResponses.at(-1),
                        lengthUnchanged: target.awareness.response.object.length === beforeLength,
                        cursorUnchanged: target.filter.index === beforeCursor };
                }, size);
                const leaving = await page.evaluate(async () => {
                    const target = document.querySelector('#source');
                    const item = target.awareness.response.object[10];
                    const record = { ...window.__bench.records.get(item.uuid), active: false };
                    window.__bench.records.set(item.uuid, record);
                    const before = window.__bench.requests.length;
                    const beforeDb = window.__bench.dbMs;
                    const beforeDbWork = window.__bench.dbWorkMs;
                    const start = performance.now();
                    window.__elementsHarness.emit('awareness.bench-branch', {
                        execute: 'db.object.update', success: true, array: 'bench', object: [{ uuid: item.uuid, active: false }]
                    });
                    while (target.awareness.response.object.some(entry => entry.uuid === item.uuid)) await new Promise(resolve => setTimeout(resolve, 0));
                    return { ms: performance.now() - start, dbMs: window.__bench.dbMs - beforeDb, dbWorkMs: window.__bench.dbWorkMs - beforeDbWork,
                        requests: window.__bench.requests.length - before, cursor: target.filter.index };
                });
                const deletion = await page.evaluate(async () => {
                    const target = document.querySelector('#source');
                    const item = target.awareness.response.object[10];
                    const node = document.querySelector(`[data-id="${item.uuid}"]`);
                    window.__bench.records.delete(item.uuid);
                    const beforeLength = target.awareness.response.object.length;
                    const before = window.__bench.requests.length;
                    const beforeDb = window.__bench.dbMs;
                    const beforeDbWork = window.__bench.dbWorkMs;
                    const start = performance.now();
                    window.__elementsHarness.emit('awareness.bench-branch', {
                        execute: 'db.object.delete', success: true, array: 'bench', object: [{ uuid: item.uuid }]
                    });
                    while (target.awareness.response.object.length === beforeLength) await new Promise(resolve => setTimeout(resolve, 0));
                    return { ms: performance.now() - start, dbMs: window.__bench.dbMs - beforeDb, dbWorkMs: window.__bench.dbWorkMs - beforeDbWork,
                        requests: window.__bench.requests.length - before, cursor: target.filter.index,
                        removedNode: !node.isConnected };
                });
                const batch = await page.evaluate(async () => {
                    const target = document.querySelector('#source');
                    const array = target.awareness.response.object;
                    const beforeOrder = array.map(record => record.uuid);
                    const a = window.__bench.records.get('p0');
                    const b = window.__bench.records.get('p1');
                    window.__bench.records.set('p0', { ...a, rank: 1 });
                    window.__bench.records.set('p1', { ...b, rank: 0 });
                    const before = window.__bench.requests.length;
                    const beforeDb = window.__bench.dbMs;
                    const beforeDbWork = window.__bench.dbWorkMs;
                    const cursor = target.filter.index;
                    const start = performance.now();
                    window.__elementsHarness.emit('awareness.bench-branch', {
                        execute: 'db.object.update', success: true, array: 'bench', object: [
                            { uuid: 'p0', rank: 1 }, { uuid: 'p1', rank: 0 }
                        ]
                    });
                    while (array.indexOf(array.find(record => record.uuid === 'p0')) < 0 ||
                        array.find(record => record.uuid === 'p0').rank !== 1) await new Promise(resolve => setTimeout(resolve, 0));
                    const order = array.map(record => record.uuid);
                    return { ms: performance.now() - start, dbMs: window.__bench.dbMs - beforeDb, dbWorkMs: window.__bench.dbWorkMs - beforeDbWork,
                        requests: window.__bench.requests.length - before, cursorUnchanged: target.filter.index === cursor,
                        orderCorrect: order.indexOf('p0') < order.indexOf('p1'),
                        changed: beforeOrder.join() !== order.join() };
                });
                const pagination = await page.evaluate(async () => {
                    const pager = document.createElement('div');
                    pager.id = 'pager';
                    pager.className = 'source';
                    pager.setAttribute('storage', 'dev');
                    pager.setAttribute('database', 'app');
                    pager.setAttribute('array', 'bench');
                    pager.setAttribute('object', '');
                    pager.setAttribute('filter-limit', '50');
                    const beforeDiscovery = window.__bench.requests.length;
                    const beforeDiscoveryDb = window.__bench.dbMs;
                    const beforeDiscoveryWork = window.__bench.dbWorkMs;
                    const discoveryStart = performance.now();
                    document.body.append(pager);
                    while (!pager.filter?.elements.size || !pager.data?.filter) await new Promise(resolve => setTimeout(resolve, 0));
                    const discovery = { ms: performance.now() - discoveryStart,
                        dbMs: window.__bench.dbMs - beforeDiscoveryDb, dbWorkMs: window.__bench.dbWorkMs - beforeDiscoveryWork,
                        requests: window.__bench.requests.length - beforeDiscovery };
                    const first = { cursor: pager.filter.index, start: pager.data.filter.startingIndex,
                        length: pager.awareness.response.object.length };
                    const before = window.__bench.requests.length;
                    const beforeDb = window.__bench.dbMs;
                    const beforeDbWork = window.__bench.dbWorkMs;
                    const start = performance.now();
                    await pager.read();
                    return { discovery, ms: performance.now() - start, dbMs: window.__bench.dbMs - beforeDb, dbWorkMs: window.__bench.dbWorkMs - beforeDbWork,
                        requests: window.__bench.requests.length - before, first,
                        secondRequestIndex: window.__bench.requests.at(-1).filter.index,
                        finalCursor: pager.filter.index, finalLength: pager.awareness.response.object.length };
                });

                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                const listeners = await page.evaluate(() => ({
                    domAdded: window.__bench.domAdded, domRemoved: window.__bench.domRemoved,
                    memoryBytes: performance.memory?.usedJSHeapSize ?? null,
                    filterAssociations: document.querySelector('#source').filter.elements.size,
                    controlTargets: document.querySelector('#bench-filter').filter.targets.size,
                    branchSubscriptions: document.querySelector('#source').awareness.branchEvents.size,
                    inputListeners: document.querySelector('#bench-filter').filter.elements.size
                }));
                results.push({ size, trial, initial, contribution, repeated, contributionUpdate,
                    stationary: stationarity, boundary, insertion, outside, leaving, deletion, batch, pagination, listeners, errors });
                await page.close();
            }
        }
        process.stdout.write(JSON.stringify(results, null, 2));
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
