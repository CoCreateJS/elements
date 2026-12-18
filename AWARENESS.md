# Elements Awareness and Filter contract

## Resource ownership

The deepest resource attribute selects object, array, database or storage. Independent resource elements expose read() and save() even before a filter is associated. Forms own inherited field reads and subscriptions; independent resources inside forms own their own lifecycle. An independent object inside a form declares its own array.

Resource identity is normalized to an array of records. Empty identities denote creation unless a filter selects a collection. Successful creation adopts the returned UUID. The db, read, update and save attributes control binding and execution independently.

## Filter and pagination

The integrated Filter observes declarative controls and associates them with targets using contextual queryElements. Without filter-query, the control targets itself. element.filter.get() composes contributions. Changes reset the cursor and request an ordinary read; Elements owns read scheduling.

Ordinary reads use DB-provided pagination metadata. Subsequent pages append and deduplicate UUID-bearing records. The accumulated response is available at element.awareness.response and, where available, element.data. Filtered collections without a UUID do not save.

## Awareness

Events use awareness.<resource UUID>. Individual bindings consume matching updates. Collection bindings subscribe to branch references returned by DB. Removal and rebinding release listeners.

For collection create/update notifications, Elements requests metadata-only filter.position resolution against the loaded window. The request and response use the same UUID-keyed object; values resolve to absolute zero-based positions or null. The window is [index, index + limit). Empty loaded windows skip position queries because limit: 0 means unrestricted.

Matching new records are retrieved separately. Existing records consume notification data where applicable. Deletions remove records directly. Reactive arrays are mutated without a full-window refresh. Insertions retain existing records and the cursor changes by the net change in loaded length. Count remains DB-provided. Ordinary reads retrieve records outside the loaded window.

## Validation status

The position contract is documented in CoCreateJS/.github TODO.md and awaits DB implementation. Elements tests simulate DB responses and Awareness events; actual DB and Socket producer integration is deferred. Run yarn test, yarn test:browser and yarn build with compatible dependency revisions. Full regression and lifecycle validation remains pending.
