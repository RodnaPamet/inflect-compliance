<!-- Moved out of CLAUDE.md on 2027-01-01 so that the file every session loads
stays small. Read this guide before working in the area it covers; CLAUDE.md
keeps a short summary and a pointer here. -->

# Identity lifecycle: joiner and leaver (JML)

The subsystem that can **disable accounts in a customer's own directory — and
create them**. It is the highest-blast-radius capability in the product, and it
is deliberately throttled, but no longer by either clamp: both sit at
`AUTOMATIC` (leaver 2026-08-30 #2187, joiner #2954), so neither refuses any rung
the ladder can reach and the ladder alone governs how far a tenant may go.

**The joiner is implemented, and its write path is reachable through the
product.** `DIRECTION_IMPLEMENTED.joiner` is TRUE since #2949. This section
asserted the opposite for a long time, and every reason it gave has since been
built: the create verb (#2923), the collision probe (#2928), the Entra
provisioner (#2940), the entitlement map's schema and reader (#2713) and its
writer (#2839), the operator surface (#2944). `LIVE_PROVISIONER_PROVIDERS` is
`['active-directory', 'entra-id']` — both, not AD alone.

What holds a joiner create today is **the per-connection grant, not the clamp**,
and the two providers are deliberately asymmetric:

| provider | grant field | on the connection form? | effect today |
| --- | --- | --- | --- |
| Entra | `joinerWritesEnabled` | **yes**, off by default | an owner can reach a live create through the product |
| Active Directory | `joinerWritesEnabled` | **no**, undeclared on purpose | refuses for every connection — read strict `=== true`, so an absent value fails closed |

Acting needs BOTH grants, not just the joiner's: `executePlannedCreates`
resolves a provisioner *and* a writer, and refuses rather than create an account
it could not undo. So the whole path to a real account creation is — tick the
Entra grant, grant offboarding writes (`writesEnabled`), have an administrator
consent `User.ReadWrite.All` + `Policy.Read.All`, and walk the ladder DISABLED
→ DRY_RUN → (seven days) → AUTOMATIC. Every step is a deliberate act; none of
them is a clamp.

**There is no mover, and the M in JML has never stood for anything here.** This
header carried the industry's three-letter expansion until #2487, and it was the
only place in the repo the word appeared AS A PRODUCT DIRECTION — which is
exactly how a word becomes a roadmap item nobody wrote. (The qualifier is load-
bearing: "top movers" appears in two risk-trend implementation notes, in an
unrelated sense.) `IdentityDirection` in
`src/lib/identity/write-ladder.ts` is a closed `'leaver' | 'joiner'` union,
`DIRECTION_IMPLEMENTED` has those two keys, and `TenantSecuritySettings` carries
those two columns (`identityLeaverMode`, `identityJoinerMode`). So a mover is not
an unimplemented direction — it is an unrepresentable one, with no rung to set,
no column to set it in and no value to name it by. Adding one is a schema change
and a migration before it is a feature. The distinction matters when reading the
joiner: the joiner is a direction that EXISTS, is implemented, and is switched
off BY DEFAULT — which is a different kind of nothing.

**The chain is four scheduled jobs, and the order is load-bearing.**

```
03:00 UTC  identity-sync-dispatch    per enabled okta / google-workspace / entra-id / active-directory connection
04:00 UTC  hris-sync-dispatch        per enabled HRIS_PROVIDERS connection (bamboohr / workday / orangehrm; roster → Employee)
04:30 UTC  identity-joiner-dispatch  per (tenant, provider) over WRITABLE_IDENTITY_PROVIDERS  (#2687)
05:00 UTC  identity-leaver-dispatch  per (tenant, provider) over WRITABLE_IDENTITY_PROVIDERS
```

Both passes act only on evidence a **complete** sync re-observed, so 04:30 and
05:00 sit after 03:00 on purpose. The two JML halves are also given separate
minutes on purpose — they read the same tables and write to the same execution
log, so an incident in one must not arrive inside the other's window and be
triaged as part of it — and 04:30 is off the hour because 04:00 already carries
`retention-sweep`. `schedules.ts` states each of those reasons at the entry
itself. **Declaration order in `SCHEDULED_JOBS` is NOT execution order** — only
the cron pattern is; reading `schedules.ts` top-to-bottom gives the wrong
sequence.

**Each table has exactly one write seam. Do not add a second.**

| Table | Written by |
| --- | --- |
| `ConnectedIdentityAccount` | `identity-sync.ts` (upsert + the deprovision `updateMany`) and `identity-account-protection.ts` (the never-offboard flag) — nothing else |
| `IdentityAccountLink` | `identity-account-link.ts::reconcileIdentityAccountLinks`, whose ONLY caller is `reconcileLinksAfterSync` inside `runIdentitySyncJob` |
| `Employee` | `personnel.ts::createEmployee` (MANUAL; a `TERMINATED` row takes `admin.tenant_lifecycle`, 403 `TERMINATED_EMPLOYEE_IS_OWNER_TIER`, and one `emailKey` is one row), `personnel.ts::setEmployeeManager` (the `managerEmployeeId` COLUMN only, #2492) and `hris-sync.ts` (HRIS). There is still **no update path** for an employee's status outside HRIS sync — the manager path cannot reach that column, and `tests/guards/employee-status-single-write-seam.test.ts` fails if it ever does, or if a third file starts writing an `Employee` row at all |

**Choosing the systems the passes act on is Owner-tier while either direction is
above DISABLED** (`usecases/identity-connection-trust.ts`, reason
`IDENTITY_CONNECTION_IS_OWNER_TIER`, a 403 and an `AUTHZ_DENIED` row): the HRIS
connection both passes believe, and the directory connection they write through
(`WRITABLE_IDENTITY_PROVIDERS`). Creating or switching one on, changing any of
its configuration or its credential, or granting a directory
`writesEnabled` / `joinerWritesEnabled` then needs `admin.tenant_lifecycle`.
Naming one, the settings only its own checks read (`NOT_A_TRUST_FIELD`; a field
not listed there is held), an HRIS write-back opt-in, preparing one switched off,
sync and Test stay on `admin.manage`, and so do the two brakes, withdrawing a
write grant and switching one OFF. Every writer asks it: the connection upsert,
inside its own transaction, and the Workday and OrangeHRM consents, at the start
and again before the code is spent. While both directions are DISABLED an ADMIN
sets all of it up, so the write-policy page names each enabled feed and
directory, and what the directory permits, before an owner widens.

**One enabled HRIS connection per tenant is held under a lock.** A save that
leaves one enabled takes `lockHrisConnections` (`usecases/hris-connection-lock.ts`,
an advisory transaction lock) before it reads anything, because the check counts
other rows and then writes its own. Switching one off never waits for it.

**The link reconcile lives in the JOB, not the usecase.** `runIdentitySync` (which
the manual "Sync now" route calls) enumerates the directory; `runIdentitySyncJob`
enumerates *and then* reconciles links. So a manual sync fills the roster and
creates no links, and the next pass refuses `NO_FRESH_LINKS`. Any new caller that
needs links must go through the job, or the seam moves.

Reconcile is gated on the sync returning `PASSED` — a `PARTIAL` (resumable) or
`ERROR` (truncated at the 5000-account cap) sync creates no links. Matching is
**exact normalised email** between `Employee.workEmail` and
`ConnectedIdentityAccount.email`, and only when exactly one employee holds that
address. For Entra that address is `u.mail || u.userPrincipalName`.

**A manual pass re-reads its requester's authority when it RUNS** (#4400), leaver
and joiner alike. Each "Run now" route asserts `admin.tenant_lifecycle` at
enqueue and puts the caller's id in the payload. The pass then resolves that
member again (`resolvePassActor`, `usecases/identity-pass-requester.ts`). If they
are still ACTIVE and still hold the key, the pass acts as them, with their real
role, and the journal's `actorUserId` names them. If they were removed, are no
longer ACTIVE, or lack the key, the pass STILL runs, on the scheduled pass's own
context. Refusing would leave a departed employee's accounts enabled, or hold
back a starter's account, and the schedule runs the same pass anyway. Nothing it
writes as an actor names them, and the execution row's `resultJson.request`
records who asked, `authority: 'JOB'` and the refusal. `triggeredBy` is read off
the request, not off `ctx.userId`, so that run still says `manual`. Do not bring
back a context that fabricates ADMIN for the requester (`buildDelegatedJobContext`),
and do not make the refusal stop the pass.

**The write-mode ladder** (`DISABLED → DRY_RUN → AUTOMATIC`) is stored
per direction on `TenantSecuritySettings.identity{Leaver,Joiner}Mode`, defaulting
to `DISABLED`. `setIdentityWriteMode` in `usecases/identity-write-policy.ts`
refuses multi-rung widening, refuses to leave `DRY_RUN` before
`DRY_RUN_MIN_DAYS` (7), and refuses ANY widen of a direction whose
`DIRECTION_IMPLEMENTED` flag is false — which is now NO direction, both being
true, so that refusal is unreachable and kept as the brake. Any move out of
`DRY_RUN` — including narrowing — nulls `dryRunSince` and restarts the clock.

**There was a fourth rung, `PROPOSE`, and deleting it CLOSED a hole rather than
opening one** (2026-09-02, #2241). It sat between `DRY_RUN` and `AUTOMATIC` and
meant "a human approves each disable" — a queue that was never built, so
`identity-disable-account` refused every candidate at that rung: the rung above
yielded strictly less than the rung below. The harm was in the composition. The
seven-day dwell fires on `current.mode === 'DRY_RUN'` only, so it gated
`DRY_RUN → PROPOSE` and nothing gated `PROPOSE → AUTOMATIC`; combined with the
widen-one-rung rule, the compulsory rung was also the only ungated one. The real
price of unattended directory writes was seven days and two PUTs that could
follow each other by a second. With the rung gone, `DRY_RUN → AUTOMATIC` is one
move and the dwell that already existed now stands in front of it. **No new gate
was added — the detour around the old one was removed.**

Two consequences worth knowing before touching this:

- **The DB enum still carries `PROPOSE`, on purpose, and no migration was
  written.** Postgres cannot drop an enum value without recreating the type, and
  an `ALTER TYPE` mid-rolling-deploy makes still-running old containers fail with
  SQLSTATE 42704 — the same lesson the `@@map("WorkItem*")` pins record. So the
  value outlives the rung.
- **A stored `PROPOSE` is therefore an UNKNOWN mode, and unknown fails
  PERMISSIVE.** `isAboveClamp` sorts it to -1, i.e. *not* above the clamp, i.e.
  cleared to run, and it is not the literal `'DRY_RUN'` the writer factory used
  to look for either. `coerceStoredMode` in `write-ladder.ts` translates it (to
  `DRY_RUN`; anything else unrecognised, and absence, to `DISABLED`) and is
  applied at the READ boundary in `getIdentityWritePolicy` — before any
  comparison, clamp check or dwell arithmetic anywhere. Two backstops sit behind
  it, both written as allowlists: the writer factory builds a live writer only at
  `AUTOMATIC`, and the disable usecase writes only at `AUTOMATIC`. If you add a
  rung, it inherits nothing by falling through.

`LEAVER_MAX_MODE` is a **source constant, not config**, enforced at gate 1 of
`runIdentityLeaverPass`. It was `DRY_RUN` until 2026-08-30 and is now
`AUTOMATIC` (#2187), so no rung the ladder can reach is refused by the clamp.
`JOINER_MAX_MODE` in `identity-joiner-pass.ts` is its twin and sits at
`AUTOMATIC` too (#2954), so the same holds for the joiner: with the clamp on
`LADDER`'s last rung `isAboveClamp` can never be true and `MODE_ABOVE_CLAMP` is
unreachable for either direction. Each constant's remaining job is to be the
brake — narrowing it is a reviewed diff somebody can ship in a hurry, which is
why the branch it feeds is kept rather than deleted for being inert.
What still governs is the ladder: DISABLED by default, one rung per widen, and
`DRY_RUN_MIN_DAYS` before leaving dry run.

**The gate is ORDINAL, and that is load-bearing.** It was `mode !== LEAVER_MAX_MODE`,
which is correct only while the clamp sits at the second rung — at `AUTOMATIC` a
tenant at `DRY_RUN` is not equal but is BELOW, and the inequality would have
refused it `MODE_ABOVE_CLAMP`, a refusal that records no row. The ladder order
now lives in one place, `src/lib/identity/write-ladder.ts`, used by the pass, the
policy usecase, the admin route's GET and the admin client; it carries no server
imports so a client component can hold it. (The route's `GET` held a fourth
verbatim copy until #2241 — the module's own docstring named the copies it
replaced and missed that one, which is how a route can go on offering a rung the
ladder no longer has. Its `PUT` body schema is now `z.enum(LADDER)`, so a PUT
naming a retired rung is a 400 rather than a silently coerced write.)

The admin route reports the clamp to the UI in a `honoured` block. Lowering the
clamp again must be a diff somebody reviews.

**Both ladder refusals are the only ones that write no `IntegrationExecution`
row** — they emit a metric and a log line, but nothing lands on
`/admin/identity-leaver-passes`. Every other refusal records a
`NOT_APPLICABLE` row naming its reason. This asymmetry is why a tenant left at
`DISABLED` looks identical, from inside the product, to a dead worker.

**In `DRY_RUN` no directory writer is constructed.** `resolveDirectoryWriter`
returns the snapshot arm before either live writer (Entra / Active Directory) —
but BELOW the `NO_CONNECTION` and `AMBIGUOUS_CONNECTION` refusals, so a dry run
still needs exactly one enabled connection to get a snapshot at all, so a dry run needs neither
`writesEnabled` nor `User.EnableDisableAccount.All` and opens no socket. It does
still decrypt the connection secret (for self-account ids) and degrades to
config-only with a WARN if that fails.

`beginWrite` on the write journal sits *below* the mode allowlist, so it is
reached only at `AUTOMATIC`. **On 2026-09-12 at 05:00 UTC it was reached for
real.** One live Entra account was disabled, confirmed in the customer's portal;
`IdentityWriteJournal` took its first row ever, `APPLIED`; and
`checkDisableBlastRadius` ran against a real batch for the first time.

**That inverts the advice this paragraph used to give.** It said "do not treat
journal rows as evidence a pass ran", which was correct only while the table was
empty — a row could then only have come from a test or a hand-written insert. A
row is now the *strongest* evidence the subsystem produces, because of where
`beginWrite` sits: reaching it means the tenant was at `AUTOMATIC`, the ladder
and the clamp both cleared, a complete sync had left fresh links, a live writer
was constructed, the blast-radius breaker passed the batch, and a call to the
customer's directory was about to be made.

**Hold onto the asymmetry, which is the half that did not change: a row proves a
write was attempted, and no rows prove nothing whatsoever.** Every tenant at
`DISABLED` or `DRY_RUN` leaves the journal empty by design, and so does every
refusal that stops the pass above `beginWrite` — which is most of them. Two of
those, the ladder refusals, leave no `IntegrationExecution` row either, so they
are invisible on both surfaces at once. "Did a pass run?" is answered by
`/admin/identity-leaver-passes`; "what did it change?" is answered by the
journal. Reading the second for the first is how an empty page gets mistaken for
a quiet night.

The journal has a surface of FOUR routes under `admin/identity-write-journal`:
the index, the per-row detail route that resolves the `journal reference <id>`
the DISABLED notification quotes, `unsettled/` for the operator sweep, and
`restorable/[accountId]`, which answers what a disable replaced on one account
(GET) **and puts it back (POST)**. Every one is gated `admin.tenant_lifecycle` —
OWNER-only; ADMIN deliberately does not hold it, because a row names a change
made to one of a customer's people's accounts.

**The `admin/identity-write-journal` surface is not read-only, and this
paragraph said it was until #5570.** It
read: *"Both are read-only … `DirectoryWriter` declares no `enable()` verb, so
re-applying a captured prior state is an act somebody performs in the customer's
own directory."* The verb claim is still literally true — there is no
`enable()` — but the conclusion drawn from it is not: `DirectoryWriter` declares
an optional `restore?()`, both live writers implement it, and
`usecases/identity-restore-account.ts` is reached by that POST. The product
re-applies the captured state itself.

**A RESTORE IS NOT AN ENABLE, and that distinction is the whole design.** An
enable can be pointed at any account; a restore can only undo something this
product did and can still prove it did. It writes one specific captured value
and refuses unless the account is still exactly as the product left it — a
compare-and-swap on Active Directory, a checked read on Entra, where Graph
offers no equivalent and the writer says so. Entra's arm also refuses an account
that is now directory-synced, or whose on-prem state the fresh read did not
observe (#5569), because a restore through Graph would otherwise be reverted at
the next Azure AD Connect cycle with the journal recording RESTORED.

The write shares the reads' OWNER-only key BY DECISION rather than getting a
weaker one of its own: reading what was replaced and putting it back are the
same authority over the same fact. That is also what makes the notification's
instruction honourable — *"quote that reference to your platform administrator,
who can read the captured state and re-apply it"* — where before the restorable
route only the first half was true.

**Refusal order matters when reading an outcome.** `ALREADY_DISABLED` is checked
before the write-target rail, so an account that last synced as suspended returns
silently. `onPremisesSyncEnabled` maps absent/null to `null`, and **a null alone
no longer decides the outcome** — `onPremStateObservedAt` does. Three outcomes,
all reported as one `null`:

| `onPremStateObservedAt` | basis | operator response |
| --- | --- | --- |
| absent | `NEVER_OBSERVED` | wait for the nightly sync; it clears itself |
| within 2 days | `CLOUD_ONLY_OBSERVED` | **allowed** — the directory answered |
| older than 2 days | `OBSERVATION_STALE` | waiting will NOT clear it: re-enable the soft-disabled connection that observed these accounts |

The middle row is what makes the leaver path reachable at all for a cloud-only
Entra tenant; before it, every such candidate refused and the path was
permanently inert without AD Connect. The migration deliberately did not
backfill, so every pre-existing row refuses `NEVER_OBSERVED` until its next sync
stamps it — that window is the rail working, not a broken sync.

**New HRIS behaviour is PROVEN against OrangeHRM, not BambooHR** (2026-09-18). Not a
preference — BambooHR is customer-owned, this repo has no tenant, and open question 1 of
the write-back design ("does BambooHR expose an employee-update API?") is *unanswerable
from here* rather than merely unanswered. OrangeHRM is self-hostable and writable, which
is what #2548 built it for and what #2587 demonstrated: running the finished connector
against a live 5.9 disproved its field mapping in five places that fifty green tests had
not noticed. So when new HRIS behaviour must be shown to WORK rather than to typecheck,
point it at a live OrangeHRM instance and record what came back. **The production VM is
no longer where that instance lives:** the OrangeHRM lab (`orangehrm`, `orangehrm-db`,
`orangehrm-mcp` and its two Caddy vhosts) was retired by owner decision on 2026-11-12
(capacity budget C1, `docs/implementation-notes/2026-11-12-capacity-c1.md`) and removed
from the repo-canonical deploy set. It leaves the running VM when the operator runs that
note's runbook steps 1–2; until then its containers and vhosts keep serving, and the
`VM check` workflow's `containers` check shows which is the case. Do not prove against it
in that window: proving against OrangeHRM now needs a non-production instance — an open
item, not a reason to keep the lab on the production VM. The rule stands; its evidence
source is what is missing. `ORANGEHRM_HOSTS` still admits the retired lab's exact
hostname until that instance is chosen. This is a rule about
evidence, not about tests: BambooHR keeps every test it has, and the structural guards
that enumerate providers must keep naming `bamboohr`. See the "New HRIS work is proven
against OrangeHRM" section of `docs/jml-hris-write-back-design.md` for what this does and
does not license — in particular it does NOT answer open question 1, because a different
vendor's API is not evidence about this one.

**Adding to this subsystem:** a new writable provider goes in
`WRITABLE_IDENTITY_PROVIDERS` and needs a writer plus its own branch in
`resolveDirectoryWriter`'s construction block — the last arm there falls through
to `createActiveDirectoryWriter`, so a provider added without a branch silently
gets an AD writer; a new directory provider that only reads goes in
`IDENTITY_PROVIDERS` in `jobs/identity-sync.ts` — and in every other copy of
that list, because none of them is shared: the identity-sync usecase, the
integrations usecase (`IDENTITY_SYNC_PROVIDERS`), the connected access review,
the audit procedures and the admin pages' provider filters each spell the four
providers out. A grep for `'okta', 'google-workspace'` finds them all. Follow
[docs/new-subsystem-checklist.md](../../docs/new-subsystem-checklist.md) as usual.

When the chain produces nothing, the causes are numerous and all present
identically as an empty page — use the `identity-chain-diagnostic` skill rather
than guessing.
