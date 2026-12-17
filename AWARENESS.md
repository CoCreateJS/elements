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

The target's nonempty attribute value is its UUID, not a logical name selector; its upstream scope attributes remain logical names. Reads use `db.<type>.read`. Saves use `db.<type>.update` when the target has a UUID, otherwise `db.<type>.create` when its attribute is explicitly empty. An empty target without an active filter does not auto-read or subscribe. A successful create adopts its returned UUID on the resource owner and reinitializes, so subsequent saves are updates. Concurrent initial creates of the same resource share the pending request; overlapping input values are not replayed yet.

Value resolution uses existing Utils path lookup and Evaluate for recognized expressions. Ordinary nested and bracket-indexed paths, `{}` (selected record), `$length` (loaded/selected records), `field.$length`, filtered `$sum.field`, `$<type>`/its paths (selected result records), and `$data`/its paths (received response envelope, accumulated for filtered reads) use the same read and branch-update path. An unresolved value is not forced to an empty string; it leaves operator instruction inputs and other unmatched values unchanged. Known response/aggregate expressions are excluded from saves. Other custom read expressions should use `save="false"` when not intended to be writes. The broader Evaluate/Element Prototype integration remains to be tested in a browser.

Field writes delegate value collection to Utils `getData({ elements, normalize: !uuid })`. The initialized resource identity and envelope remain separate: `data[type] = [{ ...values, ...data[type][0] }]`. Form-owned targets are explicitly selected, `save="false"` and Utils' `get-data="false"` exclude fields, and the binding is rechecked after asynchronous collection. Creates generate nested objects; updates preserve dotted keys and native operator keys. A whole-document `{}` control merges a single object into its fields; supplied UUIDs cannot override the initialized identity or assign a create identity. Bulk document arrays are not yet supported by this single-resource save path. Repeated plain `[]` fields become a DB `$each` update so individually collected values are appended, not stored as one nested array. Native operators are not executed by Elements and are collected on updates only. The UUID remains owned by the binding. Explicit broadcast options are forwarded as booleans. `upsert: true` is included only on an update with explicit `upsert="true"`; an empty identity still creates. Responses must have `success: true` and a record array under the targeted type.

The proposed exact event name is `awareness.<resource UUID>`. The event contains the successful DB response with the changed record. Each field on an existing resource resolves its own key from that record.

## Filter and collection bindings

Collection reads use the same initialized data payload. An element with an empty target and an active filter is initialized even without a key or Render. The existing Filter initializer is awaited, followed by `await element.getFilter()`. Its returned filter is attached to the data and the target becomes an empty array; `element.setFilter(filter)` replaces the query and invokes the existing read method. A filter with `isFilter: false` suppresses the read and releases collection listeners. Collection bindings without a UUID do not perform writes.

Elements observes resources and filter controls. After initializing an external `filter-query` control, it resolves its existing target query and initializes the target when the control has installed `getFilter`. This requires no local filter-limit attribute and no new Filter runtime changes.

The target owns its initialized request at `element.awareness.data` and accumulated successful read response at `element.awareness.response`. The response is also exposed as `element.data` when that property is available, without overwriting existing or native DOM properties. Both references are cleared on removal/rebinding; filter deactivation clears the response but retains the binding. No new global registry is introduced.

A successful response invokes `renderValue(response)` only when present. Otherwise a keyed filtered target applies the corresponding field values (or the existing `$length` count); a keyless non-rendering target returns the response and emits the existing `fetchedData` event without changing its DOM value. The existing Filter cursor cache is synchronized as a temporary compatibility bridge; Elements owns the authoritative response and does not use that cache to compute its next page.

Load-more requests use the accumulated response's exclusive `filter.index` cursor, regardless of a stale index passed by Filter. Pages append in DB order and deduplicate UUID-bearing records. The aggregated response retains the initial `startingIndex`, latest cursor and total count; its `limit` describes the loaded window rather than the configured page size (which remains on the initialized request). A new filter replaces the window. The window capacity is retained after a short or empty refresh, avoiding gradual shrinkage and accidental unlimited queries (`limit: 0` is explicitly unlimited in DB). The public read method returns the DB response for that request; `element.data` and `fetchedData` expose the accumulated response.

On a branch notification, the draft re-queries the complete loaded window from its original starting position with `localOnly: true`, rather than reusing the latest page or manually inserting records. A notification waits for an in-flight pagination read before refreshing; a failed read leaves the last successful window intact. DB resolves membership and order; Render, if present, reconciles the full returned collection by UUID.

For the provisional collection Awareness contract, non-leaf UUIDs in the read response's existing awareness array are subscribed to using the same event API. Returned record UUIDs are excluded; if a projection hides record UUIDs, no new branch references are inferred. A branch create/update/delete event refreshes the filter against the local DB replica, assuming the change was ingested before dispatch and the replica contains enough matching records for the entire window. A missing branch reference in an empty response does not manufacture a subscription. A previously resolved reference is retained when a refresh omits it. Listener cleanup occurs on removal, rebinding or deactivation of the filter.

## Integration status

The four-resource payload shape is the proposed Elements contract, validated against dependency doubles, not against a live DB server. At the time of this change, DB dev's server entry point still requires string storage/database scope for most operations, and its browser client similarly validates those attributes as logical strings before resolving the target Seed. Storage and database metadata operations with the new array-valued target require DB contract alignment. The legacy runtime remains active. Collection event dispatch and empty-result branch Awareness still require DB/Socket alignment. Filter and Render have not been modified; all tests use dependency doubles. Filter's global maps remain in its legacy runtime pending a separate redesign.

## Deliberately deferred

- Activating the draft through the main Elements entry point and retiring legacy handlers.
- DB Awareness event emission, endpoint alignment and full browser integration testing.
- Delete actions, live DB completeness and pagination integration, projection, bulk whole-document writes, advanced expression and browser integration validation, changing/removing an external filter target selector after initialization, action registration and remaining legacy flags. Live native operator and array-update integration testing remains deferred.
- Ordering/conflict handling for overlapping real-time writes, replay of input during pending creation, and reconciliation with unsaved local edits.

## Focused tests

Run `node --test test/awareness.test.mjs` on Node 24 or newer with the matching CoCreate Utils dev dependency installed. To test a sibling Utils checkout, set `COCREATE_GET_DATA_URL=file:///absolute/path/to/utils/src/modules/dom/getData.js`. These tests exercise the real shared getData implementation alongside DOM, Observer, Events, Evaluate and DB dependency doubles; they do not replace browser integration tests.
