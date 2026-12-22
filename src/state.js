import { getData, setData, queryElements } from "@cocreate/utils/browser";

// Isolated candidate. No listeners or storage access until explicitly initialized.
const ids = value => typeof value === "string" ? [...new Set(value.split(",").map(id => id.trim()).filter(Boolean))] : [];
const safe = key => typeof key === "string" && !!key && !["__proto__", "constructor", "prototype"].includes(key.toLowerCase());
const read = storage => {
    try {
        const data = JSON.parse(storage.getItem("state") || "{}");
        return data && typeof data === "object" && !Array.isArray(data) ? data : {};
    } catch { return {}; }
};

export function createState({ root = document, window: win = root.defaultView,
    collect = getData, apply = setData, query = queryElements } = {}) {
    const storage = win.sessionStorage;
    const history = win.history;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const listeners = new WeakSet();
    const originals = new WeakMap();
    const eligible = async element => !element.closest?.("[template]") &&
        await element.getAttributeAsync("state-set-data") !== "false" &&
        await element.getAttributeAsync("set-data") !== "false";
    let observer, initialized = false;
    const readers = () => root.querySelectorAll("[state-id], [id]");
    const keys = async element => ids(await element.getAttributeAsync("state-id") || element.id).filter(safe);
    const snapshot = () => ({
        sessionState: JSON.stringify(read(storage)),
        title: root.title, url: win.location.href
    });
    async function sync() {
        const service = win.navigator.serviceWorker;
        if (!service) return;
        const worker = service.controller || (await service.ready).active;
        worker?.postMessage({ action: "setActiveState",
            state: storage.getItem("state") || "{}",
            theme: win.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" });
    }
    async function restore(elements = readers(), changed) {
        const state = read(storage);
        for (const element of elements) {
            if (!await eligible(element)) continue;
            const names = await keys(element);
            if (changed && !names.some(key => changed.has(key))) continue;
            const data = Object.assign(Object.create(null), ...names.filter(key => Object.hasOwn(state, key)).map(key => state[key]));
            let previous = originals.get(element);
            if (!previous && !Object.keys(data).length) continue;
            if (!previous) originals.set(element, previous = new Map());
            for (const [key, value] of previous) {
                if (Object.hasOwn(data, key)) continue;
                if (value === null) element.removeAttribute?.(key);
                else element.setAttribute?.(key, value);
                previous.delete(key);
            }
            for (const key of Object.keys(data)) {
                // Ordinary attributes can be restored to their original presence/value.
                // Property and method operations require a separate reversal contract.
                if (!key.startsWith("$") && !previous.has(key) && element.getAttribute)
                    previous.set(key, await element.getAttributeAsync(key));
            }
            if (Object.keys(data).length) await apply({ elements: [element], data });
        }
    }
    async function write(updates, { title = root.title, replace = false } = {}) {
        const state = read(storage);
        const changed = new Set();
        for (const [key, data] of Object.entries(updates)) {
            if (!safe(key) || !data || typeof data !== "object" || Array.isArray(data)) continue;
            const { $unset, ...values } = data;
            state[key] = replace ? { ...values } : { ...state[key], ...values };
            for (const field of Array.isArray($unset) ? $unset : ids($unset))
                if (typeof field === "string" && safe(field)) delete state[key][field];
            changed.add(key);
        }
        if (!changed.size) return;
        storage.setItem("state", JSON.stringify(state));
        root.title = title;
        history.pushState(snapshot(), "", win.location.href);
        void sync().catch(console.error);
        await restore(readers(), changed);
    }
    async function activate(source) {
        const data = await collect({ elements: [source], prefix: "state", normalize: false });
        const navigation = [data.href, data.src].find(value => value === "$back" || value === "$forward");
        if (navigation === "$back" || navigation === "$forward") {
            history[navigation.slice(1)]();
            source.dispatchEvent(new win.CustomEvent("stateEnd"));
            return;
        }
        if (!Object.keys(data).length) return;
        const hasControls = source.hasAttribute("state-controls");
        const hasQuery = source.hasAttribute("state-query");
        const legacy = !hasControls && !hasQuery ? ids(await source.getAttributeAsync("state-to")) : [];
        const targets = hasControls
            ? ids(await source.getAttributeAsync("state-controls")).map(id => root.getElementById(id)).filter(Boolean)
            : hasQuery
                ? query({ element: source, prefix: "state-" })
                : legacy.length ? [] : [source];
        const updates = Object.create(null);
        for (const key of legacy) if (safe(key)) updates[key] = data;
        for (const target of targets)
            if (await eligible(target)) for (const key of await keys(target))
                if (safe(key)) updates[key] = data;
        // Targets without a stable identity can be updated but cannot be restored.
        if (Object.keys(updates).length)
            await write(updates, { title: await source.getAttributeAsync("state-title") || root.title, replace: true });
        for (const target of targets)
            if (await eligible(target) && !(await keys(target)).length) await apply({ elements: [target], data });
        source.dispatchEvent(new win.CustomEvent("stateEnd"));
    }
    async function pop(event) {
        if (typeof event.state?.sessionState !== "string") return;
        storage.setItem("state", event.state.sessionState);
        if (event.state.title !== undefined) root.title = event.state.title;
        void sync();
        await restore();
    }
    async function listen(source) {
        if (listeners.has(source) || source.closest?.("[template]")) return;
        listeners.add(source);
        for (const event of ids(await source.getAttributeAsync("state-on") || "click"))
            source.addEventListener(event, () => activate(source).catch(console.error), options);
    }
    function discover(source) {
        if (source.hasAttribute?.("state") || source.hasAttribute?.("state-key") ||
            Array.from(source.attributes || []).some(attribute => attribute.name.startsWith("state.")))
            return listen(source);
    }
    async function init() {
        if (initialized) return;
        initialized = true;
        if (!history.state?.sessionState) history.replaceState({ ...history.state, ...snapshot() }, "", win.location.href);
        win.addEventListener("popstate", event => pop(event).catch(console.error), options);
        const syncVisible = () => {
            if (root.visibilityState !== "hidden") void sync().catch(console.error);
        };
        win.addEventListener("pageshow", syncVisible, options);
        win.addEventListener("focus", syncVisible, options);
        root.addEventListener?.("visibilitychange", syncVisible, options);
        win.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => sync().catch(console.error), options);
        win.navigator.serviceWorker?.addEventListener("controllerchange", () => { void sync(); }, options);
        await Promise.all([...root.querySelectorAll("*")].map(discover));
        if (win.MutationObserver && root.documentElement) {
            observer = new win.MutationObserver(records => {
                const added = new Set();
                for (const record of records)
                    for (const node of record.addedNodes) {
                        if (node.nodeType !== 1 || !node.isConnected) continue;
                        added.add(node);
                        for (const child of node.querySelectorAll("*")) added.add(child);
                    }
                for (const element of added) void discover(element)?.catch(console.error);
                if (added.size) restore(added).catch(console.error);
            });
            observer.observe(root.documentElement, { childList: true, subtree: true });
        }
        await restore();
        syncVisible();
    }
    return { init, listen, activate, write, restore, sync, dispose: () => { observer?.disconnect(); controller.abort(); } };
}
