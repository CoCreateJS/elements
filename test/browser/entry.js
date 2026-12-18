import "@cocreate/render/client";
import Elements from "../../src/index.js";
import { getFilters, initialize as initializeFilter } from "../../src/filter.js";
import ClientDB from "@cocreate/db/client";
import { emit } from "@cocreate/utils";

const records = new Map();
const requests = [];
let nextUuid = 1;

function recordsFor(array) {
    if (!records.has(array)) records.set(array, new Map());
    return records.get(array);
}

const transport = {
    clientId: "browser-regression-client",
    frameId: "browser-regression-frame",
    organizationId: async () => "browser-regression-org",
    userId: "browser-regression-user",
    storage: "test",
    database: "elements",
    async send(request) {
        request.uuid ||= `socket-${nextUuid++}`;
        request.request = true;
        requests.push(structuredClone(request));
        const response = {
            ...request,
            uuid: request.uuid,
            success: true,
            awareness: [],
            response: true
        };
        delete response.request;
        const array = request.array;
        const collection = recordsFor(array);
        const values = Array.isArray(request.object) ? request.object : [];
        const ids = [];

        if (request.execute === "db.object.create") {
            response.object = values.map(value => {
                const record = { ...value, uuid: value.uuid || `record-${nextUuid++}` };
                collection.set(record.uuid, record);
                ids.push(record.uuid);
                return structuredClone(record);
            });
        } else if (request.execute === "db.object.update") {
            response.object = values.map(value => {
                const previous = collection.get(value.uuid) || {};
                const record = { ...previous, ...value };
                collection.set(record.uuid, record);
                ids.push(record.uuid);
                return structuredClone(record);
            });
        } else if (request.execute === "db.object.delete") {
            for (const value of values) {
                collection.delete(value.uuid);
                ids.push(value.uuid);
            }
            response.object = values.map(value => ({ uuid: value.uuid }));
        } else if (request.execute === "db.object.read") {
            const filter = request.filter?.query || {};
            const requested = request.object?.[0]?.uuid;
            response.object = [...collection.values()].filter(record =>
                requested ? record.uuid === requested : Object.entries(filter).every(([key, value]) => record[key] === value)
            ).map(record => structuredClone(record));
        }

        response.awareness = [...new Set([...ids, `branch-${array}`])];
        if (request.filter) response.filter = {
            ...request.filter,
            startingIndex: request.filter.startingIndex ?? request.filter.index ?? 0,
            index: response.object.length,
            limit: request.filter.limit ?? 50,
            count: response.object.length
        };
        return response;
    }
};

window.CoCreate ||= {};
window.CoCreate.socket = transport;
window.CoCreate.elements = Elements;
window.__elementsHarness = {
    requests,
    records,
    events: Elements.events,
    emit,
    async notifyObject(uuid, object, execute = "db.object.update") {
        await emit(`awareness.${uuid}`, {
            execute, success: true, object: [structuredClone(object)], awareness: [uuid]
        });
    },
    async failNext(execute) {
        const original = transport.send;
        transport.send = async request => {
            if (request.execute !== execute) return original(request);
            transport.send = original;
            requests.push(structuredClone(request));
            return { ...request, success: false, error: ["simulated failure"] };
        };
    }
};

window.__elementsReady = ClientDB.init({
    namespace: "Elements.browser-regression",
    config: { organizationId: "browser-regression-org" }
});
window.__filterTest = { getFilters, initialize: initializeFilter };
