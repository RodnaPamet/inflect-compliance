/**
 * THE REVIEW QUEUE RECORDS DECISIONS, NOT ATTENTION — and the report says so.
 *
 * `computeReviewQuality` declares `DIFF_EXPANSION` unobservable: nothing in the
 * product knows whether a reviewer looked at a proposal's content before
 * approving it. That declaration is rendered to admins on
 * `/agents/review-quality`, so it has to stay true. A stale "we cannot
 * tell you this" is worse than silence — it tells an operator not to look for
 * evidence that has since started existing.
 *
 * The three facts the declaration rests on are each asserted here, over the
 * live schema and the live source, so the declaration cannot outlive its own
 * reason:
 *
 *   1. `AgentProposal` has no column that could hold the answer.
 *   2. Nothing writes an audit action or an automation event naming a proposal
 *      being viewed, opened or expanded.
 *   3. The queue's own client renders the payload with no expand affordance, so
 *      there is no event to record even if something were listening.
 *
 * WHEN THIS GOES RED, THE FIX IS NOT TO LOOSEN IT. It means somebody added the
 * observation — good — and the same diff must drop `DIFF_EXPANSION` from
 * `UNOBSERVABLE_REVIEW_QUESTIONS`, teach the metrics engine to read it, and
 * delete the corresponding assertion here. The guard exists to make that a
 * package rather than three separate remembering-to-dos.
 *
 * This is deliberately NOT a check that a markdown file mentions the words. It
 * reads the schema, the source and the exported constant.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { repoRelativeFiles, REPO_ROOT } from '../helpers/repo-files';
import { parseSchemaModels } from '../helpers/prisma-schema-models';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';
import {
    UNOBSERVABLE_REVIEW_QUESTIONS,
    computeReviewQuality,
} from '@/lib/agentic/automation-bias';

/** Column-name fragments that would mean "somebody looked at this row". */
const ATTENTION_COLUMN = /^(viewed|opened|seen|read|expanded|inspected)/i;

/**
 * An audit action or automation event naming attention on a proposal.
 *
 * Anchored on the two vocabularies the repo actually uses for these strings:
 * SHOUTY_SNAKE audit actions (`AGENT_PROPOSAL_APPROVED`) and dotted automation
 * event keys (`agent.proposal.approved`). A verb list rather than a free
 * substring, so the pattern cannot be satisfied by prose.
 */
const ATTENTION_EVENT =
    /(?:PROPOSAL_(?:VIEWED|OPENED|SEEN|READ|EXPANDED|INSPECTED))|(?:proposal\.(?:viewed|opened|seen|read|expanded|inspected))/;

describe('the declaration that diff expansion is unobservable rests on live facts', () => {
    it('is what the engine actually returns, not a comment about it', () => {
        // Imported, not grepped: the value the surface renders IS the subject.
        expect([...UNOBSERVABLE_REVIEW_QUESTIONS]).toEqual(['DIFF_EXPANSION']);
        expect(computeReviewQuality([]).unobservable).toEqual(['DIFF_EXPANSION']);
    });

    it('AgentProposal carries no column that could hold the answer', () => {
        const model = parseSchemaModels().find((m) => m.name === 'AgentProposal');
        // A missing model here would make every assertion below vacuous.
        expect(model).toBeDefined();
        const attention = (model?.scalarFieldNames ?? []).filter((f) => ATTENTION_COLUMN.test(f));
        expect(attention).toEqual([]);
        // The paired positive: the columns the report DOES stand on are present,
        // so a rename that emptied the model would fail here rather than pass
        // as "no attention columns found".
        expect(model?.scalarFieldNames).toEqual(
            expect.arrayContaining(['reviewedByUserId', 'reviewedAt', 'createdAt', 'status']),
        );
    });

    it('nothing in src/ records a proposal being viewed, opened or expanded', () => {
        const offenders = repoRelativeFiles()
            .filter((rel) => rel.startsWith('src/') && /\.tsx?$/.test(rel))
            .filter((rel) => {
                // Comments masked at the read seam: this guard's own prose, and
                // any doc comment discussing the gap, must not satisfy a check
                // about code.
                const code = codeOf(readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
                return ATTENTION_EVENT.test(code);
            });
        expect(offenders).toEqual([]);
    });

    it('the queue renders the payload with nothing to expand', () => {
        // The third fact, and the one a UI change is most likely to move: an
        // expand affordance is the point at which an expansion event becomes
        // recordable at all. Asserted over the queue client's CODE.
        // BOUND to the component declaration, not the whole file. A whole-file
        // read here would let a `<details>` in a neighbouring helper satisfy —
        // or, on the negative assertions, be forbidden by — a claim about the
        // queue's own render. It is also the shape both assertion-reach
        // ratchets ask for.
        const client = codeOf(
            functionBodyOf(
                readFileSync(
                    path.join(
                        REPO_ROOT,
                        'src/app/t/[tenantSlug]/(app)/agents/proposals/AgentProposalsClient.tsx',
                    ),
                    'utf8',
                ),
                'AgentProposalsClient',
            ),
        );
        // The grounding for "unobservable" CHANGED under this guard while it was
        // being written, and the new grounding is stronger.
        //
        // It used to be "the queue renders `JSON.stringify(payload, null, 2)` in
        // a plain <pre>, so there is nothing to expand" — a claim about an opaque
        // blob. The diff work removed that blob entirely: `payloadJson` no longer
        // reaches the browser, and a field-level diff is rendered in its place.
        //
        // Expansion is STILL unobservable, and now for a better reason. The diff
        // is not collapsible and the approve control is a CHILD of the panel that
        // renders it, so there is no state in which a reviewer has reached the
        // button without the diff being on screen — and therefore no expansion
        // EVENT that could be recorded. A metric counting "approved without
        // expanding" would be counting something that cannot happen.
        //
        // What must stay true is the absence of a disclosure primitive: wrap the
        // diff in an <Accordion> or a <details> and the un-expanded approval
        // becomes reachable again, at which point this declaration is false and
        // the metric it excuses has to be built.
        expect(client).toContain('<ProposalDiffPanel');
        expect(client).not.toContain('JSON.stringify(payload');
        expect(client).not.toContain('<Accordion');
        expect(client).not.toContain('<details');
    });

    it('the CANVAS panel renders the same diff with nothing to expand either', () => {
        // THE SECOND MOUNT (#3472). The declaration above — "expansion is
        // unobservable, because the approve control is a child of the panel
        // that renders the diff" — is a claim about the CODE, and it was true
        // of the one surface that existed when it was written. A canvas panel
        // that wrapped the same component in a `<details>` would make the
        // un-expanded approval reachable again on a surface this guard was
        // not looking at, and the metric this file excuses would quietly be
        // owed after all.
        //
        // So the claim is re-checked per surface rather than once. It is also
        // why the component MOVED out of the proposals route directory: two
        // copies of it would make the invariant unenforceable here, because
        // there would be no single file whose shape carries it.
        // BOUND TO THE COMPONENT, not the file — the same shape the assertion
        // above uses on the queue client, and for the reason its comment
        // gives: a whole-file read would let a `<details>` in a neighbouring
        // helper satisfy, or be forbidden by, a claim about this panel's own
        // render. It is also what keeps the site ANALYSABLE to
        // `assertion-needle-uniqueness-ratchet` — a `path.join` subject
        // resolves to no constant path and becomes a blind spot the ratchet
        // counts, which is what these four assertions did when first written.
        const panel = codeOf(
            functionBodyOf(
                readFileSync(
                    path.join(REPO_ROOT, 'src/components/processes/CheckpointReviewPanel.tsx'),
                    'utf8',
                ),
                'CheckpointReviewPanel',
            ),
        );
        expect(panel).toContain('<ProposalDiffPanel');
        expect(panel).not.toContain('JSON.stringify(payload');
        expect(panel).not.toContain('<Accordion');
        expect(panel).not.toContain('<details');
        // And it never receives the payload to stringify in the first place:
        // `getRunCheckpointReview` reads `payloadJson` for the diff builder
        // and does not carry it into the projection.
        const usecase = codeOf(
            functionBodyOf(
                readFileSync(
                    path.join(REPO_ROOT, 'src/app-layer/usecases/run-checkpoint-review.ts'),
                    'utf8',
                ),
                'getRunCheckpointReview',
            ),
        );
        // Present ONCE, in the `select` — not in the returned object. Counted,
        // because "it appears" cannot tell a read from a leak.
        expect(usecase.match(/payloadJson/g) ?? []).toHaveLength(1);
    });

    it("a module's own page renders the same diff with nothing to expand either", () => {
        // THE THIRD MOUNT (Islestone module 6.3e): what a module's agent
        // proposed, on the module's page. The review holds the same diff panel,
        // and the page that mounts it folds its EARLIER SESSIONS away, so what
        // waits for a decision has a section of its own outside that fold.
        const review = codeOf(
            functionBodyOf(
                readFileSync(
                    path.join(REPO_ROOT, 'src/components/agentic/ModuleProposalReview.tsx'),
                    'utf8',
                ),
                'ModuleProposalReview',
            ),
        );
        expect(review).toContain('<ProposalDiffPanel');
        expect(review).not.toContain('JSON.stringify(payload');
        expect(review).not.toContain('<Accordion');
        expect(review).not.toContain('<details');
        const page = readFileSync(
            path.join(REPO_ROOT, 'src/components/pm/work-items/detail/DelegatePanel.tsx'),
            'utf8',
        );
        const waiting = codeOf(functionBodyOf(page, 'WaitingProposals'));
        expect(waiting).toContain('<ModuleProposalReview');
        expect(waiting).not.toContain('<Accordion');
        expect(waiting).not.toContain('<details');
        // The section stands before the fold, once, and nowhere inside it.
        const panel = codeOf(functionBodyOf(page, 'DelegatePanel'));
        expect(panel.match(/<WaitingProposals/g) ?? []).toHaveLength(1);
        expect(panel.indexOf('<WaitingProposals')).toBeLessThan(panel.indexOf('<details'));
        expect(codeOf(page).match(/<ModuleProposalReview/g) ?? []).toHaveLength(1);
    });

    it("the assistant's answer renders the same diff with nothing to expand either", () => {
        // THE FOURTH MOUNT (Islestone module 6.4c): what the assistant proposed,
        // below its answer, for the person who asked. The card holds the same
        // review, and neither it nor the turn it stands in folds anything away.
        const file = readFileSync(
            path.join(REPO_ROOT, 'src/components/pm/assistant/AnswerSuggestions.tsx'),
            'utf8',
        );
        const card = codeOf(functionBodyOf(file, 'AnswerSuggestions'));
        expect(card.match(/<ModuleProposalReview/g) ?? []).toHaveLength(1);
        expect(card).not.toContain('<Accordion');
        expect(card).not.toContain('<details');
        const turn = codeOf(
            functionBodyOf(
                readFileSync(
                    path.join(REPO_ROOT, 'src/components/assistant/AssistantSheet.tsx'),
                    'utf8',
                ),
                'AssistantTurnView',
            ),
        );
        expect(turn).toContain('proposed.cards.map(');
        expect(turn).not.toContain('<Accordion');
        expect(turn).not.toContain('<details');
    });
});
