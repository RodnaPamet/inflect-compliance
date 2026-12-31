# Mobile audit and the mobile E2E project

Two tools measure how the product renders on a phone, and both use ONE module
for every measurement: `scripts/mobile-audit/measure.ts`. A metric means the
same thing in a whole-product report and in a red CI run.

| Tool | What it covers | When it runs |
|---|---|---|
| The mobile E2E project (`--project=mobile`) | A fixed set of routes: one per shared primitive, plus the P0 pages | Every E2E run in CI, in the same `npx playwright test` invocation as the rest of the suite |
| The audit harness (`npm run mobile:audit`) | Every `src/app/**/page.tsx` route and eight open states | Nightly (`.github/workflows/mobile-audit.yml`), and on demand against a running app |

The audit that started this work, its findings and the plan to fix them are in
[the mobile audit and plan](mobile-roadmap.md).

## The metrics

Each metric is counted per element. A page FAILS a check when its count is
above zero. The definitions live in the docblock of `measure.ts`. In short:

| Metric | A page fails it when | What it ignores |
|---|---|---|
| `clipped` | Something interactive, or a run of text, extends past the screen edge and no ancestor scrolls sideways to reveal it. The app shell clips horizontal overflow instead of scrolling it, so this is the real overflow signal. | Text cut inside a smaller box (an ellipsis, a card's `overflow-hidden`). Anything inside a container that scrolls sideways. A closed off-canvas drawer that is still mounted. A focusable group container (see `tapUnder24`). |
| `overlayCoversControl` / `overlayCoversText` | With the page scrolled to its end, an element fixed in the lower half of the screen is the topmost thing over a control, or over text. | Fixed elements in the top half (the top bar), and sheets or backdrops that cover more than 40% of the screen. |
| `tapUnder24` / `tapUnder44` | An interactive element in the page body has a hit area under 24 / 44 px on its short side. A positioned `::before`/`::after` counts towards the hit area (`TOUCH_HIT_AREA_CLASS`). | The top bar. A link inside a sentence, laid out `inline`, `inline-flex` or `inline-block`: WCAG 2.5.8 exempts it. Other controls are exempt in a sentence only when `inline`. A focusable group container (`radiogroup`, `group`, `tablist`, `toolbar`, `menubar`): Radix gives the root `tabindex=0` for roving focus, and its items are measured instead. An element with `pointer-events: none`, such as a list card's selection circle, is not measured itself: the nearest ancestor that receives the tap is. The tldraw watermark (`.tl-watermark_SEE-LICENSE`): tldraw's licence fixes its size and behaviour, so a count nobody may lower is not reported. |
| `textUnder12` | Text renders under 12 px. | The environment badge in the top bar (`top-chrome-env-badge`), which shows only on localhost and staging. Every other small text counts, including the bell's count badge. |
| `inputUnder16` | A text field, select, textarea or editable region renders under 16 px, which makes iOS Safari zoom on focus. | Checkboxes, radios, ranges and other inputs that take no typed text. |
| `tabsNoCue` | A `role="tablist"` overflows and shows no cue: no `ScrollCueStrip` overflow marker, no fade mask, no visible scrollbar. | Tab bars that fit. |
| `buttonWraps` | A wrapping row of three or more buttons or links lays out on three or more lines. | A row whose children are not all buttons. A child counts as a button when it is one, or when it wraps exactly one button and is no bigger than it (a tooltip or permission wrapper). So a form row of labelled fields, and a navigation strip with a caption or a current-page marker, are not counted: they wrap by design. |
| `wideTables` | A `<table>` is wider than the screen. | Nothing. A table inside a sideways scroller still counts. |
| `englishLeaks` | English UI text on a Bulgarian page. `scripts/mobile-audit/leaks.ts` decides, from `messages/en.json` and `messages/bg.json`, English dates, and short hard-coded control labels. | Seeded data: it is never judged by the word heuristic, and record names (tenants, organisations, controls, a risk's free-text owner) are skipped. The shipped English **library**, which is content rather than interface text (owner decision, 2026-11-23): framework names and descriptions, requirement titles, categories and sections, ISO clause names, control and policy templates, and the seeded vendor questionnaires' sections, prompts and options (`libraryTexts` in `resolve.ts`). The exclusion is by exact value, so interface strings are still judged. A library value that is also a one-word English catalog message ("High", "Planning") is still counted, because a one-word label is more likely to be the product's own. A questionnaire's answer options on a page that shows their question: a tenant's "Yes / Partial / Other" is its content there, and still judged anywhere else (`questionOptions` in `resolve.ts`, `pageDataNames` in `leaks.ts`). A capitalised product name given as an example in a parenthesised aside of a Bulgarian sentence ("(Teams, Signal)"). Text the server wrote INTO A RECORD in the workspace's own default language (`Tenant.defaultLocale`): a NIS2 gap task title, a task-assigned e-mail, a calendar event. These are the `workspaceText.*` messages rendered in that locale (`workspaceLocale` in `resolve.ts`, `buildWorkspaceTextMatcher` in `leaks.ts`). A task is an editable record and is never re-worded on read (owner decision, 2026-11-24, #5868), so the English title of a task in an English-default workspace is the record's correct text and not an interface leak — while in a Bulgarian-default workspace that same English title is still counted, which is the case where the record really was written in the wrong language (#5972). Two things stay judged: a template whose literal text identifies no particular message (`"{type}: {name}"` would match any "X: Y" shown), and a value that is also a message under some other key ("Evidence review" is a calendar event type here and may be an interface label there). Only the text the record carries is removed, so a Bulgarian sentence holding both a record and a real leak is still reported. Every string on a page served in the WORKSPACE's default language rather than the reader's: today that is the shared audit pack, `/audit/shared/[token]`, which is shown in its workspace's language because its reader is outside the workspace and the product knows no language of theirs (owner decision, 2026-11-28, #5996). Its catalogue is judged in that locale, over the page's own `SHARED_PACK_MESSAGE_PATHS` (`buildRouteCatalogueMatcher` in `leaks.ts`, selected per route in `run.ts`). This matcher is exhaustive where the record matcher above is conservative — no minimum length, no uniqueness test, and generic namespaces included — because it applies to ONE route whose whole catalogue is known, not to every page. The locale is still the workspace's own, so a Bulgarian-default workspace whose pack came out in English is still reported (#6010). A TECHNICAL IDENTIFIER is one run, not a word list: a dot or underscore BETWEEN two alphanumerics is part of the Latin run, so `calendar.events`, `offline_access`, `User.Read` and `Application.ReadWrite.OwnedBy` are judged whole rather than by their parts (#5993 — `/privacy` names an OAuth scope, and the `events` half of it is also an English interface label). Only between alphanumerics, so sentence punctuation still ends a run and "Обратно към Agents." is still reported. The same extractor builds the product names the Bulgarian catalogue keeps, so those are now whole too (`SCIM 2.0` rather than `SCIM 2`). The tldraw watermark's label. |
| `docScrollsSideways` | The document itself scrolls horizontally. | Nothing. |
| `consoleErrors` | The page logged a console error (audit only; never ratcheted). | The benign messages listed in `run.ts`. |

`tests/e2e/mobile-measure.spec.ts` proves each metric against the defect it
names: every case renders a small page WITH the defect and the same page with
the defect fixed, and measures both.

## The mobile E2E project

`playwright.config.ts` defines a `mobile` project with the iPhone 14 profile
(touch, so `pointer: coarse` matches) on Chromium. It runs these specs, among others for single features (`mobile-bulk-apply`, `mobile-keyboard`, `mobile-safe-area`, `mobile-template-install`):

- `mobile-layout.spec.ts` loads the routes in `SEED_ROUTES` (in
  `tests/e2e/mobile-ratchet.ts`) against the shared seeded tenant, read-only.
  Some entries open a state first: the user menu, the navigation drawer, the
  command palette, the assistant sheet, the create sheet, and a ticked card
  with the selection toolbar.
- `mobile-layout-records.spec.ts` covers the P0 pages whose records the seed
  lacks (a test plan, a business impact analysis). It creates them through the
  API in an isolated tenant.
- `mobile-audit-requests.spec.ts` covers the evidence-request screens of an
  audit firm and its client: the auditors' list, form, request page and import,
  the client's list and request page, and the firm's settings. It opens a
  client workspace of its own under the seeded firm, fills it through the API
  with long titles and an unbroken file name. It then opens each tab of the
  request page on both sides, My Day, and the menus and dialogs its docblock
  lists. Its routes and baseline are `AUDIT_REQUEST_ROUTES` and
  `AUDIT_REQUESTS_BASELINE` in `mobile-ratchet.ts`.
- `mobile-measure.spec.ts` holds the metric proofs described above.
- `mobile-journeys.spec.ts` and `mobile-vendor-questionnaire.spec.ts` are the
  key phone journeys (below).

Each layout spec runs once per configuration: 390 px dark and 360 px light,
both in Bulgarian. That covers both widths, both themes and the longer
language. Every route is held to two kinds of check:

1. **Four zero-tolerance invariants.** Nothing interactive is clipped outside
   a scroll container, no field is under 16 px, no floating overlay covers a
   control at full scroll, and no overflowing tab bar lacks a cue. A route
   that still breaks one is listed in `KNOWN_DEFECTS` with the open issue that
   fixes it. The spec then asserts that the defect is still present, so the
   fix turns the assertion red until the entry is deleted in the same pull
   request.
2. **The ratchet.** For each configuration, the number of routes failing each
   ratcheted metric must EQUAL the baseline in `mobile-ratchet.ts`. If a count
   rises, a page regressed. If a count falls, a page was fixed, and the
   baseline must be lowered in the same diff. `DRIFT_ALLOWANCE` is 0, so no
   slack accumulates. The counts are routes failing a metric, not elements: a
   list page's element count moves with the seeded rows, and a ratchet with no
   allowance must not move on data. Every fixed route must load, so a page
   that stops rendering fails the run instead of lowering a count.

Run it locally against a built app: `npx playwright test --project=mobile`.
The ratchet's figures are written down only in `tests/e2e/mobile-ratchet.ts`.

### The key phone journeys

What a person must be able to do from a phone, end to end, in Bulgarian. Each
runs in its own isolated tenant and creates what it starts from through the
product's own API:

| Journey | Spec | Configuration |
|---|---|---|
| Sign in with MFA: password, then the authenticator's code | `mobile-journeys.spec.ts` | 360 light |
| Triage a task: assign it, comment, close it with a resolution | `mobile-journeys.spec.ts` | 390 dark |
| Approve an agent's proposal, sent by the agent over MCP | `mobile-journeys.spec.ts` | 390 dark |
| Stop an agent, after reading its runs | `mobile-journeys.spec.ts` | 360 light |
| Decide an access review | `mobile-journeys.spec.ts` | 360 light |
| Open a shared audit link, as an auditor with no session, and send a question back | `mobile-journeys.spec.ts` | 390 dark |
| Answer a vendor questionnaire through to a successful submit | `mobile-vendor-questionnaire.spec.ts` | both |

Every screen a journey passes through is held to the four zero-tolerance
invariants, to no text cut at the screen edge, and to no English on the
Bulgarian page (`holdScreen` in `tests/e2e/mobile-journey-support.ts`). The
action each step exists to take is held to 44 px and to being on screen
(`expectThumbSized`). Each journey runs in one configuration rather than both:
together they cover both widths and both themes at half the time.

## The audit harness

It runs against a running app. The reference setup is the E2E build: `next
build` with `NEXT_TEST_MODE=1`, then `next start`, on a database seeded by
`prisma/seed.ts`.

```bash
DATABASE_URL=… npm run mobile:audit -- --base-url http://localhost:3006 --create-records
```

- **Routes** come from the file system (`routes.ts`), so a new page is in the
  next run without anybody listing it. Dynamic segments are filled from the
  database (`resolve.ts`, one resolver per dynamic route).
- **`--create-records`** first runs the fixture setup (`fixtures.ts`). It
  creates, through the product's API, the records the seed lacks: a vendor, an
  incident, a BIA, an AI system, evidence, a test plan and run, an access
  review, a registered agent, a workflow run, an A2A peer and its connection, a
  published trust center, a NIS2 gap assignment, an org initiative, an OPENED
    evidence request (a draft would leave its page uncaptured) and an audit
    workpaper. The workpaper is the one record not written directly: it has a
    single writer, the auditor agent through a procedure run, and no route a
    person may post to, so the fixture runs the product's own audit pilot
    (`POST /admin/agents/audit-pilot`) as the owner and then runs one of the
    procedure plans it sets up. It also
  mints the tokens the public pages open with: an audit share link, a tenant
  invite, an org invite and a vendor questionnaire link. The product stores
  only their hashes, so each run mints its own. A record is created only when
  the database has none, and each mint rotates or bounds what it writes, so a
  second run adds nothing that grows. It writes to the database, so use it
  only on a throwaway audit database. The summary's "Fixture setup" section
  lists what was created, minted and failed.
- **Not captured.** A route whose record still does not exist is listed under
  "Not captured" in the summary, with the reason. When the fixture that should
  have made it failed, the reason is `setup failed: <why>`. A page whose
  measurement throws twice (it navigated away under the measurement) is listed
  as `measurement failed: <why>` rather than stopping the run. Routes are never
  dropped silently.
- **Sign-in** works the way `tests/e2e` does: the tenant OWNER for tenant
  pages, the seeded org owner for org pages, and no session for public pages.
  The External auditor's namespace (`/t/[tenantSlug]/external-audit/**`)
  admits that role alone, so its pages are measured signed in as one: the
  setup registers a fixed auditor account, the owner invites it through the
  External auditors pane's route (Risks and Audit packs, view only), and it
  redeems the invitation in its own session. When it cannot sign in, its
  routes are listed as not captured with that reason.
  The Client's namespace (`/t/[tenantSlug]/client/**`) admits that role alone
  and exists only in an audit firm's client workspace, so its pages are
  measured in the seed's `acme-client` workspace, signed in as the seed's
  Client (`client@acme.com`). A Client always owes an MFA code, so the audit
  enrols an authenticator and answers the challenge through the app's own
  API once per run, and every configuration reuses that session. The setup's
  `Client request` fixture has the seed's partner, who owns `acme-client`,
  open one request there asked of the Client.
  The Islestone module's pages (`/t/[tenantSlug]/pm/**`,
  `/t/[tenantSlug]/admin/pm/**` and `/org/[orgSlug]/pm`) open only where the
  module is held, so they are measured in the seed's `acme-projects`
  workspace, signed in as its owner (`pm-owner@acme.com`). The seed gives that
  workspace its records only while `MODULE_PREVIEW_PM_TENANTS` names it, and
  the app opens it on the same condition: set it for both. The setup makes what
  the seed does not: a form for members with one request sent through it, a form
  anyone with its link opens (the app needs `PM_INTAKE_PUBLIC_FORMS=1`), a link
  that shows the project's dates to anyone (`PM_PUBLIC_LINKS=1`), a checklist
  record, a webhook that is off, an import (`PM_IMPORTS=1`) and the draft of a
  status report. A
  page of the module that answers 404 or sends the reader elsewhere is listed as
  not captured.
  The CRM, ERP and client-data pages (`business.ts`) are measured the same way,
  in four workspaces `business-seed.ts` makes after the ordinary seed:
  `acme-sales` (CRM), `acme-books` and `acme-people` (ERP) and `acme-stock`
  (datasets and inventory work, in an audit firm). Their records are made by the
  app's own usecases. `MODULE_PREVIEW_CRM_TENANTS=acme-sales` and
  `MODULE_PREVIEW_ERP_TENANTS=acme-books,acme-people` switch the modules on, for
  the seed and for the app.
- **Configurations** (`configs.ts`): 390 px dark Bulgarian, 390 px light
  English, and 360 px dark Bulgarian, all touch. `--configs` picks others.
- **Open states** (`states.ts`): the navigation drawer, user menu, command
  palette, assistant sheet, create modal, selection toolbar, an inspector sheet
  and the agent tab bar scrolled to its end.
- **Output** (`--out`, by default `tmp/mobile-audit/<timestamp>`, which git
  ignores): `metrics.json` with every page's counts and samples, `summary.md`
  with the pages failing each check per configuration plus the worst pages per
  check, and a screenshot per page.
- **`--routes <fragments>`** narrows the run to routes whose pattern contains
  one of the comma-separated fragments, for example `--routes risks,controls`.

### Nightly

`.github/workflows/mobile-audit.yml` runs the harness every night against the
E2E build on a freshly seeded database, with `--create-records`, in the three
default configurations. It publishes `summary.md`, `metrics.json`,
`comparison.md` and the screenshots as the `mobile-audit` artifact, and puts
the summary on the run's page.

It compares against the `metrics.json` of the previous SUCCESSFUL run on
`main`. Counts are compared over the routes both runs captured: a route
measured for the first time (a new page, or a detail page whose record the
setup now creates) is listed in `comparison.md` as newly measured, and is
compared from the next night on. When any count of failing pages rose, or a
route stopped rendering,
the run fails and opens an issue labelled `mobile-audit` (or comments on the
open one) quoting `comparison.md`: the counts that moved and, for each that
rose, the routes that fail now and did not before. A failed run is never a
reference, so a regression is reported every night until it is fixed. A run
that could not measure anything (the build, the app or the harness broke) gets
its own issue title: that is a broken observer, not a broken page. A count
that fell passes, and that night becomes the reference. It can also be started
by hand (`workflow_dispatch`).

### Checking the whole product in a pull request

The E2E project ratchets the fixed route set only. Measuring every route in CI
would add several minutes of browser time to every E2E run. To check a change
against the whole product, run the harness on `main` and on the branch, then
compare:

```bash
npm run mobile:audit -- --base-url … --out /tmp/main-audit       # on main
npm run mobile:audit -- --base-url … --compare /tmp/main-audit/metrics.json
```

`--compare` prints every count of failing pages that moved, and exits 1 if
any count rose or more routes went uncaptured.

## Real-device pass

> The owner decided on 2026-11-25 to close the mobile plan on the automated
> checks alone (#5899), so this pass is optional. It is kept for whoever wants
> to run it.

The harness and the E2E project run Chromium with a phone's viewport, touch
and user agent. They cannot see what only a real browser on a real phone does:
Safari's own zoom and toolbars, the home indicator, the on-screen keyboard
covering a field, a native picker, a share sheet, a slow network. Before
calling the product mobile-flawless (Phase 5 of
[the mobile plan](mobile-roadmap.md)), and after any change to the app
shell, run this pass on an iPhone in Safari and on an Android phone in Chrome.
Record the result, with the device, OS and browser versions, on the tracking
issue.

Use Bulgarian for one pass and English for the other, one in dark theme and
one in light. Use a workspace with data, and a second workspace you can share
an audit pack and a vendor questionnaire from.

1. **Sign in.** The fields do not zoom the page when tapped. With MFA
   required, the code field opens the number pad and offers the code from
   Messages (iOS) or the authenticator's autofill. Continue is reachable with
   the keyboard open.
2. **The shell.** The menu opens the navigation drawer and closes it with a
   tap outside and with the back gesture. The bell, search and assistant icons
   in the top bar each open their sheet, and nothing sits under the notch or
   the status bar. Rotate to landscape and back: nothing is cut off.
3. **A list and a detail page** (controls, then one control). Scroll the list
   to its end: the last row is not hidden behind a bottom bar or the home
   indicator. The detail tabs scroll sideways with a visible cue, and the
   active tab is in view.
4. **A form in a sheet** (create a task). The keyboard does not cover the
   field being typed in. Selects and date pickers open the phone's own picker
   or a sheet that fits. Save is reachable without closing the keyboard.
5. **Triage a task.** Assign it, comment, close it with a resolution.
6. **An agent.** Approve or reject a proposal from the queue. Stop an agent
   and resume it.
7. **An access review.** Record a decision on a row.
8. **The public pages, signed out.** Open a shared audit link and a vendor
   questionnaire from a message or mail app, as the recipient would. Answer
   the questionnaire, leave one required answer empty, and submit: the page
   scrolls to it. Answer it and submit: the confirmation shows.
9. **Text and touch.** Nothing is too small to read without zooming, no
   button is too small to hit with a thumb, nothing works only on hover, and
   no English appears on a Bulgarian page (library content such as control
   templates excepted).
10. **Downloads and uploads.** Upload evidence from the camera or the files
    app, and download an export: both complete, and the file opens.

Record each step as passed or failed. For a failure, note the page, the
device and a screenshot, and open an issue.

