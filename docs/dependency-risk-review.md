# Dependency risk review

> Part of the dependency-governance model — see
> `docs/dependency-governance.md` for the four-pillar overview and
> the contributor lifecycle. This document is the **runtime-risk**
> layer.

A periodic, package-by-package security + classification review of
dependencies with a history of CVE activity or a large blast radius.
This is a *posture document* — a reusable template for future audits,
not a one-off note. It complements `docs/dependency-policy.md` (which
covers install-time policy: strict peers, `npm ci`, overrides).

## Why these packages

Each entry below is reviewed because it (a) parses untrusted input,
(b) handles credentials / network egress, (c) has a documented
history of advisories in its ecosystem, or (d) carries a **licence
constraint that binds the version range** — added 2026-09-29 for
`tldraw`, whose terms change at a major boundary.

Ground (d) is a different kind of reason from the first three and the
difference shows up in the DIRECTION of the verdict. (a)–(c) produce a
*floor*: stay at or above the major we reviewed. (d) can produce a
*ceiling*: a bump is not a regression risk, it is a licence breach. The
`REVIEWED` map in `tests/guards/dependency-risk-review.test.ts` enforces
exact major equality, so it holds either direction — but a reader who
assumes "floor" because every other entry is one will misread the
tldraw entry. It says so at the entry itself.

The review answers four questions per package:

1. **Where is it used?** Every import site in shipping code.
2. **Is it classified correctly?** `dependencies` (ships in the
   production image) vs `devDependencies` (stripped by
   `npm prune --omit=dev` in the `Dockerfile`).
3. **Version + exposure risk.** Pinned vs latest, audit posture,
   maintenance health.
4. **Decision.** Upgrade (in-major only), reclassify (only with
   proof of zero runtime use), isolate, or document-and-justify.

## Reclassification safety rule

Moving a package `dependencies` → `devDependencies` is **dangerous**.
The production `Dockerfile` runs `npm prune --omit=dev`; a
runtime-needed package wrongly in `devDependencies` is stripped from
the image and the app crashes in production — and CI, which installs
*with* devDependencies, will not catch it.

A package may only move to `devDependencies` with an **exhaustive
grep** proving zero import anywhere that ships in the build — all of
`src/**`, `next.config.js`, `src/instrumentation.ts`, dynamic
`import()` and `require()` included. When in any doubt, leave the
classification and document the reasoning. **Never** remove a
package as part of a risk review.

---

## Review — 2026-05-22

Scope: `js-yaml`, `jszip`, `pdfkit`, `nodemailer`. All four are
declared in `dependencies`.

### js-yaml — `^5.0.0`

| | |
|---|---|
| **Direct?** | Yes (also transitive via `eslint`, `semantic-release`, `ts-jest`). |
| **Runtime use** | `src/app-layer/libraries/library-loader.ts` and `src/app-layer/services/mapping-set-importer.ts` — both `yaml.load()` the framework-library + mapping-set YAML files. This is `src/app-layer` code that ships in the production build. Also `prisma/catalog-loader.ts` (seed-time) and six `tests/guards/*` workflow-lint tests. |
| **Classification** | `dependencies` — **correct**. `src/app-layer` is shipped code; the library-import service path is reachable at runtime. |
| **Version** | `5.0.0`. **4→5 reviewed 2026-06-23** (dependabot). Every call site is a bare `yaml.load(content)` with NO options object, so the v5 option removals (`onWarning`, `legacy`, `listener`, `styles`, `replacer`, `noCompatMode`, …) don't touch us. v5 still ships a CommonJS `require` export, so `import * as yaml from 'js-yaml'` + `yaml.load` resolves unchanged under ts-jest. The two behavioural v5 changes that *could* bite — `load('')` now throws (we only load non-empty first-party fixture files) and the default schema moving YAML 1.1 → 1.2 `CORE_SCHEMA` (our YAML uses no 1.1-only constructs) — are both validated by the full test sweep: all library-loader / mapping-set-importer / workflow-lint suites pass against v5. |
| **Exposure** | Parses YAML. v4 dropped the unsafe `yaml.load` default that made v3 dangerous; v5 keeps that safe-by-default `load` (no arbitrary type construction). All call sites parse trusted first-party YAML (framework libraries, mapping sets, our own workflow/helm files in tests) — never request input. The transitive older `js-yaml` under `ts-jest` is dev-only and never touches request input. |
| **Maintenance** | Mature, stable, widely used. No open advisories against v5. |
| **Decision** | **Reviewed — 4→5 major bump accepted (load-only usage is API-compatible; behavioural changes verified safe by the test sweep).** |

### jszip — `^3.10.1`

| | |
|---|---|
| **Direct?** | Yes (sole copy in the tree — no transitive dupes). |
| **Runtime use** | Writes the workbooks and packs people export (`src/lib/xlsx/write-xlsx.ts`, `src/app-layer/usecases/audit-pack-sharepoint-export.ts`) and opens a policy document read from SharePoint (`src/app-layer/integrations/providers/sharepoint/docx.ts`). Uploaded ZIP archives do not reach it: `src/lib/archive/zip-reader.ts` reads those. |
| **Classification** | `dependencies` — **correct**. The exports run in the shipped app. |
| **Version** | `3.10.1` is `latest`. v3 is the current stable line (no v4). |
| **Exposure** | One untrusted input: a `.docx` from a connected SharePoint. `src/lib/archive/inflate-entry.ts` bounds what one entry may unpack to, whatever its header claims (`tests/unit/bounded-inflation.test.ts`). |
| **Maintenance** | Slower cadence (last publish 2025-03) but stable and not deprecated. |
| **Decision** | **Reviewed — correctly classified, at latest, no action.** The bound on what an entry unpacks to is the durable mitigation, and it is ours. |

### pdfkit — `^0.18.0`

| | |
|---|---|
| **Direct?** | Yes. |
| **Runtime use** | `src/lib/pdf/*` (`pdfKitFactory.ts`, `table.ts`, `sections.ts`, `layout.ts`) and the report generators under `src/app-layer/reports/pdf/*`, consumed by the PDF API routes (`src/app/api/t/[tenantSlug]/reports/pdf/generate/route.ts`, access-review export). |
| **Classification** | `dependencies` — **correct**. Listed in `next.config.js` `serverExternalPackages` because it uses `stream`/`zlib`/native deps that don't survive webpack bundling; the report route pins `export const runtime = 'nodejs'`. This is unambiguously shipped runtime code. |
| **Version** | `0.18.0` is `latest`. The `0.x` numbering is the package's long-standing convention — it is a mature project, not pre-release; `^0.18.0` correctly locks to the `0.18` minor. |
| **Exposure** | Generates PDFs from server-side data; does not parse untrusted input. Low input-driven risk. |
| **Maintenance** | Active (last publish 2026-03), not deprecated. |
| **Decision** | **Reviewed — correctly classified, at latest, no action.** |

### nodemailer — `^9.0.1`

| | |
|---|---|
| **Direct?** | Yes (also a peer of `next-auth@4`, pinned to the root version via the `overrides` block — `"nodemailer": "$nodemailer"`). |
| **Runtime use** | `src/lib/mailer.ts` — `NodemailerProvider` wraps `nodemailer.createTransport` for production SMTP; selected by `initMailerFromEnv()` when `SMTP_HOST` is set. Underpins all transactional email. |
| **Classification** | `dependencies` — **correct**. The mailer ships and runs in production. |
| **Version** | `9.0.1`. **8→9 reviewed 2026-06-18** (dependabot production-security group, advisory fix). v9's only breaking change is dropping Node < 18 support — prod runs Node 24. Our usage (`createTransport({host,port,secure,auth})` + `sendMail({to,subject,text,html,bcc,attachments})`) is stable core API, unchanged across the major. Typecheck passes against the existing `@types/nodemailer@^8` (the runtime API surface we touch is type-compatible). |
| **Exposure** | Handles SMTP credentials + outbound network egress. nodemailer has a CVE history (header-injection classes); the 9.x line carries the latest fixes. The code passes only structured fields (`to`, `subject`, `text`/`html`, `bcc`) to `sendMail` — no raw header construction. |
| **Maintenance** | Actively maintained. |
| **Decision** | **Reviewed — 8→9 major bump accepted (security fix, API-compatible for our usage).** |

## Summary

| Package | Classification | Version vs latest | Decision |
|---------|----------------|-------------------|----------|
| `js-yaml` | `dependencies` ✓ | `5.0.0` (4→5 reviewed) | Major bump accepted (load-only, verified by sweep) |
| `jszip` | `dependencies` ✓ | `3.10.1` = latest | No action |
| `pdfkit` | `dependencies` ✓ | `0.18.0` = latest | No action |
| `nodemailer` | `dependencies` ✓ | `9.0.1` (8→9 reviewed) | Major bump accepted (security fix) |

`npm audit --omit=dev --audit-level=moderate` reports **0
vulnerabilities** in production dependencies. No package is
deprecated. All four are at the latest published version inside
their current major and are genuine runtime dependencies — none can
safely move to `devDependencies`, and no in-major upgrade is
available or needed.

This review made **no `package.json` change** — the four packages
were already correctly classified and current. That is a valid,
documented outcome: a risk review's job is to *verify* posture, and
"verified clean" is as legitimate a result as a remediation.

Feature regression coverage was confirmed adequate rather than
re-added: `tests/unit/mailer.test.ts` (nodemailer transport
wiring), `tests/pdf/generators.test.ts` + `tests/pdf/table.test.ts`
(pdfkit), `tests/unit/library-loader.test.ts` +
`tests/unit/mapping-set-importer.test.ts` (js-yaml parsing),
`tests/unit/bounded-inflation.test.ts` (jszip archive
extraction) — 192 tests, all green.

## Review — 2026-09-20 — the agent runtime

Two packages added by the Flue tools adapter. Both qualify under the
criteria above: `@flue/runtime` **parses untrusted input** (model output and
tool results) and **performs network egress** to model providers;
`valibot` is the schema layer that **validates model-supplied tool
arguments**. Neither could be added without a section here.

### `@flue/runtime` — `2.1.0` (exact)

**1. Where is it used?** Exactly one import site in shipping code, and it is
type-only:

```
src/lib/agentic/flue/tools-adapter.ts:318
    import type { useTool as FlueUseTool } from '@flue/runtime';
```

It feeds `__assertDescriptorIsALegalFlueTool`, a function that is never
called and exists so `tsc` proves the adapter's descriptor is a legal
`useTool` argument. **Nothing from the package enters the bundle today** —
a type-only import is erased at compile time.

**2. Is it classified correctly?** It is in `dependencies`, and that is the
deliberate answer rather than the automatic one. On today's usage alone the
honest classification is `devDependencies`: the only import is erased, so
`npm prune --omit=dev` would strip it with no runtime effect. It is in
`dependencies` because the adapter exists **to be executed** — the moment
`DRIVER_IMPLEMENTED.flue` flips, the package is a runtime dependency, and
the reclassification safety rule above says that direction is the dangerous
one to get wrong. Classifying it as runtime now costs image size;
classifying it as dev now costs a production crash on the day the driver is
enabled, in a code path CI cannot see.

**3. Version + exposure risk.** 118 transitive packages — by some distance
the largest single addition in this review. Apache-2.0, compatible inbound
with the BUSL-1.1 product. Pinned **exactly** at `2.1.0` rather than a
caret, because a runtime that executes agents should not move minor versions
without somebody reading the diff.

The exposure that matters is transitive: `@flue/runtime` pins `hono`
**exactly** at `4.12.32`, which carries four advisories (one fixed in
4.12.34, three in 4.13.5). This repo's pre-existing `overrides` entry
(`hono: ^4.13.5`) resolves it to 4.13.8 and clears all four. That override
had been INERT since 2026-08-03 and was kept specifically so the floor would
re-apply "if hono returns" — this is the change that made it return. See the
notes in `tests/guards/override-registry.json`.

`npm audit --omit=dev` reports the same two pre-existing advisories
(`image-size` via `pptxgenjs`) before and after this addition, and
`scripts/audit-gate.mjs` passes with its two tracked exemptions matched and
in date. **Adding this dependency introduced no new advisory** — measured
both ways, not assumed.

**4. Decision.** Adopt, exact-pinned, in `dependencies`. Revisit the pin on
any upgrade; a minor bump here is a change to the engine that executes
agents and is not a routine caret bump.

### `valibot` — `^1.5.0`

**1. Where is it used?** Two sites, one of them real:

```
src/lib/agentic/flue/json-schema-to-valibot.ts:39   import * as v from 'valibot';   (runtime)
src/lib/agentic/flue/tools-adapter.ts:68            import type * as v from 'valibot';  (type-only)
```

The runtime site builds the valibot schema that describes a tool's arguments
to the model.

**2. Is it classified correctly?** `dependencies` — correct, and it was
already in the tree transitively (via `@t3-oss/env-nextjs`, `@prisma/dev`
and `@hookform/resolvers`). Declaring it makes an existing phantom import
explicit rather than adding a new package to the image.

**3. Version + exposure risk.** `1.5.0` resolved. The repo's `overrides`
entry moved from a literal `^1.4.2` to `$valibot` — npm refuses an override
whose range differs from a direct dependency's (`EOVERRIDE`), and `$name` is
the idiom already used for `$undici` and `$postcss`. The practical effect is
unchanged: one valibot for the whole tree, now pinned to the version this
package.json declares rather than to a second hand-maintained number.

**Blast radius is bounded by where it sits.** A defect in the converted
schema cannot weaken enforcement: `runReadTool` validates every tool call
against the tool's **Zod** schema at its own step, and nothing in the
valibot path is on that route. The worst case is a misdescribed argument
list, which produces a rejected call rather than an unchecked one.

**4. Decision.** Adopt. Declare explicitly; keep the `$valibot` override so
the tree cannot split.

### Summary — 2026-09-20

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `@flue/runtime` | `dependencies` (deliberately, see above) | `2.1.0` exact | Adopt; exact pin; re-review on any bump |
| `valibot` | `dependencies` ✓ | `^1.5.0` | Adopt; was transitive, now declared |

No new advisory is introduced by either. The production audit posture is
identical before and after, which is the claim this section exists to
record.

## Review — 2026-09-22 — the provider layer

The Flue driver's execution half constructs its own pi providers, which turns
a package that was transitive into one this repo imports directly.

### `@earendil-works/pi-ai` — `0.83.0` (exact)

**1. Where is it used?** Four import sites, three of them type-only:

```
src/lib/agentic/flue/providers.ts        createProvider, Model, Provider   (VALUE)
                                         .../api/anthropic-messages.lazy   (VALUE)
                                         .../api/openai-completions.lazy   (VALUE)
src/lib/agentic/flue/runtime-start.ts    import type { Provider }
src/lib/agentic/flue/runtime-bootstrap.ts  import type { Provider }
tests/unit/flue-runtime-bootstrap.test.ts  import type { Provider }
```

`providers.ts` is the only value importer. It builds the two providers this
deployment may register — `inflect-external` (Anthropic messages) and
`inflect-local` (an OpenAI-compatible gateway) — under our own ids, so that a
model specifier names a **residency** rather than a vendor.

**2. Is it classified correctly?** `dependencies`, and here the automatic
answer and the deliberate one agree: `providers.ts` holds real value imports
that execute, so `npm prune --omit=dev` stripping it would be a production
crash the moment `DRIVER_IMPLEMENTED.flue` flips. Same direction of risk as
`@flue/runtime`, without the type-only ambiguity that one had.

**3. Why it needs a section at all.** It was **already in the tree**, at the
same 0.83.0, as a transitive dependency of `@flue/runtime` (and of
`@earendil-works/pi-agent-core`, which requires `^0.83.0`). Declaring it adds
nothing to the image; it turns a phantom import into a real one, exactly as
the `valibot` entry did on 2026-09-20. An undeclared direct import resolves
only by hoisting luck, and breaks silently the day `@flue/runtime` stops
depending on it.

**4. Version + exposure risk.** Pinned EXACTLY, not a caret, for the reason
`@flue/runtime` is: this is the layer that **performs the network egress to
model providers** and resolves their credentials, so it should not cross a
version without somebody reading the diff. A caret would be nearly as tight
on 0.x — npm treats `^0.83.0` as patch-only — but "nearly" is not a property
worth relying on, and the exact pin states the intent rather than inheriting
it from semver's 0.x rule.

It qualifies for review on two of the three criteria at once: it performs
**network egress** to model providers, and it **parses untrusted input** —
every model response, including tool-call arguments, is decoded here before
anything else sees it.

**5. Residency.** The provider ids are ours and the auth resolvers close over
credentials passed in, rather than reading ambient `process.env` as pi's
built-in factories do. That is what keeps "this deployment has an external
credential" and "this deployment has an external route" the same fact — a key
merely present in the environment must not create a route under
`aiResidency: LOCAL_ONLY`.

### Summary — 2026-09-22

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `@earendil-works/pi-ai` | `dependencies` ✓ | `0.83.0` exact | Declare; was transitive at the same version; exact pin |

No package is added to the image and no new advisory is introduced — the
resolved tree is byte-identical, and the lockfile diff is the single line that
records the root requirement.

## Review — 2026-10-23 — the provider layer crosses a major

`@flue/runtime` 2.3.0 requires `@earendil-works/pi-ai ^1.1.0`. Holding the
exact `0.83.0` pin against it does not keep us on the reviewed major — it makes
npm install **both**, and two copies of this package are two nominally distinct
`Provider` types, which is the Typecheck failure on #4006 (#4010). So the choice
is not "0 or 1", it is "1, or two copies of the layer that holds the provider
credentials". That is what forces this review.

### `@earendil-works/pi-ai` — `1.4.0` (exact)

**1. Where is it used?** The same four import sites as the 2026-09-22 review,
unchanged — `providers.ts` is still the only value importer, and `runtime-start`
/ `runtime-bootstrap` are still type-only. The bump needed **zero source edits**
and `tsc --noEmit` is clean, so the eight imported symbols and all four subpaths
survive the major intact.

**2. Is it classified correctly?** `dependencies`, unchanged, for the reason the
earlier section gives: the Flue driver constructs its own providers at runtime.

**3. Version + exposure risk.** The package's own surface barely moved; its
**pinned dependencies** did, and that is where this major actually lands, because
criterion (b) — credentials and egress — is carried by the model SDKs underneath:

| pi-ai's pinned dep | 0.83.0 | 1.4.0 | note |
| --- | --- | --- | --- |
| `openai` | 6.26.0 | 7.19.0 | **major**; under `./api/openai-completions.lazy`, which we import |
| `@anthropic-ai/sdk` | 0.91.1 | 0.129.0 | under `./api/anthropic-messages.lazy`, which we import |
| `@google/genai` | 1.52.0 | 2.21.0 | **major**; not reachable from our imports |
| `http-proxy-agent` / `https-proxy-agent` | 7.x | 9.1.0 | **major**, both; egress path |
| `@aws-sdk/client-bedrock-runtime` | 3.1048.0 | 3.1127.0 | not reachable from our imports |
| `@mistralai/mistralai` | 2.2.6 | **removed** | we never imported Mistral |
| `@opentelemetry/api` | 1.9.0 | **removed** | replaced, see below |
| `@earendil-works/pi-telemetry` | — | **added** 1.4.0 | new first-party package in the image |

Two of those deserve a sentence each.

`@earendil-works/pi-telemetry` is new in the production image, so it was read
rather than assumed: zero dependencies, described as "vendor-neutral telemetry
contracts and typed schema utilities", and its `dist/` contains **no literal
endpoint and no `fetch` / `XMLHttpRequest` / `http.request`**. It is a contracts
layer replacing `@opentelemetry/api`, and introduces no egress of its own.

The **subpath** surface gains `./models` and `./utils/*` only. `./bedrock-provider`,
`./oauth`, `./bun-oauth` and `./compat` were all present at 0.83.0 — this major
adds no new *category* of provider reachable by a careless import.

What did change behaviourally is the **parsing** surface, criterion (a). From
0.87 a provider receives a `TranscriptContext`, and the type says why: "the
prompt and tool declarations are carried by the transcript's system messages".
`Context.tools` and `Context.systemPrompt` therefore read empty. Nothing in
`src/` reads either — only the flue test seam did, which is why the suite went
red and the product did not. Model responses and tool-call arguments are still
decoded in this package, so the criterion that put pi-ai in this document is
unchanged in kind.

The residency property the 2026-09-22 review was written to protect — that a key
merely present in the environment must not create a route under
`aiResidency: LOCAL_ONLY` — is decided in `providers.ts`, which this bump does
not touch. It is structurally preserved rather than re-argued.

**4. Decision.** Adopt `1.4.0`, exact-pinned, in `dependencies`, and move the
`REVIEWED` major from 0 to 1. Note the direction this entry now depends on:
the guard is exact major equality (see "Why these packages"), so pi-ai 2.x will
fail CI until somebody repeats this exercise — which is the intent, for the layer
that resolves provider credentials.

### Summary — 2026-10-23

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `@earendil-works/pi-ai` | `dependencies` ✓ | `1.4.0` exact | Adopt across the major; forced by `@flue/runtime` 2.3.0, whose alternative is two copies |

No new advisory is introduced and no package is removed from the image.
`@earendil-works/pi-telemetry` is added and carries no network code;
`@mistralai/mistralai` and `@opentelemetry/api` leave the tree.

## Review — 2026-09-29 — the canvas SDK

### `tldraw` — `3.15.6`, exact

**Update, 2026-12-22.** The range `^3.15.6` this review adopted is now exactly
`3.15.6` (Islestone module, owner decision 828). The module's canvas schema
(`src/lib/pm/canvas/schema.ts`) mirrors the records that version writes, and
Islestone re-reads the licence and the trademark policy at every version, a patch
included. `tests/guards/tldraw-pinned.test.ts` holds it; the rest of this review
stands as written.

Reviewed on adoption (#2960), under ground **(d)**: the licence binds the
version range. Also the first entry here to carry an audit exemption.

**1. Where is it used?** Nowhere yet. This review is deliberately *pre*-adoption
— `grep -rn "from 'tldraw'\|@tldraw/" src/` returns **zero** import sites (the
same grep finds 9 files for the incumbent `@xyflow/react`, so it is not a broken
probe). The dependency lands ahead of the #2960 shape layer so the version
question is settled before any code depends on the answer.

**2. Is it classified correctly?** `dependencies`. It renders a user-facing
canvas, so it ships in the image; `npm prune --omit=dev` must not reach it.

**3. Version + exposure risk.** This is the whole entry, and it has two parts.

*The licence sets a ceiling.* tldraw is source-available under a proprietary
licence, not MIT, and the terms **change at 4.0.0**:

| | 3.x (through 3.15.6) | 4.x / 5.x |
|---|---|---|
| grant | "commercial or non-commercial projects" | "Development Environments" |
| production | permitted | **banned** without a paid key |
| watermark | must not be removed | no watermark clause |
| a key buys | watermark removal | permission to deploy at all |

So `tldraw: { major: 3 }` in `REVIEWED` is a **ceiling**, and a bump to 4.x is a
licence breach rather than a version regression. A caret range already cannot
cross a major, so `^3.15.6` is safe by itself; the entry is what makes the
constraint visible and what fails a deliberate bump. Full per-tag evidence on
#2958.

*The pin cost one audit exemption, and it was a false positive.* tldraw 3.x
declares `@tiptap/* ^2.9.1`, and `npm audit` flags GHSA-cp6q-959q-f8rh
(`mergeAttributes()` turning an own `__proto__` key into inherited executable
DOM attributes) against the whole 2.x line. **The advisory range is
over-broad.** tiptap fixed this in 3.30.4 on 2026-08-26 and then backported the
identical fix to 2.x in **2.27.3 on 2026-09-04** — nine days later — and for
months the advisory's upper bound did not record it. On 2026-12-01 `npm audit`
stopped reporting it against 2.27.3, the audit gate listed the exemption as
stale, and it was removed from `security/audit-allowlist.json`.

Verified rather than assumed: the guard is present in both the cjs and esm
builds of 2.27.3, character-for-character the same logic as patched 3.31.3; and
running the advisory's own attack shape through the real 2.27.3
`mergeAttributes` leaves `Object.prototype` untouched, while a naive merge of
the same payload pollutes — the positive control that makes the first result
mean something.

That property is held by `tests/guards/tiptap-proto-merge-is-fixed.test.ts`,
which executes the attack against **every** `@tiptap/core` in the tree on every
CI run and fails if any copy falls below the 2.27.3 backport floor. It was
written because the exemption was only honest while the resolved version
carried the fix, and it stays because `^2.9.1` still admits versions that do not.

**4. Decision.** Adopt at `^3.15.6`, ship with the watermark displayed, and
hold the 2.27.3 floor with its guard. Revisit if a commercial licence is
obtained: 4.x/5.x ship tiptap 3.31.3.

**Dependabot is held below 4.0.0** in `.github/dependabot.yml`, scoped so every
3.x patch and minor still comes through. Not for noise: the proposal arrives
titled after the tiptap advisory, because `@tiptap/core` is transitive under
tldraw and the only way to move a transitive dependency is to move its parent —
so a licence breach reads as a security fix (#2990, re-proposed as #2997, both
closed). Two guards already refuse a 4.x tree; the hold stops the churn that
made them fire.

**TWO THINGS RETIRE TOGETHER** the day a commercial licence exists: this
ceiling and the dependabot hold. Removing one without the other leaves a
constraint nobody can explain. (The third, the `GHSA-cp6q-959q-f8rh` audit
exemption, went on 2026-12-01, when the advisory stopped being reported
against 2.27.3.)

Rejected alternative, tested not assumed: forcing tiptap 3 under tldraw 3 via
`overrides` clears the audit and passes a production build, then **silently
breaks the second rich-text edit session** — ProseMirror never remounts and
keystrokes are discarded with no error, deterministic at 900/1800/3000 ms
against an unoverridden control that passes all three. Evidence on #2960.

### Summary — 2026-09-29

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `tldraw` | `dependencies` ✓ | `^3.15.6` | Adopt; major is a **ceiling** (licence), not a floor |

`npm audit --omit=dev --audit-level=moderate` no longer reports **0** findings
for this repo — it reports one tracked exemption, and `scripts/audit-gate.mjs`
passes because that exemption is listed, in date, and still matching. The
2026-05-22 summary above says "0 vulnerabilities"; that was true of its own
scope and is no longer true of the tree. The number to trust is the gate's, not
a figure in prose.

## Review — 2026-10-19 — `js-yaml` in the harness scanner

### `js-yaml` — `5.4.2` (exact, in the scanner image)

The 2026-05-22 review's exposure line said every call site parses first-party
YAML. #3784 adds one that does not. The harness scanner's `cicd` source parses a
client's GitHub Actions workflow files, which the client wrote and Inflect did
not. The package is the repository's own reviewed dependency, so nothing new
enters the tree. The scanner image installs it as a fourth pinned package, in
its own manifest and lockfile (`packages/agent-harness-scanner/container/`).
It brings `argparse` with it, for its command-line interface, which the scanner
never runs.

| | |
|---|---|
| **Runtime use** | `packages/agent-harness-scanner/src/sources/github-actions.ts`, `analyseWorkflow`: one `yaml.load` per workflow file, inside the scanner container in the client's estate. Nothing in the application's own build gains a call site. |
| **Input** | A workflow file's text, as the client's repository holds it: under 512 KiB decoded, refused above that, and refused when GitHub serves it without content (over 1 MB). |
| **Exposure** | `load` under the default core schema constructs no type, so a tag cannot run code. Two documented amplification paths are bounded at the call: `maxAliases: 1000` (the library's default is unlimited) and `maxDepth: 100`. Merge keys are off under the core schema. Any parse failure is caught and reported as `UNPARSEABLE`, never thrown out of the source. The document is walked once, with a seen-set, so an alias that reaches one node many times is read once. |
| **Blast radius** | The scanner's own process, in the client's estate. What leaves it is a signed report the ingest verifies against its own strict schema, which a mis-parse cannot widen. |
| **Decision** | **Reviewed — adopted in the scanner image at the version the repository's tests run against.** The `REVIEWED` floor (major 5) is unchanged. Dependabot proposes the image's updates as a group (`.github/dependabot.yml`). |

**Moved out of this repository (2026-11-15, scanent #26).** The call site this
review covers left with the in-repo scanner: `packages/agent-harness-scanner`,
its container manifest and lockfile, and the Dependabot entries for them were
removed, and the `cicd` source's workflow parse is scanent's
([RodnaPamet/scanent](https://github.com/RodnaPamet/scanent)), reviewed there.
`js-yaml` stays a dependency of the application for its own first-party YAML
call sites, and the `REVIEWED` floor (major 5) is unchanged.

## Review — 2026-10-24 — the TOTP enrolment QR code

### `qrcode` — `^1.5.4`

Reviewed on adoption under ground **(b)**: its only input is the otpauth://
URI the enrol-start route returns, and that URI carries the user's TOTP shared
secret in its `secret=` parameter. The package handles a credential, so it is
reviewed even though it parses nothing untrusted.

| | |
|---|---|
| **Direct?** | Yes, new. It brings `pngjs` and `dijkstrajs`, and `yargs@15` with its own dependencies nested under `qrcode/node_modules/`. `camelcase@5`, `p-try@2` and `path-exists@4` were already in the tree as dev-only and are now also reachable from production. `@types/qrcode` (`^1.5.6`) is the matching `devDependencies` entry: types only, erased at compile time. |
| **Runtime use** | `src/app/t/[tenantSlug]/(app)/security/mfa/TotpQrCode.tsx`: one `toDataURL(otpauthUrl, TOTP_QR_OPTIONS)` call, in an effect, in a client component on the personal MFA page. |
| **Classification** | `dependencies` — **correct**. The page ships in the client bundle, and the server build imports the module too when it renders the page, so `npm prune --omit=dev` must not reach it. |
| **Version** | `1.5.4` is `latest` (published 2024-08-05). MIT. `engines.node >=10.13.0`. |
| **Exposure** | Encodes a string into an image and parses nothing. No network: the browser build (`lib/browser.js`, chosen through the package's `browser` field) draws on a `<canvas>`; the Node build (`lib/server.js`, which Jest and server rendering load) encodes the PNG with `pngjs`. The secret never leaves the page: it is drawn in the browser into a `data:` URI, which `img-src` in `src/lib/security/csp.ts` already allows, rather than sent to a QR-rendering service. `yargs` is required only by `bin/qrcode`, the package's command-line tool, which nothing here runs. |
| **Maintenance** | Slow cadence, widely used, not deprecated, no advisories. |
| **Audit** | `npm audit --omit=dev` reports the same findings before and after the addition — the tracked tiptap/tldraw exemption and nothing else. No new advisory. |
| **Decision** | **Reviewed — adopted at `^1.5.4` in `dependencies`.** `REVIEWED` floor: major 1. |

## Review — 2026-10-24 — `jose` for OIDC sign-in

### `jose` — `^6.2.12`

OIDC sign-in read the ID token's claims without checking who signed it. It
now verifies the token against the keys the identity provider publishes, and
signature verification is not something to write by hand: algorithm
confusion, `none`, and key-type mismatches are each a known way to get it
wrong. `jose` is the reference JOSE implementation for JavaScript, and it was
already in the tree.

| | |
|---|---|
| **Runtime use** | `src/lib/security/oidc-client.ts`, `verifyIdToken`: `jwtVerify` against `createRemoteJWKSet(discovery.jwks_uri)`. One call per OIDC sign-in, in the callback route (Node runtime). |
| **Input** | The `id_token` from the IdP's token endpoint, and the IdP's JSON Web Key Set. Both arrive from a host the workspace administrator configured. |
| **Exposure** | `algorithms` is an explicit allowlist of asymmetric algorithms (`ID_TOKEN_SIGNING_ALGORITHMS`), so neither `none` nor an HMAC keyed with a public key can verify. Issuer, audience, `exp` and `iat` are required claims. The key set is fetched with a 10-second timeout, cached for 10 minutes, and re-fetched for an unknown key at most every 30 seconds (the library's defaults). |
| **Blast radius** | The OIDC callback. A defect that accepted a bad token would sign in whoever the token names in that one workspace; the session is scoped to it (`ssoTenantId`). A defect that refused good tokens stops OIDC sign-in, and password sign-in for break-glass admins is unaffected. |
| **Classification** | `dependencies`: the callback imports it at runtime. |
| **Version** | `6.2.12`, the version `@modelcontextprotocol/client` already resolved. No new package enters the image, and `npm audit` reports nothing for it. `next-auth` keeps its own nested `jose` 4. |
| **Decision** | **Adopt.** Declare explicitly; the `REVIEWED` floor is major 6. |

## Review — 2026-10-29 — the Anthropic SDK for the Tool Runner engine

### `@anthropic-ai/sdk` — `1.3.0` (exact)

Reviewed on adoption (Step 2a of `docs/claude-tool-runner-design.md`, #4148)
under grounds **(a)** and **(b)**. It performs the network egress to Anthropic
and carries the API key, and it decodes every model response, tool-call
arguments included. The owner chose a direct dependency over extending the
raw-`fetch` providers (decision 3 of that design).

| | |
|---|---|
| **Direct?** | Yes, new as a direct dependency. It was already in the tree at `0.129.0`, pinned by `@earendil-works/pi-ai` 1.4.0. **pi-ai keeps that copy**: npm nests it at `node_modules/@earendil-works/pi-ai/node_modules/@anthropic-ai/sdk`, and the Flue engine's provider layer is unchanged. So the image holds two copies: `1.3.0` (ours) and `0.129.0` (pi-ai's). They share no types we pass between them. The new copy's dependencies are `@opentelemetry/api` (already in the production tree at 1.10.0), `json-schema-to-ts` and `standardwebhooks` (both already there under the 0.129.0 copy). No other package enters the image. |
| **Runtime use** | `src/lib/agentic/tool-runner/client.ts`, `clientForRun`: one `new Anthropic({...})` per agent run. It is the only file under `src/` that may load the package at all (`local/anthropic-client-single-seam`, see below); everything else may write `import type` only. Today nothing calls `clientForRun` outside its tests. The engine that will (Step 2b) is not selectable until Step 2c. |
| **Classification** | `dependencies`, the deliberate answer for the same reason `@flue/runtime`'s entry gives: the client is built to be executed by the worker, and `npm prune --omit=dev` stripping it would crash a path CI cannot see. |
| **Version** | `1.3.0` is `latest` (published 2026-10-23). Apache-2.0 from 1.0.0 (MIT before; the package ships both texts and says which applies to which version). Pinned EXACTLY, like pi-ai: this is the layer that talks to the provider, and a caret on 1.x would admit every future minor. The package ships a `require` export condition, so it loads under Jest's CommonJS `node` project and needs no dynamic-import boundary (unlike `@flue/runtime`, see `flue/driver.ts`). |
| **Exposure** | Holds the API key and sends tenant content to Anthropic, the existing sub-processor. The constructor reads several `ANTHROPIC_*` variables on its own. `clientForRun` pins every one that would move a run's traffic or widen what is logged or traced: `baseURL` (else `ANTHROPIC_BASE_URL`), `logLevel: 'warn'` with our own logger (else `ANTHROPIC_LOG`, which at `debug` logs requests), `openTelemetry` at `metadata_only` with no trace propagation (else `ANTHROPIC_OPEN_TELEMETRY_*`; since 2026-12-25 the SDK's own spans are off for this client, because the engines open theirs), and `webhookKey: null`. Passing `apiKey` means the SDK reads no other credential source. One variable cannot be pinned: `ANTHROPIC_CUSTOM_HEADERS` is merged into every request, so `clientForRun` refuses while it is set (`SDK_AMBIENT_HEADERS_SET`). The SDK keeps no process-wide default client or provider registry, so one client per run is complete isolation. The SDK can also reach Files, Skills, batches, server-held threads and Managed Agents; each client carries a middleware that refuses, before `fetch`, anything but a Messages call, and a Messages call asking for a `thread`, a `container`, `mcp_servers` or a server tool. |
| **API version** | 1.x hard-codes `anthropic-version: 2026-10-21` and sends the key as `Authorization: Bearer`. That version refuses `temperature` / `top_p` / `top_k` on every Messages request, a `document` block in an assistant turn, and a cited `text` block in a user turn. The Tool Runner engine is written against it (a Step 2b obligation in the design doc), and a unit test asserts the version a request carries, so a bump that moves it fails there. The raw-`fetch` Anthropic callers (posture summary, risk suggestions, the assistant) do not use this package and stay on `2023-06-01`. |
| **Maintenance** | Anthropic's official SDK, frequent releases (1.0.0 to 1.3.0 in three days). No advisories. |
| **Audit** | `npm audit --omit=dev` reports the same findings before and after the addition: the tracked tiptap/tldraw exemption (28 moderate) and nothing else. No new advisory. |
| **Decision** | **Adopt `1.3.0`, exact-pinned, in `dependencies`.** `REVIEWED` major: 1. Re-review on any bump, and read the API version it speaks. |

## Review — 2026-11-26 — the production group of 2026-11-25 (#5949)

Three reviewed packages move in one Dependabot group. One of them did not move
in the group at all: `@flue/runtime` 2.3.1 raised its requirement to
`@earendil-works/pi-ai ^1.5.0`, and the exact `1.4.0` pin made npm install a
second copy under `@flue/runtime/node_modules/` — two nominally distinct
`Provider` types, which is the Typecheck failure on #5949, and the same shape as
#4010. The pin is raised in the same change so one copy serves both.

### `@earendil-works/pi-ai` — `1.6.0` (exact)

**1. Where is it used?** The same import sites as the 2026-10-23 review:
`providers.ts` is the only value importer (`createProvider`, and the
`anthropic-messages.lazy` / `openai-completions.lazy` subpaths), and
`runtime-bootstrap` / `runtime-start` are type-only. No source edit, and
`tsc --noEmit` is clean.

**2. Is it classified correctly?** `dependencies`, unchanged.

**3. Version + exposure risk.**

| pi-ai's pinned dep | 1.4.0 | 1.6.0 | note |
| --- | --- | --- | --- |
| `openai` | 7.19.0 | 7.59.0 | minor; under `./api/openai-completions.lazy`, which we import |
| `@anthropic-ai/sdk` | 0.129.0 | 0.129.0 | unchanged; still nested under pi-ai |
| `@google/genai` | 2.21.0 | 2.32.0 | minor; not reachable from our imports |
| `@earendil-works/pi-telemetry` | 1.4.0 | 1.6.0 | first-party contracts package, read in the previous review |
| `@earendil-works/pi-schema` | — | **added** 1.6.0 | new in the image, see below |
| `typebox` | 1.3.27 | **removed** | replaced by pi-schema |

`@earendil-works/pi-schema` was read rather than assumed: "JSON Schema
validation without eval", zero dependencies, and its `dist/` makes no
`fetch` / `XMLHttpRequest` / `http.request` call. The URLs in it are RFC
references in comments. It replaces `typebox` as the validator of tool-call
arguments, so it is on the parsing surface (criterion (a)) and not on the
egress surface.

The subpath surface gains `./lazy-bedrock-provider`, `./lazy-oauth` and
`./session-resources`, and removes nothing. None is imported, and none is a new
category: Bedrock and OAuth providers were already reachable by subpath.

The residency property is decided in `providers.ts`, which this bump does not
touch.

### `@anthropic-ai/sdk` — `1.12.0` (exact)

Re-read on the bump, as the 2026-10-29 decision requires. It still speaks
`anthropic-version: 2026-10-21`, and its dependencies are the same three
(`@opentelemetry/api`, `json-schema-to-ts`, `standardwebhooks`). pi-ai's nested
`0.129.0` copy is unchanged.

### `pdfkit` — `^0.21.0`

The package is unchanged in kind: it generates PDFs from server-side data and
parses no untrusted input. Its dependencies cross majors: `fontkit` 2 → 3,
`linebreak` 1 → 2, `png-js` 2 → 3, `@noble/ciphers` and `@noble/hashes` 1 → 2.
Each of the new majors is ESM-only. Production loads them through Node 24's
native `require(esm)` (pdfkit is in `serverExternalPackages`, and a plain-Node
`require('pdfkit')` renders a page). Jest's CommonJS runtime does not, so they
join `ESM_TRANSFORM_ALLOW_LIST` in `jest.config.js`, and
`unicode-properties`, which reads its data file through `import.meta.url`, is
mapped to a CommonJS shim there.

### Summary — 2026-11-26

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `@earendil-works/pi-ai` | `dependencies` ✓ | `1.6.0` exact | Raise with `@flue/runtime` 2.3.1; the alternative is two copies |
| `@anthropic-ai/sdk` | `dependencies` ✓ | `1.12.0` exact | Adopt; same API version, same dependencies |
| `pdfkit` | `dependencies` ✓ | `^0.21.0` | Adopt; test-harness changes only |

`npm audit --omit=dev` reports the same findings before and after: the tracked
tiptap/tldraw exemption (28 moderate) and nothing else. `@earendil-works/pi-schema`
enters the image and `typebox` leaves it.

## Review — 2026-12-22 — WebAuthn for passkeys

### `@simplewebauthn/server` — `^14.2.1`, `@simplewebauthn/browser` — `^14.2.0`

Reviewed on adoption under ground **(a)**. A passkey is a second factor at
sign-in, beside the authenticator app, and checking one means parsing CBOR,
COSE keys and authenticator data that a browser sends, then verifying a
signature over them. As with `jose`, that is not something to write by hand:
each skipped check (origin, RP ID, challenge, user verification, counter) is a
known way to accept an answer that should be refused.

| | |
|---|---|
| **Direct?** | Yes, both new. The server half brings `@peculiar/x509` and the `@peculiar/asn1-*` family, `@hexagon/base64`, `@levischuck/tiny-cbor`, `asn1js`, `pvutils`, `pvtsutils`, `tsyringe` and `reflect-metadata`: 22 packages. The browser half has no dependencies. |
| **Runtime use** | `src/app-layer/usecases/passkeys.ts`: the two option generators and the two verifiers. `src/lib/auth/passkey-client.ts`: `startRegistration` and `startAuthentication`, on the MFA page and the sign-in challenge, loaded when the button is pressed. |
| **Input** | The browser's registration and authentication responses, already held to a strict schema with length caps (`mfa.schemas.ts`), from a session that is signed in and still owes its second factor. |
| **Exposure** | It makes no network call here: attestation is `none`, so no certificate is asked for, and the one thing the library fetches, a certificate's revocation list, it fetches only for a chain that already ends at a root it ships (Apple's, Google's). Origin, RP ID and a single-use challenge are passed explicitly, `requireUserVerification` is true on both verifiers, and the counter is stored. A throw from the library is a refusal, never a pass. |
| **Blast radius** | A defect that accepted a bad answer would pass the second factor for somebody who already has the password or provider sign-in. One that refused good answers leaves the authenticator app working. |
| **Classification** | `dependencies`: the routes and the client bundle need them at runtime. |
| **Version** | `14.2.1` and `14.2.0`, each `latest` (published 2026-12-15 and 2026-12-08). MIT. `engines.node >=22`; production runs Node 24. |
| **Audit** | `npm audit --omit=dev` reports 0 vulnerabilities after the addition. |
| **Decision** | **Adopt.** Both in `dependencies`; the `REVIEWED` floor is major 14 for each. |

## Review — 2026-12-22 — the PM timeline's chart

### `@svar-ui/react-gantt` — `2.8.3` (exact)

SVAR's chart widget, MIT core, for the PM module's timeline (Islestone module
A15; Islestone's decision 182, where the same version ships). Reviewed on
ground (d): **the licence was read for this version and binds the range.**

**Where it is used.** One file imports it,
`src/components/pm/work-items/timeline/svar-adapter.tsx`, loaded through
`import()` when a person opens a timeline's chart. It is browser code: nothing
on the server reads it.

**Classification.** `dependencies`, as every package the client bundle holds.
It brings 30 installed `@svar-ui` packages and three nested copies of
`date-fns` 3.6.0, all MIT, and no peer mismatch. They are 117 MB on disk
(source maps and a second full build), which the worker image's pruned tree
carries and the app image's standalone trace does not.

**Why the pin is exact.** Both upstream repositories were GPL-3.0 before 2.4.3,
the old package name `wx-react-gantt` still is, and the vendor sells a PRO
edition whose options the core's types still declare. So a bump is a licence
reading first. `tests/guards/pm-svar-core-only.test.ts` holds each `@svar-ui`
package at a version whose MIT declaration was read, refuses a PRO, trial or
`wx-` name, and gives the widget only the props on a closed list.

**It is patched.** `patches/@svar-ui+react-grid+2.7.7.patch` changes five lines
of the browser file of its grid (`dist/index.es.js`): rows are counted from 1
over the whole list, and a list whose rows open and close is a `treegrid` with
levels, as ARIA asks. An update stops at `npm ci` when the patch no longer fits:
read the new file first, then delete or renew the patch.

**Exposure.** Work-item titles reach it and are drawn as React text. The parts
of its tree that could load something are never rendered: its themes load an
icon font from the vendor's CDN unless told not to (`fonts={false}`, asserted),
and its rich-text editor would load scripts from two CDNs. No editor is
rendered and `show-editor` is refused, which is what holds: `strict-dynamic` in
our CSP would let a script that trusted code adds run. It writes nothing: the
adapter refuses every action that changes a task or a link.

**Its notice.** The MIT notice is in the installed packages' `license.txt`; the
minified browser bundle carries none. Islestone's owner chose that (its
decision 199) and recorded it as a known risk; the question is open here.

### Summary — 2026-12-22

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `@svar-ui/react-gantt` | `dependencies` ✓ | `2.8.3` exact | Adopt; the exact version is a licence pin, not a floor |

`npm audit --omit=dev --audit-level=moderate` reports 0 findings after the
install, and `npm run license:check` passes.

## Review — 2026-12-22 — collaboration on a PM page

Reviewed on ground (b), it parses untrusted input, for `yjs`, `y-protocols` and
`@hocuspocus/server`: every byte a person's editor sends is a Yjs update.

### `yjs` — `13.6.33` (exact), `y-protocols` — `1.0.7` (exact)

The CRDT a page's body is held in and the sync and awareness messages around
it, for the PM module's page editor (Islestone module A25; Islestone's
decisions 339 and 345, where the same versions ship). MIT, as is their one
runtime dependency, `lib0` 0.2.121 (which brings `isomorphic.js` 0.2.5, MIT).

**Where they are used.** `src/lib/pm/pages/projection.ts` (server), the
collaboration server and the page editor. No other code reads them.

**Exposure.** A state is never trusted: `projectState` walks it against the
page schema, checks every attribute and link, caps the depth, and stores no
projection of a document the schema refuses. The server caps a message at 1 MB
and a stored state at 4 MB.

**Why the pin is exact.** The browser and the server must read one encoding,
and two copies of Yjs in one process break its type checks.
`tests/guards/pm-tiptap-through-react.test.ts` holds both: exact pins, one copy
of each in the lockfile.

### `@tiptap/y-tiptap` — `3.3.1`, `@tiptap/extension-table`, `-details`, `-table-of-contents` — `3.35.1` (all exact)

Tiptap's binding between Yjs and ProseMirror, and the three node extensions the
page schema adds (tables, toggles, heading anchors). MIT. The extensions are at
the version the lockfile already resolves for the rest of Tiptap; they bring
one more package, `@tiptap/extension-text-style` 3.35.1 (MIT), a peer of the
table's.

### `@hocuspocus/server` and `@hocuspocus/provider` — `4.9.0` (exact)

The WebSocket server the `collab` container runs, and the client the page
editor opens to it (Islestone's decision 357, the same versions). MIT, as is
everything they bring: `@hocuspocus/common` 4.9.0, `crossws` 0.4.17 (which
carries its own copy of `ws`), `async-mutex` 0.5.0, `@lifeomic/attempt` 3.1.0,
`kleur` 4.1.5. None has an install script. `@types/ws` 8.18.2 (MIT,
development only) types the socket the tests open.

**Where they are used.** The server in `src/lib/pm/collab/server.ts`, in the
`collab` process alone: neither `app` nor `worker` imports it. The provider in
the page editor's own chunk.

**Exposure.** It listens to the public internet through Caddy. What stands in
front of its parser is ours, in `server.ts`: the `Origin` and a limit of
upgrades per address before a socket opens, 1 MB a frame, a signed 60-second
token checked against the database before a document is loaded, and rates per
document. It runs with no `ports:`, and holds the same secrets as `app`,
because it stores encrypted pages.

**Why the pin is exact.** The two ends speak one protocol, and the server's
behaviour on a refused token, a rate and a close is what
`tests/integration/pm-collab-server.test.ts` holds.

### `@tiptap/extension-collaboration` and `-collaboration-caret` — `3.35.1` (exact)

Tiptap's own extensions over `@tiptap/y-tiptap`: the document bound to the
editor, and other people's carets. MIT, no dependency of their own, at the
version the rest of Tiptap resolves to. Only the page editor's chunk loads
them. A caret's name and colour are the server's, never the other browser's.

### Summary — 2026-12-22, collaboration

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `yjs` | `dependencies` ✓ | `13.6.33` exact | Adopt; parses untrusted input |
| `y-protocols` | `dependencies` ✓ | `1.0.7` exact | Adopt; parses untrusted input |
| `@tiptap/y-tiptap` | `dependencies` ✓ | `3.3.1` exact | Adopt |
| `@tiptap/extension-table` | `dependencies` ✓ | `3.35.1` exact | Adopt |
| `@tiptap/extension-details` | `dependencies` ✓ | `3.35.1` exact | Adopt |
| `@tiptap/extension-table-of-contents` | `dependencies` ✓ | `3.35.1` exact | Adopt |
| `@hocuspocus/server` | `dependencies` ✓ | `4.9.0` exact | Adopt; parses untrusted input |
| `@hocuspocus/provider` | `dependencies` ✓ | `4.9.0` exact | Adopt |
| `@tiptap/extension-collaboration` | `dependencies` ✓ | `3.35.1` exact | Adopt |
| `@tiptap/extension-collaboration-caret` | `dependencies` ✓ | `3.35.1` exact | Adopt |
| `@types/ws` | `devDependencies` | `8.18.2` exact | Adopt; tests only |

`npm audit --omit=dev --audit-level=moderate` reports 0 findings after the
install, and `npm run license:check` passes.

## Review — 2026-12-22 — the PM time export as Excel

### `write-excel-file` — `4.1.1` (exact)

| Aspect | Finding |
|--------|---------|
| **Purpose** | Writes the PM module's time export as an `.xlsx` workbook (Islestone module A20g; its owner decision 275), at the version Islestone pins. |
| **Usage** | One file, `src/lib/pm/time/export-xlsx.ts`, through the package's Node entry: server only, never in a browser chunk. |
| **Classification** | `dependencies` ✓: the export route runs it. |
| **Licence** | MIT. Its one dependency, `fflate`, is MIT and was in the tree already (`0.8.3`). ExcelJS was turned down in Islestone because packages under it declare no licence. |
| **Input** | It reads nothing: it writes cells from the caller's own time entries. A text cell is a string, never a formula, and carries the CSV writer's prefix; the package drops the characters XML forbids and escapes the rest. |
| **Load** | 50,000 rows, the most an export holds, take about 4 seconds and 250 MB. |
| **Decision** | **Adopt**, exact (decision 828). |

The platform has a writer of its own, `src/lib/xlsx/write-xlsx.ts` (jszip, no
dependency), for the exports of evidence requests and the NIS2 assessment. It
holds text and plain numbers, no dates and no number formats.

`npm audit --omit=dev --audit-level=moderate` and `npm run license:check` are
as they were before it.

## Review — 2026-12-22 — files in the PM module

Reviewed on ground (b), they parse untrusted input: every byte is a person's
upload, and every header the browser's (Islestone module A31a; the packages and
exact versions Islestone pins, its decisions 453 and 454, adopted by decisions
826 and 828).

### `file-type` — `22.3.0` (exact)

| Aspect | Finding |
|--------|---------|
| **Purpose** | Reads a file's type from its first 4,100 bytes. The type the browser names is never read. |
| **Usage** | One file, `src/lib/pm/files/detect.ts`, in the file check, which the worker runs. Loaded by a dynamic import: ESM only. |
| **Classification** | `dependencies` ✓: the worker runs it. |
| **Licence** | MIT, as are the ones it brings: `strtok3` 10.10.1, `token-types` 6.2.1, `uint8array-extras` 1.6.0, `@tokenizer/inflate` 0.6.1, `@tokenizer/token` 1.0.0, `@borewit/text-codec` 0.2.3. `ieee754` is BSD-3-Clause. None has an install script. |
| **Input** | At most 4,100 bytes, never the whole file, so an archive built to expand has nothing to expand. A wrong answer changes only the type a download carries: nothing is served as a page, whatever its type. |
| **Decision** | **Adopt**, exact. |

### `@tus/server` — `2.4.7`, `@tus/file-store` — `2.1.2` (both exact)

| Aspect | Finding |
|--------|---------|
| **Purpose** | The tus protocol (uploads in chunks that resume) and its store on the staging volume. |
| **Usage** | One file, `src/lib/pm/files/tus.ts`, behind the two upload routes. Loaded by a dynamic import: ESM only. |
| **Classification** | `dependencies` ✓: the routes run them. |
| **Licence** | MIT, as are `@tus/utils` 0.7.3, `srvx` 0.11.22 and `lodash.throttle`. `@redis/client` 5.12.5 and `ioredis` (both MIT, over `cluster-key-slot`, Apache-2.0) come with the server's and the store's optional Redis lockers and configstore, which nothing here loads. |
| **Input** | A request reaches it only after the route has found the person, their permission and the upload's row, reserved the size and refused a deferred length. The upload's id is the row's, never the request's, so no path is built from what a person sent. |
| **Decision** | **Adopt**, exact. |

### `sharp` — `0.35.5` (exact)

| Aspect | Finding |
|--------|---------|
| **Purpose** | An uploaded image's thumbnail and its preview copy with no metadata (Islestone module A31b; its decisions 458 and 459). |
| **Usage** | One file, `src/app-layer/usecases/pm/file-thumbnail.ts`, in the thumbnail job, which the worker runs. Loaded by a dynamic import, so no route holds it. |
| **Classification** | `dependencies` ✓: the worker runs it. It was in the image before, as an optional dependency of `next`, at the version the `overrides` block pins; declaring it adds no package. |
| **Licence** | Apache-2.0, as is its binding. The prebuilt `@img/sharp-libvips-*` library is LGPL-3.0-or-later, loaded as a shared library and not changed. |
| **Input** | A person's image, only after the malware check called it clean and its bytes say PNG, JPEG, GIF or WebP: an SVG never reaches it. An image above 100 million pixels is refused before it is decoded; an animation's first frame is read. A failure to read leaves the file without a preview. |
| **Decision** | **Adopt**, exact. The advisories against its libraries (libvips, librsvg) are answered by moving the pin and the override together. |

### `@uppy/core` — `6.3.2`, `@uppy/tus` — `6.0.1` (both exact)

| Aspect | Finding |
|--------|---------|
| **Purpose** | The browser's half of an upload: a queue of files and the tus client that sends them in chunks and resumes (Islestone module A31c; its decision 453). |
| **Usage** | One file, `src/components/pm/work-items/data/use-uploads.ts`, by a dynamic import the first time a person chooses a file (`tests/guards/pm-attachments-client-seam.test.ts`). Neither draws anything: no dashboard, drop zone or remote source is installed. |
| **Classification** | `dependencies` ✓: the page runs them. |
| **Licence** | MIT, as are `tus-js-client` 4.3.1, `@transloadit/prettier-bytes`, `p-queue`, `p-retry` and most of the rest of the 24 packages they bring; `js-base64` is BSD-3-Clause, `mime-match` and `custom-error-instance` ISC, `type-fest` MIT or CC0-1.0. `combine-errors` names no licence in its `package.json`; its tarball carries the MIT text. |
| **Input** | The file the person chose and this app's own answers. The endpoint is this app's; the client follows the `Location` it answers with. |
| **Decision** | **Adopt**, exact. |

### `pdfjs-dist` — `6.5.438` (exact)

| Aspect | Finding |
|--------|---------|
| **Purpose** | A PDF's preview: its first five pages drawn in the browser (Islestone module A31c; its decisions 459 and 461). |
| **Usage** | One file, `src/components/pm/work-items/attachments/PdfPages.tsx`, by a dynamic import when a person opens a PDF. Its worker is a committed copy of the package's own (`public/vendor/pdfjs/<version>/`, `npm run pdfjs:vendor`), held to it byte for byte by `tests/guards/pm-pdfjs-worker-vendored.test.ts`. |
| **Classification** | `dependencies` ✓: the page runs it. |
| **Licence** | Apache-2.0. Its optional `@napi-rs/canvas` (MIT) is for Node, which nothing here uses it in. |
| **Input** | A person's PDF, only after the malware check called it clean, parsed in the reader's browser and never on the server. This version has no `eval` path; no annotation layer is drawn, so no script, form or link of the document works. The page's policy admits nothing new for it. |
| **Size** | About 38 MB in `node_modules`, and 66 MB for the optional canvas's two Linux builds. The production image carries `node_modules`, so it grows by that. The browser loads about 475 KB of library and 1.3 MB of worker, once, and only for a preview. |
| **Decision** | **Adopt**, exact. |

### Summary — 2026-12-22, files

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `file-type` | `dependencies` ✓ | `22.3.0` exact | Adopt; parses untrusted input |
| `@tus/server` | `dependencies` ✓ | `2.4.7` exact | Adopt; parses untrusted input |
| `@tus/file-store` | `dependencies` ✓ | `2.1.2` exact | Adopt |
| `sharp` | `dependencies` ✓ | `0.35.5` exact | Adopt; parses untrusted input |
| `@uppy/core` | `dependencies` ✓ | `6.3.2` exact | Adopt |
| `@uppy/tus` | `dependencies` ✓ | `6.0.1` exact | Adopt |
| `pdfjs-dist` | `dependencies` ✓ | `6.5.438` exact | Adopt; parses untrusted input, in the browser alone |

## Review — 2026-12-24 — the PM timeline's chart moves to 2.8.5 (#6753)

Dependabot's production group (#6753) moved `@svar-ui/react-gantt` from 2.8.3
to 2.8.5 and stopped at `npm ci`: the grid's patch names
`@svar-ui/react-grid` 2.7.7, and 2.8.5 brings 2.7.9. This is the reading the
2026-12-22 review asks for before such a move.

### `@svar-ui/react-gantt` — `2.8.5` (exact)

**1. Where is it used?** The same one file,
`src/components/pm/work-items/timeline/svar-adapter.tsx`, loaded through
`import()`. No source edit: the adapter's columns (a string `header`, a
`template`), its `init(api)` and the props on the guard's allowlist are
accepted by 2.8.5's types. The package's own changes from 2.8.3 are a
column's `cell` and `header` types, a narrowed API object handed to some
inner callbacks, and the `Material` theme leaving the type declarations; the
adapter uses none of them and gives the theme as `Willow`.

**2. Is it classified correctly?** `dependencies`, unchanged.

**3. The licence, read again.** Every `@svar-ui` package the lockfile holds
declares `MIT`, and each installed `license.txt` is the MIT text with no PRO,
trial or commercial clause; react-gantt's is byte for byte 2.8.3's. No PRO,
trial or `wx-` name entered the tree. The packages that moved:

| Package | From | To |
|---------|------|----|
| `@svar-ui/react-gantt` | 2.8.3 | 2.8.5 |
| `@svar-ui/react-grid` | 2.7.7 | 2.7.9 |
| `@svar-ui/grid-store`, `grid-locales`, `grid-data-provider` | 2.7.6 | 2.7.7 |
| `@svar-ui/gantt-store`, `gantt-locales`, `gantt-data-provider` | 2.8.3 | 2.8.4 |
| `@svar-ui/react-core`, `react-menu`, `react-filter`, `react-toolbar`, `react-comments`, `react-tasklist` | 2.6.2 | 2.6.4 |
| `@svar-ui/core-locales`, `filter-locales`, `filter-store`, `comments-locales`, `tasklist-locales` | 2.6.2 | 2.6.3 |
| `@svar-ui/react-editor` | 2.7.1 | 2.7.4 |
| `@svar-ui/editor-locales` | 2.7.0 | 2.7.2 |
| `@svar-ui/lib-react` | 1.3.0 | 1.3.1 |

`lib-dom`, `lib-state` and `lib-data-provider` stay where they were. With
`lib-react` at 1.3.1 at the top, the two nested 1.3.1 copies under
`react-core` and `react-editor`, each with its own `lib-dom` 0.12.2, leave
the tree. `date-fns` stays at 3.6.0 in its three nested copies.
`pm-svar-core-only.test.ts` holds the new list.

**4. Exposure.** The CDN addresses in the packages are the ones the earlier
review names, and no more: `react-core` still carries the themes' fonts and
icon font on `cdn.svar.dev`, and `react-editor` its editor scripts on
`cdn.svar.dev` and `cdnjs.cloudflare.com`. `fonts={false}` and the refused
editor still hold them back. The grid's own changes are focus (its table no
longer takes `tabIndex`, and focus is not moved when it is already inside),
columns fixed to the right, the sort icon, and its cell editor reading the
store's state; none of them reaches the adapter.

**5. The patch is renewed.** `@svar-ui/react-grid` 2.7.9 fixes none of the
five lines the patch changes: rows are still numbered from 0 among those
drawn, `aria-rowcount` still counts the drawn rows, and a list whose rows open
and close is still a plain `grid` with no levels. So
`patches/@svar-ui+react-grid+2.7.7.patch` is replaced by
`patches/@svar-ui+react-grid+2.7.9.patch`, made with `patch-package` from
the same five edits on 2.7.9's `dist/index.es.js`. Rendered through the
adapter in jsdom, the unpatched 2.7.9 grid numbers four rows 0 to 3 and calls
a list with a child row a `grid`; patched, the rows are 1 to 4 and that list
is a `treegrid` whose child row is at level 2.

**6. Decision.** Adopt `2.8.5`, exact. 2.8.6 was published 2026-12-22; it is
a separate reading when it is taken.

### Summary — 2026-12-24

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `@svar-ui/react-gantt` | `dependencies` ✓ | `2.8.5` exact | Adopt; licence read again, grid patch renewed for react-grid 2.7.9 |

`npm audit --omit=dev --audit-level=moderate` reports 0 findings after the
install, and `npm run license:check` passes.

## Review — 2026-12-29 — the production group of 2026-12-28 (#6897)

Dependabot's production group moved 72 packages and stopped at `npm ci`: the
grid's patch names `@svar-ui/react-grid` 2.7.9, and `@svar-ui/react-gantt`
2.8.6 brings 2.7.10. Fourteen packages this document pins exactly, or reads on
every move, are in the group. Each was read as a difference between the two
installed versions.

### `@svar-ui/react-gantt` — `2.8.6` (exact)

**1. Where is it used?** The same one file,
`src/components/pm/work-items/timeline/svar-adapter.tsx`, with no source edit.

**2. Is it classified correctly?** `dependencies`, unchanged.

**3. The licence, read again.** Every `@svar-ui` package the lockfile holds
declares `MIT` in its `package.json`. Every `license.txt` is byte for byte the
one of the version before it, with no PRO, trial or commercial clause; the ten
packages that ship none (`comments-locales`, `core-locales`, `filter-locales`,
`grid-locales`, `tasklist-locales`, `grid-data-provider`, `lib-data-provider`,
`lib-dom`, `lib-react`, `lib-state`) shipped none before. No PRO, trial or
`wx-` name entered the tree. The packages that moved:

| Package | From | To |
|---------|------|----|
| `@svar-ui/react-gantt` | 2.8.5 | 2.8.6 |
| `@svar-ui/react-grid` | 2.7.9 | 2.7.10 |
| `@svar-ui/gantt-store`, `gantt-locales`, `gantt-data-provider` | 2.8.4 | 2.8.5 |
| `@svar-ui/grid-store`, `grid-locales`, `grid-data-provider` | 2.7.7 | 2.7.8 |

The others stay where they were. `pm-svar-core-only.test.ts` holds the
new list.

**4. Exposure.** The packages name the same hosts, the same number of times, as
before: `cdn.svar.dev` and `cdnjs.cloudflare.com` stay behind `fonts={false}`
and the refused editor. The gantt's own changes are in its editor (read-only
links, resources and segments, the toolbar, a checkbox's value), in the dates
of its conflict panel and tooltip, and in the store: adding days keeps midnight
across a clock change, and a milestone counts as an end on a working calendar.
The grid's are the column resize grip, an editor that closes when its cell goes
away, and a scrollbar measured on a fractional screen. The adapter draws dates
it is given, moves none through the store, and uses no editor, so none reaches
it.

**5. The patch is renewed.** 2.7.10 fixes none of the five lines the patch
changes, so `patches/@svar-ui+react-grid+2.7.9.patch` is replaced by
`patches/@svar-ui+react-grid+2.7.10.patch`, made with `patch-package` from the
same five edits on 2.7.10's `dist/index.es.js`. `tests/rendered/pm-timeline.test.tsx`
now holds what the patch is for: through the adapter the list's rows are
numbered from 1, and a list with sub-items is a `treegrid` whose sub-item is at
level 2. Without the patch that test fails: the rows start at 0 and the list is
a plain `grid`.

**6. Decision.** Adopt `2.8.6`, exact.

### `@anthropic-ai/sdk` — `1.25.0` (exact)

Read from 1.17.0. It still speaks `anthropic-version: 2026-10-21` and has the
same three dependencies. The client reads no new `ANTHROPIC_*` variable.
pi-ai's nested `0.129.0` copy is unchanged.

Two things are new for us. A Messages body can carry `resumption`, by which
Anthropic keeps part of a turn and continues it from a token. That is state
held at Anthropic, as a `thread` is, so the client's middleware refuses it
(`REFUSED_BODY_MEMBERS` in `tool-runner/client.ts`). Nothing here sends it, and
the SDK sends it only when asked to. A stream that receives nothing for five
minutes now ends with an error; Node's own `fetch` already ended it at the same
five minutes, and the Managed Agents engine reopens a dropped stream.

### `@earendil-works/pi-ai` — `1.12.0` (exact)

Read from 1.8.0. The same exports, the same import sites, no source edit. Its
two first-party dependencies, `pi-telemetry` and `pi-schema`, move with it, and
its `openai`, `@google/genai` and `@anthropic-ai/sdk` stay. One copy serves this
code and `@flue/runtime` 2.3.1. A stop reason for an answer that breaks its
schema is new; no agent run here asks for a schema. 1.12.0, which Dependabot
took when it rebased the group, was read from 1.11.0: model lists of other
providers, a sign-in message, the order in which providers are listed, and no
change to the Anthropic and OpenAI-compatible modules this code imports or to
their model lists.

### `@tus/server` — `2.4.11`, `@tus/file-store` — `2.1.4` (both exact)

Read from 2.4.7 and 2.1.2. **The server now obeys `X-HTTP-Method-Override`**,
which the protocol allows. The upload routes decide by the request's own method,
so a `HEAD` or `PATCH` on one's own upload could have dropped its staged bytes
as a `DELETE` and kept their reservation, or read finished ones back unchecked
as a `GET`. `src/lib/pm/files/tus.ts` refuses a request that carries the header
before tus reads it, and a start that carries it reserves nothing
(`tests/integration/pm-files.test.ts`). The licences are unchanged. 2.4.11,
read from 2.4.9, still obeys the header in the same place: a request aborted
before tus sees it ends at once, a finished upload no longer names an expiry,
a store's `remove` is told when finished uploads may not be deleted (the file
store ignores it, and the server checks before), and an error that carries no
status no longer sends its message to the client.

### `write-excel-file` — `4.1.23` (exact)

Read from 4.1.1. **It is no longer one package with one dependency.** Its Node
entry now writes the archive through `archiver-node` 9.0.1 (MIT), which brings
42 more, among them `tar-stream`, `readable-stream` and `minimatch`. Their
licences are MIT, Apache-2.0, BSD-3-Clause and BlueOak-1.0.0, and none has an
install script. It stays server only, in one file. A formula is now
made of a cell's `formula` member and no longer of `type: 'Formula'`; the export
passes neither. The package also escapes a text that looks like one of the
format's own `_x0041_` escapes, which it wrote as another character before.
A workbook of 50,000 rows takes about a quarter less time and memory than with
4.1.1 on one machine, and the file is about 30 % larger. Four of the packages
(`is-stream`, `zip-stream`, `compress-commons`, `crc32-stream`) are ESM only:
Node 24 loads them by `require(esm)`, and Jest through
`ESM_TRANSFORM_ALLOW_LIST`. The archive tree also brings, through `tar-stream`
3.3.0 under `archiver-node`, `bare-fs`, `bare-buffer`, `bare-url` and
`bare-path`, which carry 52 prebuilt native libraries for the Bare runtime
(about 6.2 MB), and Node never loads them: `tar-stream` picks Node's own `fs`
through its imports map, and the workbook export, which writes through
`archiver-node/zip`, never loads `tar-stream`; none has an install script.

### `@hocuspocus/server` and `@hocuspocus/provider` — `4.11.0` (exact)

Read from 4.9.0. They move together, as the protocol asks; what they bring
moves in minor versions, all MIT. The limits in front of the parser are ours and
did not move. `tests/integration/pm-collab-server.test.ts` holds a refused
token, the rates and the closes.

### `@tiptap/y-tiptap` — `3.3.3`, the page's five extensions — `3.35.3` (all exact)

Read from 3.3.1 and 3.35.1. A column width that is not a number is dropped from
a pasted table, a toggle keeps its attributes when it is made from a selection,
and a link's title is escaped. Reading a snapshot no longer changes the document
it reads.

### `file-type` — `22.4.0`, `sharp` — `0.35.6`, `@uppy/core` — `6.5.0`, `@uppy/tus` — `6.0.3` (all exact)

`file-type` (from 22.3.0) knows more types and reads `strtok3` 10.10. It still
gets at most 4,100 bytes. `sharp` (from 0.35.5) changes its types and its
prebuilt libraries only: libvips 8.18.8. The `overrides` entry moves with it.
`@uppy/core` (from 6.3.2) drops `namespace-emitter` for an emitter of its own;
`@uppy/tus` moves in patches.

### `next` — `16.5.3` (exact)

Read from 16.5.0, because a patch of ours stands on it. The files the patch
changes are the same in both, so the patch is the same text under a new name
(see "`next` is patched"). `tests/guardrails/next-build-memory.test.ts` fails on
16.5.3 without it. What else changed is hardening: the image optimiser (switched
off here), a repeated query key in a middleware matcher, and a server action's
redirect, which is followed only on its own origin.

### `jose` — `^6.3.1`, `js-yaml` — `^5.6.1`, `valibot` — `^1.6.0`

Minor moves within the major each was adopted at, with no dependency of their
own. No source edit.

### Summary — 2026-12-29

| Package | Classification | Version | Decision |
|---------|----------------|---------|----------|
| `@svar-ui/react-gantt` | `dependencies` ✓ | `2.8.6` exact | Adopt; licence read again, grid patch renewed for react-grid 2.7.10 |
| `@anthropic-ai/sdk` | `dependencies` ✓ | `1.25.0` exact | Adopt; same API version; `resumption` refused |
| `@earendil-works/pi-ai` | `dependencies` ✓ | `1.12.0` exact | Adopt |
| `@tus/server` | `dependencies` ✓ | `2.4.11` exact | Adopt; the method override is refused before it |
| `@tus/file-store` | `dependencies` ✓ | `2.1.4` exact | Adopt |
| `write-excel-file` | `dependencies` ✓ | `4.1.23` exact | Adopt; brings `archiver-node` |
| `@hocuspocus/server`, `@hocuspocus/provider` | `dependencies` ✓ | `4.11.0` exact | Adopt |
| `@tiptap/y-tiptap` | `dependencies` ✓ | `3.3.3` exact | Adopt |
| `@tiptap/extension-table`, `-details`, `-table-of-contents`, `-collaboration`, `-collaboration-caret` | `dependencies` ✓ | `3.35.3` exact | Adopt |
| `file-type` | `dependencies` ✓ | `22.4.0` exact | Adopt |
| `sharp` | `dependencies` ✓ | `0.35.6` exact | Adopt |
| `@uppy/core`, `@uppy/tus` | `dependencies` ✓ | `6.5.0`, `6.0.3` exact | Adopt |

`npm audit --omit=dev --audit-level=moderate` reports 0 findings after the
install, and `npm run license:check` passes.

## `@prisma/client` is patched — 2026-12-27

`patches/@prisma+client+7.10.1.patch` changes two places of
`runtime/client.js`: Prisma's table of query arguments stays packed, where the
published runtime unpacks it into about 400 MB of objects per client on this
schema. The queries, their plans and their results are the same: all 1,598,089
entries were read both ways and compared
([note](./implementation-notes/2026-12-27-prisma-memory.md)).

`patch-package` stops the install when the patch no longer applies, which every
Prisma update can bring about. Then read the two places again in the new version,
and renew the patch or drop it if Prisma has solved it: with the patch gone,
`tests/guardrails/prisma-client-memory.test.ts` says whether it has.

## `next` is patched — 2026-12-28

`patches/next+16.5.3.patch` changes seven files of Next's build, none of which runs
in production, and one of its server, which does.

**The build**: `build/compiler.js`, `build/entries.js`, the app loader and four
webpack plugins. As published, a production build of this product held 8.0 GB of an
8 GB heap. The patch lets a finished compilation go, shares what was copied for every
page, and minifies sixteen chunks at a time instead of reading out all of them. What
is built is the same (`docs/implementation-notes/2026-12-28-build-memory.md`).

Three of the files were added on 2027-01-02, for two things that took the square of
the product's size (`docs/implementation-notes/2027-01-02-build-time.md`):
`entries.js` put the path of every route into the request of each of 2,500 entries,
more than 2 GB of copies, and `flight-client-entry-plugin.js` walked everything below
each of them, four minutes of every build. An entry now names the few paths the app
loader asks it for, and the walk passes by what leads to no client component, style
sheet or server action.

`tests/guardrails/next-build-memory.test.ts` runs the patched code and fails
without the patch. An update of Next stops at `npm ci` when the patch no longer
fits. Then run that test on the new version without it: drop the parts that pass,
and renew the others. It was made on 16.5.0 and renewed on 2026-12-29 for 16.5.3,
where every part is still needed.

**The server** (2026-12-31): `server/lib/router-utils/resolve-routes.js`, which finds
the page or route of an address. As published it tries the pattern of every dynamic
route in turn. This product has 2,271, and a request of the project module tried about
1,500: a quarter of the time of a small one, on the one thread that serves everybody.
The patch asks a tree of the routes, by the parts of their addresses, which of them
can fit, and tries those alone, three at most, in the order they had. In development
every route is tried, as before. `tests/guardrails/next-route-lookup.test.ts` runs the
patched code over every route of the product and compares it with trying them all. It
fails without the patch: if a new version of Next passes it unpatched, drop the part.

## `@visx/text` is patched — 2026-12-28

`patches/@visx+text+4.0.0.patch` changes one line of `hooks/useText.js`, in both
builds of the package: where the first line of a chart label starts. The package
wrote a CSS `calc()` over two lengths and had `reduce-css-calc` 1.3 work it out,
which brings `math-expression-evaluator`, 25 KB in every page with a chart. That
calculator has a method called `eval`, so the signed-in nightly security scan
names the script (rule 10110, "Dangerous JS Functions"). It is no JavaScript
`eval`, but accepting the rule would hide a real one. The patch does the sum
itself; two lengths in different units stay a `calc()`. For 162 combinations of
anchor, line count, line height and capital height it answers what the
calculator answered, and `tests/rendered/chart-text-first-line.test.tsx` holds
the ones the charts use.

4.0.0 is the newest release and still asks for the calculator. When a newer one
no longer does, drop the patch.

## Re-running this review

When auditing the next batch of dependencies, copy the per-package
table shape above. The structural ratchet
`tests/guards/dependency-risk-review.test.ts` keeps the packages
reviewed here pinned where this document says they are — if
a future change moves one of them to `devDependencies`, downgrades a
major, or drops it, the guard fails and points back here. Add new
audited packages to that guard's `REVIEWED` map in the same diff
that reviews them.
