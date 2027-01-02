/**
 * AN EXECUTOR THAT COMPUTES A REFUSAL MUST REPORT ONE (#3591).
 *
 * `makeResult` derives the whole success/failure verdict from an argument it is
 * allowed not to receive:
 *
 *     success: outcome ? outcome.status !== 'ERROR' : true,
 *
 * So a call site that omits the eighth argument reports `success: true` no
 * matter what its usecase decided, and `recordJobMetrics` in the same file
 * counts that run as a successful one. There is no type error, no lint warning,
 * and nothing in the diff that looks like a verdict being thrown away.
 *
 * ═══ WHY THE RULE IS NOT "EVERY EXECUTOR MUST PASS AN OUTCOME" ═══
 *
 * Because that would be wrong for most of them. Twenty-four of the fifty-four
 * call sites are dispatchers and sweeps with no refusal vocabulary — a fan-out
 * that enqueued nine children has nothing to say beyond "nine", and inventing a
 * JobOutcome for it would be ceremony. A guard demanding one everywhere would
 * be satisfied by `status: 'PASSED'` hard-coded at every site, which is the
 * current behaviour with more words.
 *
 * The rule is narrower and it is the one the defect actually broke: **if the
 * usecase handed back a refusal or a status and the call site put it in
 * `details`, the call site knows the run might not have passed, and must say so
 * in the outcome.** `legacy-reconcile` carried `refusal: r.refusal` and
 * `status: r.status` into `details` and then reported success — the information
 * was in hand and dropped one argument short.
 *
 * ═══ WHAT IT COST TO NOT HAVE THIS ═══
 *
 * The first production run of `legacy-reconcile` refused `NO_FRESH_ROSTER`,
 * wrote `IntegrationExecution: PARTIAL` with the reason, and logged "job
 * processed successfully" in the same breath. Two surfaces disagreeing about one
 * run, with the operator-facing one correct and the metric wrong. It took a
 * proving run to notice, because no test can see a missing argument whose
 * default is the happy answer.
 *
 * `legacy-access-pull`, registered forty lines earlier, maps its refusal
 * properly and explains why in a comment. The two siblings of one feature
 * disagreed, which is the shape this guard exists to keep from recurring.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { codeOf } from '../helpers/source-blocks';

const REGISTRY = 'src/app-layer/jobs/executor-registry.ts';

/**
 * Keys in `details` that mean "the usecase told me this might not be a pass".
 *
 * `status` is included and is the broadest of the three. That is deliberate: a
 * call site putting a usecase's status into `details` has the verdict in hand,
 * and whether it is `'RESOLVED' | 'REFUSED'` or something else is exactly what
 * the outcome argument is for.
 */
const SIGNAL_KEYS = ['refusal', 'refusalReason', 'status'] as const;

interface CallSite {
    readonly jobName: string;
    readonly argCount: number;
    readonly detailsArg: string;
    readonly carriesSignal: boolean;
}

/**
 * Split every `makeResult(...)` call into its TOP-LEVEL arguments.
 *
 * A depth walk rather than a regex, because `details` is an object literal
 * full of commas and a regex counting them would read the first `,` inside
 * `{ executionId: ... }` as the end of the argument. Strings are not tracked
 * separately — a `(`, `)` or `,` inside a string literal would skew the walk —
 * and that is checked rather than assumed: `finds every call site` below pins
 * the count, and `the walk agrees with a hand count` pins the argument counts
 * of two known sites.
 */
function callSites(source: string): CallSite[] {
    const out: CallSite[] = [];
    let from = 0;
    for (;;) {
        const k = source.indexOf('makeResult(', from);
        if (k < 0) break;
        from = k + 1;

        const named = /makeResult\(\s*'([^']+)'/.exec(source.slice(k, k + 80));
        const jobName = named ? named[1] : '(not a literal)';

        const bounds: Array<[number, number]> = [];
        let depth = 0;
        let last = 0;
        let j = k + 'makeResult'.length;
        for (; j < source.length; j += 1) {
            const c = source[j];
            if (c === '(' || c === '[' || c === '{') {
                depth += 1;
                if (depth === 1) last = j + 1;
            } else if (c === ')' || c === ']' || c === '}') {
                depth -= 1;
                if (depth === 0) {
                    bounds.push([last, j]);
                    break;
                }
            } else if (c === ',' && depth === 1) {
                bounds.push([last, j]);
                last = j + 1;
            }
        }

        const args = bounds.map(([a, b]) => source.slice(a, b));
        const detailsArg = args.length >= 7 ? args[6] : '';
        const carriesSignal = SIGNAL_KEYS.some((key) =>
            new RegExp(String.raw`(^|[{,\s])${key}\s*:`).test(detailsArg)
        );
        out.push({ jobName, argCount: args.length, detailsArg, carriesSignal });
    }
    return out;
}

const source = codeOf(readFileSync(path.join(__dirname, '..', '..', REGISTRY), 'utf8'));
const sites = callSites(source);
const signalling = sites.filter((s) => s.carriesSignal);
const offenders = signalling.filter((s) => s.argCount < 8);

describe('an executor that computes a refusal must report one', () => {
    it('finds every call site, so the rule below ranges over the real population', () => {
        // The denominator, printed. A walker that silently stopped matching
        // would make the rule pass over nothing — and this file is the only
        // thing standing between that and a green build.
        expect({
            callSites: sites.length,
            carryingASignal: signalling.length,
            withoutASignal: sites.length - signalling.length,
        }).toEqual({
            // 55 since #5317 added `agent-recert-packs-prepare`, whose
            // refusals throw (the job fails with the sentence) rather than
            // ride in `details`. 56 since `knowledge-index` (vector store
            // Phase 2.1), which carries its outcome as `status` and reports it.
            // 57 since `managed-agents-provision-in-force` (#5964), which
            // carries its outcome as `status` and reports ERROR on a failure.
            // 58 since `evidence-request-due-notification` (#6040), a plain
            // reminder scan like `task-due-notification` that refuses nothing.
            // 59 since `nis2-external-extract` (#6287), which carries its
            // outcome as `outcome` and reports ERROR on every non-read file.
            // 60 since `nis2-external-evaluate` (#6288), which carries the
            // run's status and reports ERROR on a FAILED run.
            // 61 since `nis2-external-unpack` (#6294), which carries the
            // archive's outcome as `status` and reports ERROR on a FAILED one.
            // 62 since `module-outbox-dispatch` (Inflect Business P02.3b),
            // which refuses no job: an event it holds back is the outbox
            // working, counted in `heldBack`, and a failed publish is retried
            // by the next pass. 63 since `crm-deal-stage-changed` (P04.1),
            // which refuses nothing: an event already applied or one that
            // changes nothing is reported as its `outcome`, and a failure throws.
            // 65 since `task-reminder-dispatch` and `task-reminder-rebuild`
            // (P05.3), which refuse nothing: a declined reminder is the engine
            // working, counted in `skipped` / `cancelled`, and a row or a
            // workspace that failed is left for the next pass and counted.
            // 66 since `client-request-digest` (Infleqt Audit 3e part 2), which
            // refuses nothing: a reader with nothing waiting is the summary
            // working, counted in `skippedNothingWaiting`.
            // 67 since `crm-channel-sync` (P08.2), which passes its outcome:
            // ERROR when the mailbox provider failed, PASSED otherwise.
            // 68 since `crm-mail-reply-send` (P08.2), which passes its outcome
            // the same way: ERROR when the provider failed the send or its
            // outcome is unknown, PASSED for a reply sent or refused at send.
            // 70 since `crm-campaign-dispatch` and `crm-marketing-optout-push`
            // (P09.2a2), which refuse nothing: a recipient skipped or refused,
            // a campaign that paused itself and a fact the sink already held
            // are the dispatcher working, reported as `outcome`.
            // 71 since `crm-marketing-sink-events` (P09.3a), which refuses
            // nothing: an event another run recorded first is counted as a
            // duplicate, and every effect is recorded.
            // 72 since `evidence-request-release` (Infleqt Audit 4Uj), which
            // refuses nothing: a draft that could not be released is the job
            // working, recorded on the draft and counted in `failed`.
            // 74 since `crm-automation-sweep` and
            // `module-automation-sweep-dispatch` (P11.3a), which refuse
            // nothing: a rule whose author no longer stands is recorded as
            // its run's outcome, and a fan-out failure is counted.
            // 75 since `module-subscription-lifecycle` (P12.2c), which
            // refuses nothing: an ending paused by the brake or moved first by
            // a later event, and a notice already sent, are counted, and a
            // failed subscription or organization is counted and retried the
            // next day.
            // 77 since `module-maintenance-dispatch`, `pm-work-item-purge` and
            // `pm-work-item-sortkey-rebalance` (Islestone module A2d), which
            // refuse nothing: a workspace that no longer holds the module is
            // refused by the registry's admission before the job runs, and a
            // failure throws.
            // 78 since `pm-cycle-rollover` (Islestone module A6b), which
            // refuses nothing: a cycle another run closed first is not closed
            // again, and a failure throws.
            // 79 since `pm-work-item-recurrence` (Islestone module A7d), which
            // refuses nothing: a held rule is the job working, counted in
            // `held` and audited, and a copy that cannot be made is logged and
            // counted in `failed`.
            // 81 since `pm-intake-snooze-wake` and `pm-intake-purge` (Islestone
            // module A8), which refuse nothing: a request another run woke or
            // deleted first is not counted, and a failure throws.
            // 83 since `pm-page-purge` and `pm-page-sortkey-rebalance`
            // (Islestone module A24), which refuse nothing: a page restored
            // first is not deleted or counted, and a failure throws.
            // 84 since `pm-work-item-due` (Islestone module A12c), which refuses
            // nothing: a person who may no longer see an item is not reminded,
            // a reminder already written is not counted, and a failure throws.
            // 84 since `pm-intake-email-fetch` (Islestone module A9c), which
            // refuses nothing silently: an email that makes no request is
            // settled with its reason and counted as skipped, and a failure
            // throws.
            // 87 since `pm-notification-digest` (Islestone module A12e), which
            // refuses nothing: a person with nothing to read is not mailed, a
            // digest already sent that day is not counted, and a failure throws.
            // 88 since `pm-notification-purge` (Islestone module A12g), which
            // refuses nothing: a row deleted first is not counted, and a
            // failure throws.
            // 87 since `pm-goal-purge` (Islestone module A16), which refuses
            // nothing: a goal restored first is not deleted or counted, and a
            // failure throws.
            // 90 since `pm-timesheet-reminder` (Islestone module A20d), which
            // refuses nothing: on another day than Monday, or where weeks need
            // no approval, there is nobody to remind, a reminder already
            // written is not counted, and a failure throws.
            // 91 since `pm-page-version-compaction` (Islestone module A27a),
            // which refuses nothing: a page with nothing to thin is not
            // counted, and a failure throws.
            // 94 since `module-quarter-hour-dispatch`, `pm-calendar-sync-dispatch`,
            // `pm-calendar-sync-connection` and `pm-calendar-teardown`
            // (Islestone module A18a). The run of a connection carries the
            // provider's refusal as an error that is not retried; the others
            // refuse nothing: a teardown throttled by the provider is counted
            // in `remaining` and queued again, and a failure throws.
            // 98 since `pm-file-check`, `pm-file-sweep` and `pm-attachment-purge`
            // (Islestone module A31a). The check carries lost bytes and a missing
            // store as an error that is not retried; the other two refuse
            // nothing: an object the store would not delete is counted failed
            // and kept for the next pass, and a failure throws.
            // 101 since `pm-api-idempotency-purge` (Islestone module A37b),
            // which refuses nothing: a row deleted first is not counted, and
            // a failure throws.
            // 103 since `pm-webhook-delivery` and `pm-webhook-upkeep` (Islestone
            // module A37c). An attempt that was not sent counts as skipped and
            // says why; one that failed is the delivery's own row, tried again
            // on its schedule. The upkeep refuses nothing.
            // 97 since `pm-search-index-rebuild` (Islestone module A11a), two
            // results: its one refusal (the admin who asked left or lost the
            // key) is an error that is not retried, and the run refuses nothing.
            // 101 since `pm-file-thumbnail` (Islestone module A31b), which says
            // what became of the image and passes: a file gone or not an image
            // has no copies to make, one that cannot be read is still
            // downloaded, and a store that does not answer throws.
            // 104 since `pm-automation-event-dispatch`,
            // `pm-automation-rule-chain-dispatch`, `pm-automation-sweep` and
            // `pm-automation-purge` (Islestone module A35b). The first carries an
            // event given up as an error that is not retried. The second says it
            // passed: an action its usecase refused is the rule's own FAILED
            // execution, counted failed here. The sweep and the purge refuse
            // nothing: an event the queue would not take is counted failed and
            // kept for the next sweep; a failure throws.
            // 109 since `pm-automation-execution-run` (Islestone module A35d),
            // which carries how the execution ended and says it passed, as a rule
            // that follows another does: a refused action is the execution's own
            // FAILED row, counted failed here.
            // 109 since `pm-webhook-purge` (Islestone module A37d), which refuses
            // nothing: a row deleted first is not counted, and a failure throws.
            // 109 since `pm-file-recheck` (Islestone module A32b), whose refusal (the
            // person who asked left), missing scanner, unanswered scan and changed
            // bytes are an error that is not retried; a file left held passes.
            // 113 since the five of the imports (Islestone module A39a). A chunk, a
            // dry run and an undo that stopped are the import's own FAILED row,
            // with its code and a bell, and count as skipped here with the
            // outcome; the watchdog and the purge refuse nothing.
            // 117 since `pm-import-source-expiry` (Islestone module A39d), which
            // refuses nothing: a source used since is not due, and a failure throws.
            // 117 since `pm-checklist-record-pdf` (Islestone module A32f), which
            // says PASSED in words when there is nothing to draw: the record has
            // its PDF, or is gone. A store that does not answer throws.
            // 119 since `pm-automation-date-sweep` (Islestone module A36a), which
            // names its outcome though its details hold no refusal: a rule that
            // could not be fired is an error, so the job is tried again.
            // 120 since `notes-index`, which carries its outcome as `status` and
            // reports ERROR for a run that could not cover the notes.
            // 122 since `erp-crm-request-answer` and `crm-invoice-issued` (ERP
            // answers a CRM invoice request), which refuse nothing: an answer
            // already applied, one for no entry of the workspace and one a
            // person must settle are named in `outcome`.
            // 121 since the three of comment by email (Islestone module A38a): a
            // reply that was refused is its own DROPPED or FAILED row with its
            // code, a bell to its sender, and counts as skipped here with the
            // outcome; the sweep and the purge refuse nothing.
            // 123 since Slack's two (A38b): an event about a connection already
            // stopped changes nothing and says so, a teardown while Slack is
            // closed waits, and a Slack that fails or refuses the deployment's
            // own app throws.
            // 119 since `pm-chat-preview` (A38c), which is tried once: a preview Slack
            // refused, or one its poster may not see, counts as skipped here with
            // the outcome, and a token Slack no longer honours stops the connection.
            // 120 since `pm-chat-channel-post` (A38e): a post Slack refused, or one with
            // nothing left to say, counts as skipped here with the outcome; one put
            // off is a job of its own, and a channel that takes no more posts rings
            // whoever manages integrations.
            // 118 since `pm-electrical-pack-pdf` (Islestone module A34j). Somebody who
            // may no longer ask, and a missing store, are errors that are not
            // retried; a canvas with no pack to draw any more is PASSED in words.
            // 128 since `pm-checklist-record-send` (Islestone module A33e), which carries
            // one: a record the quarter hour's run could not send is an error, tried
            // again; one whose people were told already is PASSED in words.
            // 132 since `pm-delegate-session-sweep` (Islestone module 6.3a): a session
            // that is not due to end is no refusal, and counts as skipped here.
            // 134 since `pm-knowledge-index` and `pm-knowledge-upkeep` (Islestone module
            // 6.5b2). The first carries one: an index that is open with no store or no
            // embedding service, and a service that failed three times in a row, are
            // errors that are not retried, since the next quarter hour tries again; a
            // closed index, a workspace that lost the module and one that waits its turn
            // are PASSED in words. The second refuses nothing.
            // 133 on 2026-12-26: the virus rescan went with the virus check.
            // 135 since `pm-status-report-draft` and `pm-status-report-send` (Islestone
            // module 7.4c). The second carries its outcome as `status`: a report that could
            // not be sent is an error, tried again; one sent already, and a closed switch,
            // are PASSED in words. The first carries counts: a draft that could not be
            // started is an error too, and a report whose writer may no longer write it is
            // held, which its card says, and counts as skipped.
            // 136 since `stored-upload-finish`, which carries the upload's outcome
            // as `status` and reports ERROR on a FAILED one.
            // 137 since `pm-workspace-export` (Islestone module 8.3a), which carries its
            // outcome as `status`: an export given up after several runs is an error that is
            // not retried, since it is over; one whose asker may not export any more, a
            // closed switch and one that goes on in another run are PASSED in words.
            // 138 since `module-weekly-numbers` (Islestone module 9.1), which refuses nothing:
            // a workspace that could not be read is counted as skipped, and a run that could
            // read none throws and is tried again.
            // 139 since `pm-access-cleanup` (Islestone module 8.4d), which refuses nothing: a
            // project whose clean-up failed counts as skipped, the run then throws, and its
            // mark stands for the next one.
            // 141 since `audit-dataset-import` and `audit-dataset-sweep` (Infleqt Audit
            // 6b). The first carries one: an import that FAILED is an error no
            // retry changes, a client's file that was REFUSED is the job done, and
            // one that waits its turn is put back. The second refuses nothing.
            // One fewer on 2026-12-26: `evidence-import` and `nis2-external-unpack` report
            // through one call, which says ERROR on a FAILED import.
            // 141 since `audit-dataset-summarise` (Infleqt Audit 6d), which carries one:
            // a summary that FAILED is an error, and the sweep asks for it again.
            // 143 since `erp-unconfirmed-effect-watch` and `erp-authority-check`
            // (Inflect Business P27), which refuse nothing: an effect without an
            // answer, or records that disagree, become a task.
            // 144 since `company-papers-sweep` (Inflect Business P38), which
            // refuses nothing: a paper given to an Owner and a bell already
            // rung are counted, and a workspace that failed throws at the end.
            callSites: 144,
            carryingASignal: 33,
            withoutASignal: 111,
        });
    });

    it('the walk agrees with a hand count on two known sites', () => {
        // Proves the depth walk counts ARGUMENTS and not commas. `details` on
        // both of these is a multi-key object literal, so a comma-counting
        // implementation would report far more than eight.
        const pull = sites.find((s) => s.jobName === 'legacy-access-pull');
        const reconcile = sites.find((s) => s.jobName === 'legacy-reconcile');
        expect(pull?.argCount).toBe(8);
        expect(reconcile?.argCount).toBe(8);
    });

    it('no signalling call site omits its outcome', () => {
        expect(offenders.map((s) => `${s.jobName} (${String(s.argCount)} args)`)).toEqual([]);
    });

    it('both halves of the legacy-access feature are in the signalling set', () => {
        // The pair that disagreed. Naming them keeps the regression specific:
        // if either stops carrying its status into `details`, this fails and
        // says which, rather than the count quietly dropping to 9.
        const names = signalling.map((s) => s.jobName);
        expect(names).toContain('legacy-access-pull');
        expect(names).toContain('legacy-reconcile');
    });

    it('NEGATIVE CONTROL — the detector catches a seven-argument signalling call', () => {
        // Without this the three assertions above are green on a detector that
        // can no longer detect anything. The synthetic source is the exact
        // shape of the #3591 defect: a refusal carried into `details`, no
        // eighth argument.
        const synthetic = `
            executorRegistry.register('made-up-job', async () => {
                const r = await runSomething();
                return makeResult('made-up-job', startedAt, startMs, r.n, r.n, 0, {
                    executionId: r.executionId,
                    status: r.status,
                    refusal: r.refusal,
                });
            });
        `;
        const found = callSites(synthetic);
        expect(found).toHaveLength(1);
        expect(found[0].jobName).toBe('made-up-job');
        expect(found[0].argCount).toBe(7);
        expect(found[0].carriesSignal).toBe(true);
    });

    it('NEGATIVE CONTROL — and does NOT flag a seven-argument call with no signal', () => {
        // The other direction, so the rule cannot drift into "every executor
        // must pass an outcome", which would be wrong for 44 of the 54.
        const synthetic = `
            return makeResult('a-dispatcher', startedAt, startMs, n, n, 0, {
                enqueued: n,
                tenantIds: ids,
            });
        `;
        const found = callSites(synthetic);
        expect(found).toHaveLength(1);
        expect(found[0].argCount).toBe(7);
        expect(found[0].carriesSignal).toBe(false);
    });
});
