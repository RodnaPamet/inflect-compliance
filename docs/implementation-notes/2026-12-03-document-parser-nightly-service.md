# 2026-12-03 — The document parser as a nightly service (ragflow.md 1.3, 1.5, 1.6)

## Design

docling-serve (D-L4-4, kept by D-L4-12) joins the production Compose file as
`docling`, and exists only inside its window:

```
00:15 UTC  inflect-parser-start.timer → window.sh start
             refuses outside 00:15-01:45 · checks the live file defines docling
             under the `parser` profile and not outside it · up -d --no-deps
             docling · waits for health (removes it if it never comes up)
01:45 UTC  inflect-parser-stop.timer  → window.sh stop
             rm --stop --force docling (container and tmpfs gone)
02:45-23:45 hourly, the same stop: the backstop
```

- **Profile**, so `apply.sh`'s plain `up -d` never starts it.
- **Network** `parser`, `internal: true`, shared with the worker alone. The
  worker gains `networks: [default, parser]`; `app` does not join.
- **Holds nothing**: read-only root, `/scratch` (docling-serve's scratch path)
  and `/tmp` on tmpfs, no volume, single-use results dropped 10 s after the
  fetch, container removed nightly.
- **Limits** 3,072 MiB, 1.0 CPU, `cpu_shares` 512, as the capacity budget's
  Parsing line planned.
- The timers are a third owner in `apply.sh`'s host config set
  (`parser-window`): validated with `bash -n` and `systemd-analyze verify`;
  activated by checking the live compose file for the profiled service,
  pulling the image, enabling both timers and, outside the window, one stop.
- `VM check` gains `parser-window`, which fails when a `docling` container
  exists outside the window.
- 1.6 runs in the Parse fidelity workflow against a container built from the
  Compose definition itself, plus a no-network boot and parse.

## Files

| File | Role |
| --- | --- |
| `deploy/docker-compose.prod.yml` | the `docling` service, the `parser` network, the worker on it |
| `deploy/parser/*` | the window script and the two service/timer pairs |
| `deploy/apply.sh`, `deploy/check-drift.sh` | the host config entries, the `parser-window` owner, its preflight and activation; drift watches the five files |
| `deploy/vm-check/*`, `.github/workflows/vm-check.yml` | the `parser-window` check |
| `deploy/.env.prod.example` | `DOC_PARSER_BASE_URL=` (empty) and the commented key |
| `scripts/parse-fidelity/service.ts` | starts the container from the Compose definition |
| `scripts/parse-fidelity/holds-nothing.ts`, `offline-parse.py` | 1.6 and the no-network parse |
| `.github/workflows/parse-fidelity.yml` | runs the measurement, 1.6 and the no-network check on production's definition |
| `tests/guards/parser-window.test.ts` | the script run against a fake docker and a pinned clock; the units; the window against `schedules.ts` |
| `tests/guards/deploy-compose-canonical.test.ts` | the service's properties; the window rule in the budget guard |
| `docs/sub-processors.md` | the register row (1.5) |

## Decisions

- **The stop removes, never only stops.** A stopped container keeps its
  writable layer and would be restarted by Docker; `rm --stop` leaves nothing
  for "holds nothing" to worry about between windows.
- **An hourly backstop rather than a watchdog.** The same idempotent stop
  fires at :45 every hour outside the window, so a failed 01:45 stop costs at
  most an hour of 3 GiB. `Persistent=true` on the stop catches a 01:45 missed
  while the VM was down; `Persistent=false` on the start, and the script's own
  clock check, mean a missed start never runs late.
- **`restart: on-failure:3`, not `unless-stopped`.** An OOM kill inside the
  window is retried; a daemon restart does not bring a parser back outside it.
- **The budget guard learned the window rule, made stricter.** A windowed
  service must carry its profile to leave the standing sum, and inside its
  window the standing LIMITS plus its own must fit the line. The rule itself
  uses measured window peaks; the guard uses limits, which only overstate. Today
  that is 11,776 + 3,072 = 14,848 MiB, exactly the line. The next standing
  addition makes it fail, and that pull request replaces the sum with the
  measured window peaks (3,881 MiB in C1b) rather than shrinking a limit.
- **1.6 is a workflow step, not an integration test.** The integration shards
  cannot carry a 2 GiB model image and its boot. The step runs against the
  definition production runs, read from the Compose file, so it cannot drift
  from it. Its residual is that it runs when dispatched.
- **The workflow now measures at one core.** Starting from the Compose
  definition applies its `--cpus 1.0` and `--memory 3072m`, so later records
  are the VM's shape rather than a 4-core runner's. Run 47104082950: fidelity
  identical to the 4-core record (97.7 / 91.3 / 61.5%), idle 780 MiB, peak
  2,188 MiB, healthy in 21.9 s. The two-page SoA took 102 s, against the
  client's 120 s deadline: a longer document at one core will time out and
  read as an outage. Sizing that is Phase 2's (the indexing job's deadline,
  or splitting long documents), not 1.3's.
- **The key reaches docling-serve through its command, never as an empty
  variable.** docling-serve sets `env_parse_none_str=""`, so an empty
  `DOCLING_SERVE_API_KEY` reads as None and its settings fail at import. The
  first branch run of the Parse fidelity workflow (47098594687) found it: the
  container exited before serving. The service now receives
  `DOC_PARSER_API_KEY` and its command exports the docling name only when set,
  then `exec`s the image's own `docling-serve run`.
- **"Not the window" versus outage stays with Phase 2.** The indexing job is
  what must tell them apart; nothing calls `parse()` yet, so there is nothing
  to wire in 1.3.
