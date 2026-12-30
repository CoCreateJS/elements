# Events browser validation

These scripts run the isolated Events engine in Chromium with the checked out Elements and Utils implementations. Generated bundles and reports are temporary.

## Isolated Chromium suite

Run from the Elements checkout with its linked dependencies:

```sh
node test/events-browser/run.mjs
```

The runner reports 61 isolated fixture cases, then checks Editor insertion, bundled client, shared-data, and disposal integration. Existing bundled JSON and shared-data failures are reported by the integration checks.

## EV01 and EV01.1 benchmark

Use detached Elements checkouts at EV01 and EV01.1 with the same Utils checkout:

```sh
node test/events-browser/benchmark.mjs \
  --baseline-elements /path/to/ev01-elements \
  --baseline-elements-sha 5b6e34d13800d4295fa719a4640ea4cff6b144a3 \
  --baseline-utils /path/to/utils \
  --baseline-utils-sha 3a6d3f004ba3de627fb6091e035d8f6cc85070fb \
  --current-elements /path/to/ev011-elements \
  --current-elements-sha <ev011-commit> \
  --current-utils /path/to/utils \
  --current-utils-sha 3a6d3f004ba3de627fb6091e035d8f6cc85070fb
```

The benchmark alternates candidate order on each trial. Default workloads cover literal, expression, mixed, multi-element, and repeated events at 100, 1,000, and 10,000 assignments. It runs one warm-up and five measured trials and reports minimum, median, maximum, completed-assignment throughput, and relative difference. `--phases`, `--sizes`, `--runs` (minimum five), and `--warmups` select a smaller matrix.

## CPU profiling

Profile an Elements/Utils checkout pair with `test/events-browser/profile.mjs`. The script prints exact revisions and source-mapped Chromium sampling nodes; redirect output outside the repository if retaining a report.
