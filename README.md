# @cocreate/elements

Declarative HTML data binding, independent data collection, form handling, iframe event relay and navigation for CoCreateJS.

## Installation

```bash
yarn add @cocreate/elements
```

```js
import elements from "@cocreate/elements";
```

Importing the module initializes its features and registers Observer and Actions integrations. Database bindings require an initialized CoCreate DB client at `window.CoCreate.db`. The integrated Elements Prototype API supplies value methods.

## Database bindings

```html
<form storage="dev" database="app" array="contacts" object="contact-uuid">
    <input key="name">
    <input key="email" realtime="true">
    <button type="button" actions="save">Save</button>
</form>
```

The deepest declared resource determines the operation type: object, array, database or storage. An object binding requires an array. Form fields inherit the form resource unless they declare an independent resource (an independent object requires its own array). Resource identifiers are strings; an explicitly empty identifier denotes creation, while `pending` is not a valid binding.

Forms own the read and awareness subscription for their inherited fields. An explicit inherited-field read delegates to its form and delivers the response to that field; newly inserted fields do not reset their siblings. Standalone resources and independently bound resources inside forms own their own reads and subscriptions. Filtered collections execute their own queries. Elements does not consolidate unrelated reads or maintain a shared resource cache. CoCreateDB owns local and remote retrieval, storage and synchronization.

| Attribute | Purpose |
| --- | --- |
| storage, database, array, object | Resource hierarchy |
| key | Field path or expression |
| host, organizationid, apikey | Request scope |
| broadcast, broadcast-sender, broadcast-client | Broadcast options |
| namespace, room | Request routing options |
| db="false" | Disable database binding |
| read="false" | Skip reads |
| update="false" | Skip incoming awareness updates |
| save="false" | Disable writes |
| realtime="true" | Save on input |
| collaborative="true" | Leave existing object input writes to collaborative handling |
| upsert="true" | Enable upsert on update |

Programmatic value assignment uses the skip flag to avoid feedback writes.

### Create and update

```html
<form array="contacts" object="">
    <input key="name">
    <button type="button" actions="save">Create</button>
</form>
```

Successful creation adopts the returned UUID on the resource owner. Subsequent saves update that resource. Saving a form collects its owned fields; saving an individual field can update that field independently. Database resource payloads use arrays of records, including single-record requests.

### Keys and delivery

| Key | Meaning |
| --- | --- |
| name | Field |
| profile.city | Nested field |
| tags[0] | Array member |
| {} | Whole record |
| $data | Complete response |
| $data.filter.count | Response metadata |
| $object | Object result collection |
| $object[0].name | Result field |

Other expressions beginning with `$` are delegated to Evaluate with record, records and response in scope. Unresolved expressions do not overwrite existing values. Native DB update instructions are processed by DB, not by an independent Elements update engine.

Delivery uses the first applicable method: `renderData(response)`, `setData(response)`, or `setValue(value)` for a resolved field. Render and component implementations own their respective rendering and value behavior.

### Filtering and awareness

```html
<div array="contacts" object="" filter.limit="20" render-query="[template]">
    <div template>
        <span key="name"></span>
    </div>
</div>
```

Filter uses the same JSON, dotted attribute and explicit-key declaration formats as Utils. For example, `filter.query.active="true"`, `filter.limit="20"`, or `filter-key="query.name"` on an input. Use `filter-query` to associate a control with a target. JSON preserves typed values; dotted values are strings, with numeric limit conversion by Filter. Sort, search and group arrays accumulate across controls.

An explicit `filter-key` reads the control value. Set `filter-value` to provide a declared value instead; it takes precedence over the control value.

The integrated Filter composes declarative contributions through `element.filter.get()` and maintains the pagination cursor. Filter changes reset the cursor and call the target’s `read()` method. Ordinary reads append subsequent pages; Elements owns the accumulated response. Render owns template rendering and is loaded separately.

DB responses supply Awareness references. Elements subscribes through shared Events and reconciles affected records using metadata-only position queries and reactive array mutations. The position contract is pending DB implementation; validation uses simulated responses. Removing or rebinding elements releases obsolete listeners.

## Independent data-prefix containers

Data collection does not require a database resource.

```html
<form data-prefix='["stripe","ai"]'>
    <input stripe-key="$data.execute" value="stripe.charge">
    <input stripe-key="amount" value="42">
    <input ai-key="prompt" value="hello">
    <button type="button" actions="send(stripe)" send-query="#result">Send</button>
</form>
<div id="result" data-prefix="stripe">
    <input stripe-key="amount">
</div>
```

An empty `data-prefix` uses ordinary `key` attributes. A named namespace uses `name-key`; a JSON array selects multiple namespaces. Named values are nested under their namespace, except `$data.` paths which address the outer payload. Nested containers own their fields, and template fields are excluded. Global and namespace-specific get-data/set-data="false" flags control direction.

```js
const form = document.querySelector("[data-prefix]");
const data = await form.getData("stripe");
await form.setData({ stripe: { amount: 99 } }, "stripe");
```

A namespace also supports complete JSON and dotted attribute declarations, for example:

```html
<div data-prefix="state">
    <div state='{"enabled":true}' state.user.role="admin"></div>
    <input state-key="user.name" value="Frankie">
</div>
```

Collection precedence is JSON, dotted attributes, then explicit keys. JSON preserves types; dotted attributes are strings. Writing remains explicit-key based.

Whole-object assignment uses `{}`. Conflicting collected paths are rejected, and unsafe prototype paths are excluded.

### Send and emit

Both actions collect the nearest data-prefix container, require an execute string, generate a correlation UUID when absent, await a response with the matching UUID, and apply successful responses to the source and selected destinations before continuing the action chain.

- `send(stripe)` uses Socket.
- `emit(stripe)` uses shared Events with await enabled.
- `send-query` and `emit-query` select additional response destinations.

## Forms and actions

| Action | Behavior |
| --- | --- |
| save | Save the form or targets selected by save-query |
| delete | Explicit object deletion using delete-query or the action element itself |
| reset | Clear form fields without changing resource identity |
| send, emit | Dispatch independent data-prefix payloads |
| disableHref, enableHref | Control navigation in selected documents |

Delete targets must explicitly declare an array and a nonempty existing object UUID. All targets are validated before dispatch. Compatible request scopes are grouped and duplicate UUIDs removed.

```html
<button array="contacts" object="contact-uuid" actions="delete">Delete</button>

<input type="checkbox" data-delete array="contacts" object="uuid-1">
<input type="checkbox" data-delete array="contacts" object="uuid-2">
<button actions="delete" delete-query="$document [data-delete]:checked[]">Delete selected</button>
```

Save and delete actions abort on unsuccessful or missing database responses or thrown exceptions. Subsequent actions do not execute on failure. Multiple requests are not transactional: previously successful operations are not rolled back.

Reset clears form controls and keyed descendants through setValue(""), excluding buttons, fieldsets and reset="false" fields. It does not clear the object attribute.

```html
<form submit-query="#save">
    <input key="name">
    <button id="save" type="button" actions="save">Save</button>
</form>
```

Enter in eligible single-line inputs clicks the single visible, enabled action target in the same form. The nearest submit-query wins. Invalid targets do not fall through to submission. Modified keystrokes, composition, widgets and multiline controls retain normal behavior. Forms without an action attribute suppress native submission.

## Iframes and navigation

Same-origin iframe events relay upward across adjacent document boundaries, preserving the original target, document and event in event.detail. Documents and frames track clickedElement and hoveredElement. Frame load initializes the replacement document and clears frame interaction state. Cross-origin documents are not accessible.

Navigation is delegated for dynamically inserted href elements. Actions can defer navigation until their chain completes. Download links retain native handling. enableHref and disableHref accept link-query to select documents or frames; disabled navigation prevents default document clicks.

## JavaScript API

```js
import { awareness, getData, formHandler, iframeHandler, hrefHandler, reset } from "@cocreate/elements";

await document.querySelector("[object]").read();
await document.querySelector("[object]").save();
await reset({ form: document.querySelector("form") });
```

Methods are installed according to binding: read/save for DB bindings, getData/setData for data-prefix containers, and an `element.filter` controller for filter controls and targets. Value methods come from the integrated Elements Prototype API. The module exports feature namespaces rather than a centralized CRUD registry.

## Development and validation

```bash
yarn install
yarn playwright install chromium
yarn test
yarn test:browser
yarn test:all
yarn build
```

Use a recent Node version supporting registerHooks and VM modules. The Node suite exercises isolated feature contracts using simulated DB responses and awareness events; the browser suite builds its fixture and exercises actual client modules with a simulated DB transport. Database storage, synchronization and networking internals are outside this validation scope. Validate against compatible sibling module revisions and separately verify published dependency compatibility before package release.

## Announcements

All updates to this library are documented in our [CHANGELOG](https://github.com/CoCreateJS/elements/blob/master/CHANGELOG.md) and [releases](https://github.com/CoCreateJS/elements/releases). You may also subscribe to email for releases and breaking changes.

---

## Roadmap

Upcoming enhancements include:

* Expanded array mutation operators
* Optimistic write rollback on failure
* Schema-aware value coercion
* Development mode diagnostics for unbound and misconfigured scopes
* Devtools inspection of an element's scope and awareness references

If you are interested in the future direction of this project, please take a look at our open [issues](https://github.com/CoCreateJS/elements/issues) and [pull requests](https://github.com/CoCreateJS/elements/pulls). We would love to hear your feedback.

---

## How to Contribute

We encourage contribution to our libraries (you might even score some nifty swag), please see our [CONTRIBUTING](https://github.com/CoCreateJS/elements/blob/master/CONTRIBUTING.md) guide for details.

We want this library to be community-driven, and CoCreate led. We need your help to realize this goal. To help make sure we are building the right things in the right order, we ask that you create [issues](https://github.com/CoCreateJS/elements/issues) and [pull requests](https://github.com/CoCreateJS/elements/pulls) or merely upvote or comment on existing issues or pull requests.

We appreciate your continued support, thank you!

---

## About

CoCreate-elements is guided and supported by the CoCreate Developer Experience Team.

Please Email the Developer Experience Team [here](mailto:develop@CoCreateJS.com) in case of any queries.

CoCreate-elements is maintained and funded by CoCreate. The names and logos for CoCreate are trademarks of CoCreate, LLC.

---

## License

This software is dual-licensed under the GNU Affero General Public License version 3 (AGPLv3) and a commercial license.

* **Open Source Use**: For open-source projects and non-commercial use, this software is available under the AGPLv3. The AGPLv3 allows you to freely use, modify, and distribute this software, provided that all modifications and derivative works are also licensed under the AGPLv3. For the full license text, see the [LICENSE file](https://github.com/CoCreateJS/elements/blob/master/LICENSE).

* **Commercial Use**: For-profit companies and individuals intending to use this software for commercial purposes must obtain a commercial license. The commercial license is available when you sign up for an API key on our [website](https://CoCreateJS.com). This license permits proprietary use and modification of the software without the copyleft requirements of the AGPLv3. It is ideal for integrating this software into proprietary commercial products and applications.

If you have not purchased a commercial license and intend to use this software for commercial purposes, you are required to sign up for an API key on our website.

## Declarative event controls

Event namespaces accept JSON objects, dotted operation attributes and explicit key declarations through Utils `getData()`. The collection precedence is JSON, dotted attributes, then explicit keys.

```html
<button click-controls="panel status" click.class="active,inactive">Toggle</button>
<div id="panel"></div>
<div id="status"></div>
```

The controls option accepts whitespace-separated document IDs without a hash prefix. Empty, duplicate and missing IDs are ignored. Controls take precedence over query destinations. Without either option, the source element is the default destination.

Events evaluates operations sequentially and delegates ordinary assignment to Utils `setData()` with cycling enabled. Ordinary keys address attributes; dollar-prefixed keys address properties or methods. Editor-aware insertion and event lifecycle remain in Elements. Destination CRUD keys do not intercept direct event operations.

Run the Node, bundled browser and Events browser regression suites after synchronizing the local Utils dependency with its dev branch.


## Native video events

Elements registers the `video` event prefix for native HTML video elements. Playback, seeking, decoding and media loading remain browser responsibilities. Declare native events with comma-separated `video-on` or `video-once` values. The additional `frame` event uses native `requestVideoFrameCallback()` when supported and is opt-in.

```html
<video id="movie" src="/video.mp4" muted playsinline controls
    video-controls="preview"
    video-on="loadstart,loadeddata,frame,seeked"
    video.$redraw="$undefined"></video>

<button click-controls="movie" click.$play="$undefined">Play</button>
<button click-controls="movie" click.$pause="$undefined">Pause</button>
```

The preview target must supply its own redraw method, for example through CoCreate Canvas. Elements does not import Canvas or manage graphical objects. Native loadeddata and seeked events allow initial and paused-frame redraws; frame observation runs during playback and stops while paused, seeking, ended or disconnected. A frame declaration exposes `video.frame` as the native video element itself, not a copied bitmap. The shared frame event carries video, frame, now and native metadata. Frame callbacks are not a guaranteed editing clock. Use `video-once="frame"` for a one-time frame subscription.

### Independent timeline controls

Separate event prefixes allow the same video to update different destinations independently. For example, add the following attributes to the video above:

```html
event="timeline"
timeline-controls="position"
timeline-on="loadedmetadata,loadeddata,timeupdate,seeked"
timeline.$value="$this.currentTime"
timeline.max="$this.duration"
```

Use a range input and register a custom scrub prefix through the existing Events API:

```html
<input id="position" type="range" min="0" max="0" step="0.01"
    scrub-controls="movie" scrub-on="input"
    scrub.$currentTime="$this.value">
<script>
CoCreate.elements.events.initPrefix(
    "scrub",
    ["input"],
    event => event?.detail?.skip !== true
);
</script>
```

Register the prefix after Elements loads. The predicate ignores synthetic input events marked by CoCreate setValue(), preventing playback-driven range updates from triggering seeks. Ordinary value attributes are not equivalent to setting a range input's live value. Keep timeline operations separate from graphical redraw operations.

Multiple targets can be controlled with whitespace-separated IDs, for example `click-controls="movie-a movie-b"`. Coordinated native play, pause and seek operations do not guarantee frame-accurate synchronization. See the [Canvas documentation](https://github.com/CoCreateJS/canvas) for graphical composition and static image exports.

### Experimental State candidate

`src/state.js` exports `createState()` for isolated validation. It is not imported by the Elements entry point and does not replace the existing State module.

```html
<button state-controls="panel" state.hidden="true">Hide</button>
<div id="panel"></div>
<button state.href="$back">Back</button>
```

State collects flat operations using Utils `getData({ elements, prefix: "state", normalize: false })` and applies them using Utils `setData({ elements, data })`. Native click listeners are the default; `state-on` selects other native events. Controls take precedence over queries and legacy state-to. Stable destination IDs are required for persistence. Session storage retains the existing state envelope and Service Worker message protocol.

The candidate exposes explicit init and dispose lifecycle methods. Current limitations include anonymous query persistence, property/method reversal, local storage parity and legacy JSON envelope compatibility. The candidate must be validated before integration.
