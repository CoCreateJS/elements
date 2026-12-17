import { setAttributeNames } from "@cocreate/utils";

export const attributes = {
    host: "host",
    organizationid: "organizationId",
    apikey: "apiKey",
    storage: "storage",
    database: "database",
    array: "array",
    object: "object",
    key: "key",
    updateName: "updateName",
    index: "index",
    crud: "isCrud",
    crdt: "isCrdt",
    realtime: "isRealtime",
    save: "isSave",
    update: "isUpdate",
    delete: "isDelete",
    upsert: "isUpsert",
    read: "isRead",
    listen: "isListen",
    broadcast: "broadcast",
    "broadcast-sender": "broadcastSender",
    "broadcast-client": "broadcastClient",
    namespace: "namespace",
    room: "room"
};

window.CoCreateConfig ||= {};
if (!window.CoCreateConfig.attributes) window.CoCreateConfig.attributes = attributes;
else setAttributeNames(attributes, false);

// HTML attribute names are lowercase, including when another module
// initialized the registry using the former camel-case spelling.
if (window.CoCreateConfig.attributes.organizationId === "organizationId" &&
    !window.CoCreateConfig.attributes.organizationid)
    window.CoCreateConfig.attributes.organizationid = "organizationId";
