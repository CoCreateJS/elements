# Experimental leaf Awareness contract

`src/awareness.js` is a standalone draft of the replacement Elements CRUD runtime. It self-initializes when imported. It is deliberately **not** imported by the existing Elements entry point; run it independently of the legacy CRUD initializer until the migration is ready.

## Resource ownership

- A `form[array][object]` owns one resource. It reads once and applies the response to its keyed descendants that inherit that resource. It does not subscribe to Awareness itself.
- An element with its own `array`, `object` and `key` owns its resource, even within a form. It automatically reads and subscribes to that leaf.
- A keyed descendant without its own complete resource inherits both array and object from its nearest form. It subscribes to the leaf, but initial data comes from the form's read rather than its own request.
- All initialized forms and keyed elements expose asynchronous `read()` and `save()` methods, including inherited fields. Explicit field methods operate on that field alone. A form save aggregates only its inherited fields.
- Storage, database and organization context come from the resource owner; a standalone child may inherit missing scope attributes from a containing form.
- Any HTML tag can be a keyed element; Element Prototype supplies its value API.
- `realtime="true"` simply attaches an input handler calling the element's own save method. Programmatic value updates use the existing skip marker. It is not required for either method or for Awareness.
- `crud="false"` disables initialization, and `save="false"` skips writing. Other legacy flags are not migrated yet.

Attribute extraction uses CoCreate Utils' existing `getAttributes(element)` and the shared Elements attribute registry in `src/attributes.js`. Only registered attributes actually present on a node are returned; absent attributes are not supplied as defaults. Initialization resolves resource ownership and caches the selected scope, key and transport options in the element's own binding. Reads, saves and Awareness callbacks reuse that binding without extracting attributes again. Observer is responsible for refreshing that context when attributes change.

Observer handles existing elements, added/removed nodes, attribute changes (including removals), and form scope rebinding. Each binding owns its listener and methods; no centralized element/form/key registry is introduced. Initial form reads are coalesced within an Observer batch.

## DB contract

Reads and updates use `window.CoCreate.db.execute` with `execute: "db.object.read"` or `"db.object.update"`, the resource scope and an array of objects with `uuid`. Field writes use the key as an update path. Explicit broadcast options are normalized to booleans and forwarded only when present; `upsert: true` is included only on an update with explicit `upsert="true"`. Local behavior flags and unrelated registry attributes are not forwarded. Responses must have `success: true` and an `object` array containing the matching UUID.

The proposed exact event name is `awareness.<object UUID>`. The event payload is the successful DB response containing the changed record. The future DB event emitter must provide this contract; the draft does not add a Socket relay or its own dispatch registry. Forms perform a single direct read; individual leaf listeners resolve their own keys from received records.

## Deliberately deferred

- Activating the draft through the main Elements entry point and retiring legacy handlers.
- DB Awareness event emission and full browser integration testing.
- Empty object creation, pending/new forms, delete semantics, list/branch Awareness, filters, action registration and legacy CRUD flags.
- Ordering/conflict handling for overlapping real-time writes, and reconciliation with unsaved local edits.

## Focused tests

Run `node --test test/awareness.test.mjs` on Node 24 or newer. These tests exercise the draft with DOM, Observer, Events and DB dependency doubles; they do not replace browser integration tests.
