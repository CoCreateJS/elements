# Experimental leaf Awareness contract

`src/awareness.js` is a standalone draft of the replacement Elements CRUD runtime. It self-initializes when imported. It is deliberately **not** imported by the existing Elements entry point; run it independently of the legacy CRUD initializer until the migration is ready.

## Resource ownership

- The deepest present resource attribute selects the CRUD target: object, array, database, storage (in that order). Index is no longer an Elements CRUD resource. A key is a field path, not a resource selector.
- A form declaring a resource owns that resource. For an existing UUID it reads once and applies the response to its inherited keyed descendants. It does not subscribe to Awareness itself.
- An element declaring its own resource and key owns its resource, even within a form; an independently bound object inside a form must declare its own array. Otherwise it inherits the form's resource. Upstream scope attributes may be inherited where missing.
- All initialized forms and keyed elements expose asynchronous `read()` and `save()` methods. A field method operates on that field alone; a form save aggregates only its inherited fields.
- Any HTML tag can be a keyed element; Element Prototype supplies its value API.
- `realtime="true"` attaches an input handler calling the element's own save method. Programmatic value updates use the existing skip marker.
- `crud="false"` disables initialization, and `save="false"` skips writing. Other legacy flags are not migrated yet.

Attribute extraction uses CoCreate Utils' existing `getAttributes(element)` and the shared Elements attribute registry in `src/attributes.js`. Only registered attributes actually present on a node are returned. Initialization resolves ownership, removes local flags and unrelated properties, and normalizes the targeted resource into an array in the initialized data object. Read and save execution reuse that data, adding the endpoint and, for writes, the dynamic field values. Observer refreshes that context when attributes change. No centralized element/form/key registry is introduced.

## DB contract

| Target | Initialized data example |
| --- | --- |
| Storage | `{ storage: [{ uuid: "storage-id" }] }` |
| Database | `{ storage: "production", database: [{ uuid: "database-id" }] }` |
| Array | `{ storage: "production", database: "app", array: [{ uuid: "array-id" }] }` |
| Object | `{ array: "contacts", object: [{ uuid: "object-id" }] }` |

The target's nonempty attribute value is its UUID, not a logical name selector; its upstream scope attributes remain logical names. Reads use `db.<type>.read`. Saves use `db.<type>.update` when the target has a UUID, otherwise `db.<type>.create` when its attribute is explicitly empty. An empty target does not auto-read or subscribe. A successful create adopts its returned UUID on the resource owner and reinitializes, so subsequent saves are updates. Concurrent initial creates of the same resource share the pending request; overlapping input values are not replayed yet.

Field writes use the key as an update path. Explicit broadcast options are forwarded as booleans. `upsert: true` is included only on an update with explicit `upsert="true"`; an empty identity still creates. Responses must have `success: true` and a record array under the targeted type.

The proposed exact event name is `awareness.<resource UUID>`. The event contains the successful DB response with the changed record. Each field on an existing resource resolves its own key from that record.

## Integration status

The four-resource payload shape is the proposed Elements contract, validated against dependency doubles, not against a live DB server. At the time of this change, DB dev's server entry point still requires string storage/database scope for most operations, and its browser client similarly validates those attributes as logical strings before resolving the target Seed. Storage and database metadata operations with the new array-valued target require DB contract alignment. The legacy runtime remains active.

## Deliberately deferred

- Activating the draft through the main Elements entry point and retiring legacy handlers.
- DB Awareness event emission, endpoint alignment and full browser integration testing.
- Delete semantics, list/branch Awareness, projection/filters, action registration and remaining legacy flags.
- Ordering/conflict handling for overlapping real-time writes, replay of input during pending creation, and reconciliation with unsaved local edits.

## Focused tests

Run `node --test test/awareness.test.mjs` on Node 24 or newer. These tests exercise the draft with DOM, Observer, Events and DB dependency doubles; they do not replace browser integration tests.
