# `eslint-rules/` — this repo's own ESLint rules

CLAUDE.md's guard policy says:

> If the rule is structural — a banned import, a required prop, a forbidden
> identifier, a naming convention — write an **ESLint rule** instead. An AST
> rule survives reformatting and renaming; a regex over source text does not.

Until this directory existed there was nowhere to put one, so the policy was
unfollowable and every structural rule landed as another `readFileSync` +
regex under `tests/guards/`. This is that somewhere.

## Layout

```
eslint-rules/
  index.js                          the plugin object, registered as `local`
  rules/<rule-name>.js              one rule per file
  __tests__/<rule-name>.test.ts     RuleTester, run by Jest's `node` project
  agentic-path.js                   a shared SCOPE, not a rule — see below
  module-boundaries.js              a shared SCOPE, not a rule — see below
```

`agentic-path.js` and `module-boundaries.js` are the two exceptions to "one
rule per file, nothing else". `agentic-path.js` holds the glob list that scopes
`no-raw-prompt-logging`, because both `eslint.config.mjs` and that rule's
companion guard need the same list and a path list copied into two places is a
scope that can disagree with itself. `module-boundaries.js` holds which module
a path belongs to, the seams and the app-layer grants: the rule of the same
name, the module guardrails in `tests/guardrails/module-*.test.ts` and
`scripts/check-legacy-access-widening.mjs` all read it. Put a shared scope here
rather than duplicating it; put a rule in `rules/`.

`eslint.config.mjs` imports `index.js`, registers it as the `local` plugin, and
turns each rule on by its `local/<rule-name>` id.

## Module format: CommonJS `.js`, and it is not a free choice

`package.json` declares no `"type"`, so a `.js` file here is CommonJS. All
three consumers can load it: `eslint.config.mjs` (ESM) imports it through
Node's CJS/ESM interop, Jest's CommonJS `node` project requires it, and
`eslint .` loads it the same way as the config.

Both alternatives were tried and both fail:

| Format | What happens |
| --- | --- |
| `.mjs` | TypeScript treats a `.mjs` file as ES-module format unconditionally and will not downlevel it to CommonJS. ts-jest hands Jest untransformed `export` syntax and every rule test dies with `SyntaxError: Unexpected token 'export'` — the rules become untestable, which defeats the point. |
| `.cjs` | `eslint.config.mjs` applies the `react-hooks/*` rules to all files, but `eslint-config-next` only registers the `react-hooks` plugin for its own scope, which excludes `.cjs`. The Lint job fails with "could not find plugin react-hooks". Same reason every build script under `scripts/` is `.js` or `.mjs`. |

## When a rule belongs here rather than in `tests/guards/`

Write an ESLint rule when the thing you are policing is **syntax**: a banned
call, a required prop, a forbidden identifier, a shape of expression. The AST
survives renaming, reformatting, comment edits and helper extraction; a regex
over source text survives none of those, and the failure mode is silent —
`tests/guards/detail-page-back-prop-ban.test.ts` needs a hand-rolled
`stripComments()` helper purely so a doc-block mentioning the banned prop does
not fail the build.

Keep it in `tests/guards/` when the assertion is about something ESLint cannot
see from inside one file: a registry that must stay in sync with a directory
listing, a count or budget across the tree, a Prisma schema invariant, a
cross-file coverage claim.

**Prefer a `no-restricted-syntax` selector in `eslint.config.mjs` over a rule
file** when one esquery selector says the whole thing — that is how the
clipboard and native-date-input bans are expressed today, with no rule file at
all. Reach for `rules/` when the check needs more than a selector: scope
resolution, cross-node reasoning inside the file, a computed message, options.

## Adding a rule

1. Write `rules/<name>.js`, exporting an ESLint `RuleModule`
   (`meta.type`, `meta.docs`, `meta.schema`, `meta.messages`, `create`).
2. Register it in `index.js`.
3. Add `__tests__/<name>.test.ts` using ESLint's `RuleTester`, with **both**
   `valid` and `invalid` arrays. An invalid-only suite passes against a rule
   that flags everything — every narrowing the rule performs needs a `valid`
   case that would go red if the narrowing broke.
   Call `ruleTester.run(...)` directly in the `describe` body, never inside an
   `it(...)`: ESLint 9's RuleTester emits its own `describe`/`it` per case and
   nesting it fails with "Tests cannot be nested".
4. Turn it on in `eslint.config.mjs`.
5. Run `npm run lint` over the whole repo before choosing a severity. If the
   rule flags existing code, that is a calibration signal — decide whether the
   flags are true positives (fix them, or land at `warn` with a plan) before
   landing at `error`.

## Rules

### `no-fail-open-teardown-filter`

Flags a `deleteMany` / `updateMany` inside an `afterAll` / `afterEach` hook
whose `where` filter reads a **bare `let`** (declared with no initializer),
unless the call sits inside an `if` / `&&` / ternary that tests the same
variable.

**Why.** Jest runs `afterAll` even when `beforeAll` threw, so a fixture id held
in a bare `let` is still `undefined` in teardown on every setup failure — and
Prisma DROPS an undefined filter value rather than rejecting it. Measured on
this repo's own client against the test database (see the note in
`tests/integration/db-helper.ts`):

```
user.count()                                        -> 306   (every row)
user.count({ where: { id: undefined } })            -> 306   (every row)
user.count({ where: { id: 'no-such-id' } })         ->   0
user.count({ where: { id: { in: [undefined] } } })  -> throws
```

So the unguarded teardown is `DELETE FROM "User"` with no predicate against a
database every other suite in the run is sharing. It does not throw — it
SUCCEEDS, so the surrounding `try { … } catch` is no protection and the run
stays green. It fails OPEN, the opposite of the intuition that an undefined
filter matches nothing. Fourteen sites were fixed by hand across #2113 and
#2114 with nothing stopping the sixteenth.

**What it cannot see.** Whether a variable is assigned on every path reaching
the `deleteMany` is a data-flow fact, and this rule does no data-flow analysis
at all. It matches a syntactic shape:

- It does not know whether `beforeAll` can actually throw, so it flags
  teardowns that are fine in practice.
- It does not track assignments — `let id; id = 'x';` at module scope is still
  a bare `let` to it.
- It recognises exactly one guard shape: the call in the truthy branch of an
  `if` / ternary that tests the same variable, or on the right of an `&&` that
  tests it. **An early return (`if (!id) return;`) is a correct guard and the
  rule flags it anyway**, because recognising it needs statement-order
  reasoning the rule deliberately does not do.
- It only inspects `Identifier` filter values. `where: { id: fixture.id }` and
  `where: { id: getId() }` are invisible to it, so a green rule is **not** a
  proof that a teardown is safe.

Those biases point the same way on purpose — flag something fine rather than
stay quiet about something that is not, because a false positive costs one
`if (…)` and a false negative costs a table in a shared database.

But **"the rule fails CLOSED" is not true as an absolute**, and the first
version of this file said it was. Three shapes were measured failing OPEN and
have since been fixed: a negated guard (`if (!x) { … }`, strictly *worse* than
no guard, since the delete then runs exactly when the filter is undefined), an
`AND` / `NOT` combinator array, and `where: <bare let>`. The two bullets above
are what remains open. A green rule proves this one syntactic shape is absent —
not that the teardown is safe.

**One shape it deliberately leaves alone, and the line is narrower than it
looks.** `where: { id: { in: [a, b] } }` — an array literal of SCALARS — is
already safe, because Prisma validates array members and throws on an undefined
element. An array literal of OBJECTS is not: `{ AND: [{ id: undefined }] }`
matched every row of 331 when measured, so combinator arrays are recursed into
and flagged. `where: { id: { in: ids } }`, where the
identifier stands for the whole array, is **not** safe and IS flagged: an
undefined array is dropped exactly like a bare scalar. There is no live
instance of that in the repo; #2114 wrote the trap down precisely because
spot-checking the two safe `in` shapes leads to the wrong conclusion that
wrapping in `in` is the protection.

**The fix**, and the idiom already on main:

```ts
afterAll(async () => {
    if (tenantA) {
        await prisma.risk.deleteMany({ where: { tenantId: tenantA } });
    }
});
```

### `no-router-push-in-row-click`

Flags a `router.push` / `router.replace` anywhere inside the handler assigned to
a row-ACTIVATION prop (`onRowClick`, `onRowDoubleClick`) — written inline, passed
by name and resolved through scope, wrapped in `useCallback`, or chosen by a
ternary. The remedy is `useGuardedPush()` from `@/lib/nav/use-guarded-push`.

**Why.** Under hydration load a cold row click issues its RSC request, gets a
200, loads the destination's page chunk 149-339 ms later — so the payload
decoded — and the client router then silently does nothing (#3099, upstream
[vercel/next.js#99651](https://github.com/vercel/next.js/issues/99651), closed
for want of a minimal reproduction). Measured on three independent captures:
zero requests started more than 1000 ms after the click, zero `console.error`,
no document navigation, and the URL unchanged — which is mechanical proof the
React transition never committed, since `HistoryUpdater` is keyed on the router
state. The row is dead until the user clicks again, and **nothing records it**:
the defect's only trace in this repo's history is an E2E flake. The hook samples
`location.pathname` at click time, re-issues the push once if the pathname has
not moved and the target differs from it, and beacons a counter.

**Why not a choke point.** `onRowClick` is typed `(row, e) => void` and
`DataTable` cannot tell a navigation from a sheet-opener or a selection toggle —
several live call sites are exactly those. So there is nothing to put the fix
behind, and this rule is the obligation instead.

**Why not a `tests/guards/` regex.** Eleven of the eighteen migrated call sites
pass their handler BY NAME (`onRowClick={handleAssetRowClick}`); a source regex
cannot follow that, and would also be satisfied by a doc comment. The rule
resolves the identifier through scope — and that resolution is where it was
wrong first: capturing the scope at `Program:exit` instead of at the assignment
made it report a hole for every named handler, i.e. green and blind. The
companion guard's unanalysable SET is what catches that, and it was proved by
mutation.

**What it cannot see.** No data-flow analysis. A handler imported from another
module, taken as a prop, or produced by a helper call is opaque. Those positions
are COUNTED: `{ reportUnanalysable: true }` reports each under its own
messageId, `{ reportRowClicks: true }` reports the denominator, and
`tests/guards/row-click-navigation-uses-the-guarded-push.test.ts` holds the exact
hole set plus floors on the swept population and the recognised handlers — "zero
violations" and "zero handlers found" are otherwise the same output. Both census
options are OFF in `eslint.config.mjs`.

`onRowAuxClick` is deliberately out of scope: a middle click opens a new tab
through `window.open` or an `<a target>` and never enters the client router.

`allowRawPush` is the written exemption list, and it is **empty** — all eighteen
call sites went through the hook. Adding an entry means saying why that call site
cannot tolerate an idempotent retry to the href the user just asked for.

### `no-raw-prompt-logging`

Flags a logging or audit call **on the agentic path** whose argument names raw
content — `prompt`, `messages`, `payloadJson`, `contextJson`, `args` — rather
than a digest, an id or a count. Scoped by `agentic-path.js` from
`eslint.config.mjs`, not from inside the rule.

**Why.** `src/app-layer/ai/decision-log/index.ts` keeps exactly this discipline
for the AI-FEATURE path and states it in a comment: the row holds "a DIGEST of
the sanitised input (never the raw prompt/PII)". A comment binds one module. The
agentic path — the MCP server, the workflow engine, the propose-not-commit queue
— had no equivalent, and it is where the content arrives from a principal nobody
vetted. `AgentProposal.payloadJson` and `WorkflowRun.contextJson` are ENCRYPTED
at rest for that reason; `AuditLog.detailsJson` is plaintext, hash-chained and
never deleted. One `detailsJson: { prompt }` moves the content from the first
store to the second, and nothing can take it back out.

**What it cannot see.** No data-flow analysis at all — it is a name check at a
syntactic position. A prompt renamed on the way in (`const detail = prompt`), a
helper that builds the field bag, and an object spread are all opaque to it.

Those are not swept under the rug, but read the shape of the promise carefully,
because a weaker version of this paragraph was false for a while. Each opaque
position is COUNTED: `{ reportUnanalysable: true }` reports it under its own
messageId, and `tests/guards/no-raw-prompt-logging.test.ts` holds two caps — the
exact set of `file — kind` pairs, and a per-sink-call ceiling. Two caps because
the first alone is a multiset that only looks like a set while the counts are
one: one MORE opaque identifier in an already-listed file does not move it, and
the per-sink ceiling is what sees that. `{ reportSinks: true }` reports the sink
calls it recognised, so the same guard floors the denominator — "zero
violations" and "zero sinks found" are otherwise the same output.

Three things stay genuinely silent, and they are named in the rule's own header
rather than implied away: a rename through a property (`{ d: ctx.detail }`), a
bare identifier below the field-bag index (`logger.info(detail)`), and the
`message` / `summary` vocabulary gap.

`message` (singular) is deliberately not content vocabulary: `err.message` is at
nearly every sink in the repo, while `messages` is the LLM transcript. A prompt
in a variable called `message` is invisible.

**Two census options, both OFF in `eslint.config.mjs`.** They report facts, not
findings; only the guard turns them on.

### `no-brand-focus-indicator`

Flags a class in the shared UI (`src/components/ui`, `src/components/layout`,
`packages/ui/src`) that draws a FOCUS indicator — a `focus:` /
`focus-visible:` / `focus-within:` ring, shadow, outline or border, also
under `group-` / `peer-` and stacked variants — from a brand token: the named
palette (`ring-brand-default`) or an arbitrary value reading `--brand-*`
(`ring-[var(--brand-default)]/40`, the Button's
`shadow-[…,0_0_0_4px_var(--brand-default)]`). The remedy is the accent:
`--accent-default`, or `--accent-emphasis` where the deeper stop was meant.

**Why.** `src/styles/tokens.css` aliases both accent tokens to the brand, so
in this product the two render identically and a brand-coloured focus class
looks right. The difference is for a host that vendors this UI and points
with another colour than it fills with: playerz.bg fills with purple and
focuses in yellow. A focus utility that names the brand can only be recoloured
by recolouring every brand fill with it, so one such class gives that host one
control whose focus ring is the wrong colour — and no screenshot of this repo
would ever show it, because here the values are equal.

**What it does not flag.** A brand ring with no focus variant (a selected
card, a KPI glow): that is brand decoration, which a host recolours with its
brand on purpose. A focus utility that is not an indicator
(`focus-visible:bg-…`). The ring tokens a host already controls (`--ring`,
`ring-ring`, `--focus-ring`, `--ctrl-edge-focus`). App code outside the shared
directories, where Inflect's accent IS its brand.

**What it cannot see.** A class assembled from fragments at run time
(`'focus-visible:ring-' + tone`) and CSS outside JS and TS (`globals.css`).
The shared UI has neither today, so a green run proves the visible shape is
absent — not that every focus ring in the tree is accent-coloured.

### `no-translucent-focus-indicator`

Same scope and the same class reading as `no-brand-focus-indicator`. Flags a
focus indicator whose colour carries an opacity modifier: `/40`, `/[0.4]`, on
a named colour or an arbitrary value (`ring-[var(--accent-default)]/40`,
`ring-border-error/50`). The remedy is a solid colour from a token.

**Why.** WCAG 1.4.11 asks 3:1 of a focus indicator against what is next to it,
and a translucent ring has no ratio of its own: it blends with the card, the
page or the theme it lands on. The row rings in `table.tsx`,
`virtual-table-body.tsx` and `data-table-cards.tsx` were the accent at `/40`.
They measured about 1.7:1 on Inflect's light card, about 2.2:1 on its dark one
and 2.8:1 on playerz.bg's. The solid accent clears 3:1 in every one of those
themes (4.18:1, 7.26:1, 12.02:1). The colour of a focus indicator belongs to a
token, which is measured. A modifier written at the call site opts out of that
measurement.

**What it cannot see.** Alpha inside a value (`rgb(… / 0.2)`, or a token whose
value is itself translucent). Those are value decisions, and a contrast test
has to read the value to judge them.

### `regex-within-ts-target`

Every `.ts` / `.tsx` file `tsc` checks, at the target it checks them against.
Both come from `tsconfig.json` itself: `eslint.config.mjs` reads the target and
the `exclude` list through `ts.readConfigFile`, so the lint scope cannot drift
from the compiler's. Flags a regex literal using syntax `tsc` refuses at that
target:

| Syntax | `tsc` error | Needs |
| --- | --- | --- |
| `s` flag | TS1501 | ES2018 |
| `d` flag | TS1501 | ES2022 |
| `v` flag | TS1501 | ES2024 |
| `(?<name>…)` | TS1503 | ES2018 |

**Why.** The target is ES2017, and Jest's transform does not typecheck, so a
test using `/s` or a named group is green locally and fails the `Typecheck`
job after the push (#3922). It happened at least twice. The workaround was
written down only in the two guards where somebody had already been bitten.

**What it does not flag, on purpose.** Lookbehind (`(?<=…)`, `(?<!…)`) and
`\p{…}` are ES2018 too, but `tsc` 5.9 accepts them at ES2017 (measured), so
flagging them would refuse code that typechecks. A `.js` file is out of scope
because `tsc` reports nothing for one under `allowJs`.

**What it cannot see.** A pattern built at run time (`new RegExp(src, 's')`).
`tsc` does not check those either, so jest and the compiler agree about them.

### `no-typed-run-driver-read`

Every record-returning `workflowRun` call (`find*`, `create`, `update`,
`upsert`, `delete`, `*AndReturn`) names a `select` that leaves `driver` out, or
carries `omit: { driver: true }`. A `groupBy` may not group `by` it. A relation
read of a run from a parent (`include: { run: … }`, `workflowRuns`, and `runs` on
`registeredAgent`) is held to the same shape and is never `true`. Off under
`tests/`, like `require-agent-attribution`.

**Why.** `WorkflowRun.driver` is the enum `AgentDriverMode`, and a Prisma client
that meets a value it was not generated with does not return the string. Its
data mapper throws (`Value 'X' not found in enum 'AgentDriverMode'`) and the
whole operation fails. That happens after a rollback past a third engine
(#4241). Prisma returns every scalar when a call names no `select`, so the run
store, the run list, the run page, and every `update` that returns the row
failed with it. Readers that need the engine read it as text with
`readRecordedRunDrivers`, which coerces an unknown value to `UNRECOGNISED`.

**Why a rule rather than a selector.** Several config blocks replace
`no-restricted-syntax` for their own files, and a selector would silently stop
applying there.

**What it cannot see.** An argument, `select` or `include` built outside the
call and passed by name is reported as unverifiable rather than trusted. A
relation `include` assembled in a variable, and `runs` nested below another
relation, are out of reach, because telling `runs` (WorkflowRun) from `runs`
(ControlTestRun, ReportRun) needs the schema. The audit extension's prior-state
reader reaches the delegate by computed name, so it is out of reach too. It
catches its own failure and reports the write as undiffed.

### `require-test-prisma-transaction-budget`

Every `new PrismaClient({ … })` under `tests/` names a `transactionOptions`
property. The remedy is `transactionOptions: TENANT_TX_OPTIONS` from
`@/lib/db/concurrency-limits`, the budget the test helpers use. Scoped to
`tests/` in `eslint.config.mjs`. The production client budgets each call
instead.

**Why.** A client with no default leaves every interactive `$transaction` on
Prisma's 2000 ms `maxWait`. Under CI shard load the shared pool can take
longer than that to free a connection, and the transaction throws
`Unable to start a transaction in the given time`. When it is a suite's cleanup,
every test in the file fails. That ejected #4355 from the merge queue (#4367),
after the same failure in `tests/helpers/audit-cleanup.ts` (#3266). Measured
against a two-connection pool held for 3 s, a transaction with no options of its
own failed after 2005 ms on a client without the default, and succeeded after
2860 ms on one with `TENANT_TX_OPTIONS`. When it landed (#4371) the rule found
169 clients without a budget in 166 files, and all of them were given one in the
same diff.

**Why the client and not the call.** `transactionOptions` on the constructor is
the default every transaction on that client inherits, so one property per file
covers every call, including calls the rule could not attribute to a client. A
call that needs a different budget still passes its own.

**What it cannot see.** A client built by a helper outside `tests/`, or
received from somewhere else, is not a `new PrismaClient` in the file and is
not checked. An argument passed by name, or an object built only from a
spread, is flagged rather than trusted, because the rule cannot see inside it.

### `vector-store-single-seam`

Under `src/`, no file but `src/app-layer/repositories/VectorRepository.ts` and
the backends beside it in `repositories/vector/` loads a module from
`repositories/vector/` — by the `@/` alias or a relative path, type-only imports
included — and no string or template literal outside them names the store's
table, `KnowledgeChunkEmbedding`, and no member access reaches its Prisma
delegate, `knowledgeChunkEmbedding`.

**Why.** The repository is where the vector store's guarantees live: the tenant
comes from the request context, a record carrying anything but a key, a content
hash and a vector is refused (the vectors-only rule, D-L4-2), every read is
bounded, and every outcome is counted. A backend reached directly, or a raw
query against its table, skips all of it and looks like ordinary code in
review. Policing the table NAME as well as the import is what closes the second
route, which needs no import at all.

**What it cannot see.** A computed module specifier, and a table name assembled
from pieces at run time. Comments are not literals, so prose may name the table.

### `web-bot-auth-single-seam`

Under `src/`, no file but `src/lib/web-bot-auth/bot-fetch.ts` and the signer
itself loads `src/lib/web-bot-auth/sign.ts` — by the `@/` alias or a relative
path, type-only imports included — and no string or template literal outside
them carries the bot's product token, `InflectCompliance-VendorMonitor`.

**Why.** `botFetch` is the one seam for an unattended request to a third-party
website (Web Bot Auth Phase 2): `safeFetch` underneath, then the bot's honest
User-Agent, then the deployment's request signature. A signature made anywhere
else could ride a request that skipped the SSRF checks, and a hand-written bot
User-Agent would claim the bot's identity for a request its public page does
not describe. Policing the token as well as the import closes the second
route, which needs no import at all.

**What it cannot see.** A computed module specifier, and a token assembled from
pieces at run time. Comments are not literals, so prose may name the token.

### `sign-out-single-seam`

Under `src/`, only `src/lib/hooks/use-sign-out.ts` imports `signOut` of
`next-auth/react`, and a page that signs out on the server (`signOut` of `@/auth`)
also imports `<SignOutForm>`.

**Why.** Numbers of a stock count can wait on a phone until there is a signal
(Infleqt Audit 7b), and only the person who typed them can send them. Whoever
signs out by hand is asked first; a second way out would ask nothing.

**What it cannot see.** A computed module name, and a page that imports
`<SignOutForm>` and signs out from another form.

### `shaded-list-rows`

Under `src/app` and `src/components`, an intrinsic `li`, `div`, `section` or
`article` whose class is a neutral box — a `rounded` radius, a bare `border`
and a `border-border-subtle` / `border-border-default` tone — is refused when
it is a ROW: any `<li>`, or the element a `.map(…)` / `.flatMap(…)` callback
returns. The remedy is `<ShadedRow>` from `@/components/ui/shaded-row`.

**Why.** Owner request, 2026-11-22: every card that lists two or more boxed
rows draws each row as its own shaded box, through one shared style, with the
detail-page tab bar's look (`--bg-shaded` and `border-border-strong`). A
hand-rolled row looks fine in review; it is only wrong beside its neighbours.

**What it leaves alone, on purpose.** A box with a state (a `hover:` / `focus:`
/ `aria-` / `data-` variant, a `ring`, a state tone), a chip (`inline-flex`), a
pill (`rounded-full`), a skeleton (`animate-pulse`), a map root inside a
`grid` (tiles, not rows), and a class with a part it cannot read (an
identifier or a call, which may be a tone). A deliberate exception carries an
`eslint-disable-next-line local/shaded-list-rows -- <reason>`; there are two
(an edit-state box, a loading skeleton).

**What it cannot see.** A row component whose root is a `div` (an `li` root is
seen), a class held in a constant, and a box built with `cardVariants`.

**Option cards (owner decision, 2026-11-22).** A `<label>` (or a `.map(…)`
root `div`) that wraps a radio or checkbox and draws a padded `rounded border`
box with a neutral tone in any branch is reported as `handRolledOption`: the
remedy is `<ShadedRow as="label" interactive selected={…}>`, which keeps
every option shaded and swaps only the chosen one's border, to the brand
outline on every site (owner decision, 2026-11-22). A
`<button>` choice with no radio inside is invisible to this check. Grid tiles
stay unshaded by owner decision (readiness tiles, org drill-down CTAs, api-keys
scope groups).

### `no-native-choice-input`

Flags a JSX `<input>` whose `type` is the literal `checkbox`, `radio` or
`range` (as a string, a string in braces or a plain template literal, any
letter case) in a file under `src/app/`, `src/components/` or
`packages/ui/src/`.

**Why.** The mobile re-audit of 2026-11-23 found native checkboxes, radios
and ranges on six pages, each 13-16px: too small to tap, painted by the
browser rather than the theme. `Checkbox`, `RadioGroup` + `RadioGroupItem`
and `Slider` render `role="checkbox"` / `role="radio"` / `role="slider"`,
which carry a 44px hit area on a touch screen and the semantic tokens. Put
the control in a `<label>` with its words, so the whole row answers a tap.

**What it cannot see.** A `type` it cannot read (`type={kind}`) and an input
built with `createElement`. Shared components came into scope with #5884,
which converted the last native boxes there (the widget picker, the
treatment-plan milestones, the onboarding sovereignty step, the card list's
selection box).

### `no-literal-aria-label`

Under `src/` and `packages/ui/src/`, flags a JSX `aria-label` whose value is a
string literal (quoted, in braces, or a template literal with no expression)
containing a letter in any script. The remedy is `aria-label={t('…')}` with the
key in both message files.

**Why.** An accessible name is text a screen reader speaks, and nothing on
screen shows it, so a literal stays English on a Bulgarian page unnoticed. The
mobile re-audit found `aria-label="Next review date"` on the new-risk date
picker (#5884).

**What it leaves alone.** A computed value, a template with an expression, and
a literal with no letter (a dash, an arrow).

**What it cannot see.** A DOM call (`setAttribute('aria-label', …)`, as the
policy table of contents builds its `<nav>`), and a literal passed through a
prop of another name (`ariaLabel="…"`).

### `no-negative-margin-icon`

Under `src/` and `packages/ui/src/`, a JSX element whose name is imported from
`lucide-react` or from a module with an `icons` path segment
(`@inflect/ui/components/ui/icons/glyphs`, `@/components/icons/AppIcon`) is
refused when its `className` carries a negative margin (`-m-`, `-mx-`, `-ml-`,
`-mr-`, … with or without a variant prefix or `!`). The remedy is to drop the
margin and let the container space the icon: `<Button icon={<Plus />}>` sets
`gap-tight` between the slot and the label.

**Why.** Thirty-one create buttons carried `<Plus className="-ml-0.5 -mr-2.5" />`
in the Button's icon slot. The `-mr-2.5` (-10 px) cancelled the slot's 8 px gap,
so the plus touched the label: "+Одит", "+Доказателство" (#5880). The margin
looked deliberate, so each new button copied it.

**What it leaves alone, on purpose.** A positive margin, a negative non-margin
utility (`-translate-y-px`, `-rotate-90`), a negative margin on an element that
is not an imported icon (a `Command.Separator`'s `-mx-1`), a component named
like an icon but imported from elsewhere, and a class part it cannot read.

**What it cannot see.** An icon re-exported through a module with no `icons`
segment, a class held in a constant, and a wrapper span carrying the margin.

### `no-person-identity-in-audit-payload`

Under `src/`, flags a person's e-mail address or name in the stored payload of
an audit write (#5950, owner decision 2026-11-25): the `details`, `detailsJson`,
`metadata`, `metadataJson` and `diffJson` members of a call to an audit writer
(`logEvent`, `appendAuditEntry`, `appendOrgAuditEntry`, …), any property named
`detailsJson` wherever it is written, and a wrapper's positional payload named
in the `payloadArgs` option (`emitScimAudit`'s fourth argument). It reports a
key or a read named `email`, `…Email`, `displayName`, `fullName`, `givenName`,
`userName` and the other name fields, and `<person>.name` on a person-shaped
object (`user`, `membership.user`, `subjectUser`, `employee`, …). The remedy is
the person's id: `detailsJson.targetUserId`, or the row's own record.

**Why.** An audit row is immutable and hash-chained, so a DSAR erasure cannot
remove what it says, and `detailsJson` streams to the tenant's SIEM. A reader
resolves the id while the person exists (`src/lib/audit/audit-person.ts`).

**What it leaves alone.** A bare `.name` (a control's, a vendor's, a
campaign's); the arguments of a call whose name contains `hash`; members of the
call that are not stored. It follows an identifier one step to a `const`
initialiser only when the payload uses the whole value: `auditor.id` and
`after[f]` contribute one member, judged by its own name.

**What it cannot see.** A value that reaches the payload through a function
call's return, a `let`, a parameter, or a wrapper not named in `payloadArgs`
that takes the payload positionally.

### `module-boundaries`

Under `src/`, the Inflect Business module boundary (CRM and ERP beside the
legacy GRC, Audit and Platform code). A file belongs to a module when a segment
of its path is `crm` or `erp`, or starts with `crm-` or `erp-`; any other file
is legacy. Every import form is checked (`import`, `import type`, `export …
from`, `import()`, `require()`, `import x = require()`), by the `@/` alias or a
relative path:

- a module imports another module only through that module's contract
  (`src/lib/modules/<m>/contract.ts` or `contract/**`);
- a contract imports none of its own module's internals;
- legacy code imports no module code, except through a seam listed in `SEAMS`
  (the registry reading each module's manifest);
- a module imports from `src/app-layer/` only what `PLATFORM_APP_LAYER` lists
  (the request context, the policy helpers, the audit writer, the automation
  bus, the task engine's usecases, …): never a GRC or Audit usecase or
  repository. The task engine is Platform because it is the layer every module
  attaches its work to (`tests/guardrails/module-task-engine.test.ts`);
- a module loads no model or agent SDK (`AGENT_PACKAGES`: the Anthropic, OpenAI,
  Google, LangChain, Flue, MCP SDKs and the rest), and imports nothing from the
  agentic engine's trees (`src/lib/agentic`, `src/lib/mcp`, `src/lib/ai`) but
  what `AGENT_ENGINE_SEAMS` lists: today, `import type` from
  `src/lib/mcp/tools/types` in `src/lib/modules/<m>/agent-tools.ts`, where the
  module declares its agent tools as data. The tool registry imports that file
  (a `SEAMS` entry), so the dependency points from the engine to the module
  (U25; `tests/guardrails/module-agent-engine.test.ts` holds the rest);
- a path naming both modules is refused outright.

**Why.** Each module must be able to ship, and be switched off, without the
others (CRM and ERP each run alone). An import across the line is the first
step to a runtime dependency nobody chose, and a module importing a GRC usecase
would inherit the GRC permission model. The data line, which tables a module's
code may read or write, is held by `tests/guardrails/module-data-access.test.ts`,
and a foreign key across modules by `module-schema-relations.test.ts`.

**What it leaves alone.** `src/lib/**` outside `src/lib/modules/` and the
engine's three trees (shared infrastructure every module may use), packages
other than model and agent SDKs, and tests.

**What it cannot see.** A computed specifier, and code placed in a folder that
does not name its module: such code is legacy to every rule, so it can reach
neither a module's internals nor its tables.
