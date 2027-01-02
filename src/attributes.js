import config from "@cocreate/config";

export const attributes = {
    host: "host",
    organizationid: "organizationId",
    apikey: "apiKey",
    storage: "storage",
    database: "database",
    array: "array",
    object: "object",
    key: "key",
    db: "isDb",
    collaborative: "isCollaborative",
    realtime: "isRealtime",
    save: "isSave",
    update: "isUpdate",
    upsert: "isUpsert",
    read: "isRead",
    broadcast: "broadcast",
    "broadcast-sender": "broadcastSender",
    "broadcast-client": "broadcastClient",
    namespace: "namespace",
    room: "room"
};

function resolveAttributeNames(configured = {}) {
    const namesByValue = {};
    for (const name of Object.keys(configured)) namesByValue[configured[name]] = name;
    for (const [name, value] of Object.entries(attributes))
        if (!namesByValue[value]) namesByValue[value] = name;

    const names = {};
    for (const value of Object.keys(namesByValue)) names[namesByValue[value]] = value;

    // HTML attribute names are lowercase, including when another module
    // initialized the registry using the former camel-case spelling.
    if (names.organizationId === "organizationId" && !names.organizationid)
        names.organizationid = "organizationId";

    // Indexing is internal to DB; remove stale Elements registrations.
    if (names.index === "index") delete names.index;

    // Field renames use the native $rename update operator.
    for (const name of ["updateName", "updatename"])
        if (names[name] === "updateName") delete names[name];

    return names;
}

// Config initialization must finish before Elements is imported so configured
// attribute overrides are available alongside these module-owned defaults.
const attributeNames = resolveAttributeNames(config.get("attributes") || {});

export function getElementAttributes(element) {
    const values = {};
    for (const attribute of element.attributes || []) {
        const name = attributeNames[attribute.name];
        if (name) values[name] = element.getAttribute(attribute.name);
    }
    return values;
}
