# CP04 Events validation

These scripts validate the isolated Events engine with the checked out Utils implementation and benchmark exact Elements/Utils pairs. They emit results to stdout and remove generated bundles when finished.

## Isolated Chromium suite

From the Elements checkout, with the corresponding Utils checkout adjacent at `../utils`:

```sh
node test/events-browser/run.mjs
```

The runner reports all 50 fixture cases and then runs Editor insertion, bundled client, shared-data and disposal integration checks. The bundled JSON declaration `click='{"title":"$this.id"}'` currently fails and remains an asserted regression; the runner exits nonzero when it is reproduced.

## Exact revision benchmarks

Create four detached checkouts, preserving the `elements` and `utils` sibling layout. For example, from the CoCreateJS workspace root:

```sh
git -C modules/elements worktree add --detach /tmp/cp04-baseline-elements 2ce9a89b1624a2bb004b6fbcfe1400372387ecfc
git -C modules/utils worktree add --detach /tmp/cp04-baseline-utils 2b1419cb0a147939fdea0dadba54ee5a69d4f10
git -C modules/elements worktree add --detach /tmp/cp04-current-elements 0879286e2b75229de240d1abc49fea7c276ac480
git -C modules/utils worktree add --detach /tmp/cp04-current-utils 19b96513c71f862bf83b3daa13a5f326321d3e1b
```

Run from the Elements checkout that has the shared `node_modules` dependencies:

```sh
node test/events-browser/benchmark.mjs \
  --baseline-elements /tmp/cp04-baseline-elements \
  --baseline-utils /tmp/cp04-baseline-utils \
  --current-elements /tmp/cp04-current-elements \
  --current-utils /tmp/cp04-current-utils
```

The script verifies each checkout's exact pinned SHA, bundles each Elements revision against its paired Utils revision, checks output equivalence, performs one warm-up and five measured runs by default at 100, 1,000 and 10,000 elements, and prints median/min/max and percentage differences. Override revisions only with matching `--*-sha` options. `--sizes`, `--runs` (minimum five), and `--warmups` can be used for a smaller diagnostic run.

## CPU profiling

Profile event execution or synchronous/asynchronous method calls at a chosen size and exact checkout pair. For example:

```sh
node test/events-browser/profile.mjs \
  --elements /tmp/cp04-current-elements \
  --utils /tmp/cp04-current-utils \
  --elements-sha 0879286e2b75229de240d1abc49fea7c276ac480 \
  --utils-sha 19b96513c71f862bf83b3daa13a5f326321d3e1b \
  --phase event-execution --size 10000
```

`--phase` accepts `event-execution`, `sync-method`, or `async-method`. Output includes the exact revisions, Chromium sampling profile nodes and source locations. Profiling output is printed only; redirect it outside the repository when retaining a report.
