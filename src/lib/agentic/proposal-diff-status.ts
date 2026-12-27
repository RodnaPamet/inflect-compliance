/**
 * The proposal diff's SHAPE and its reviewability rule, with no hashing.
 *
 * Split out of `proposal-diff.ts` (#3726) because `ProposalDiffPanel` is a
 * client component and needs only these: the types it renders and the
 * predicate it gates the approve control on. `proposal-diff.ts` computes the
 * base digest with `crypto`, and a client importing it shipped the
 * crypto-browserify polyfill to the proposals page for a hash the browser
 * never takes. `proposal-diff.ts` re-exports everything here, so the server
 * and the tests import from either.
 *
 * Keep this module free of Node built-ins: a client reaches it.
 * `tests/guards/client-reachable-modules-import-no-node-builtins.test.ts`
 * fails if it, or anything it imports, gains one.
 */
import type { ModuleProposalActionEntry, ModuleProposalActionId } from '@/lib/agentic/module-proposal-catalogue';
import type { ProcessMapPreview } from '@/lib/agentic/process-map-proposal';

/** What the review UI is being asked to render. See the header. */
export type ProposalDiffStatus =
    | 'CREATE'
    | 'UPDATE'
    | 'NO_CHANGES'
    | 'TARGET_MISSING'
    | 'PAYLOAD_UNREADABLE'
    /**
     * The proposal's KIND is one this release reads but does not approve
     * (#5053: `PROCESS_MAP` while `PROCESS_MAP_PROPOSALS_IMPLEMENTED` is false).
     * Nothing is wrong with the row - a newer container may have written it
     * mid-rollout - so it is not reported as unreadable. Not reviewable; the
     * row can still be rejected. Only `withheldProposalDiff` produces it;
     * `computeProposalDiff` never does.
     */
    | 'KIND_NOT_APPROVABLE';

/**
 * One field of the proposal, rendered.
 *
 * `before` is `null` for a CREATE and for an uncomputable base - those two are
 * distinguished by the diff's STATUS, never by squinting at a row. `after` is
 * the proposed value. Both are pre-rendered to strings here rather than in the
 * component, so the comparison that decides `changed` is the same comparison
 * the reviewer's eyes make: two rows that render identically are not "changed".
 */
export interface ProposalDiffField {
    field: string;
    before: string | null;
    after: string | null;
    changed: boolean;
    /**
     * Does the base RECORD carry this field at all?
     *
     * `before: null` answers two different questions with one word — "the record
     * holds null here" and "the record has no such field" — and `renderDiffValue`
     * maps `undefined` and `null` to the same `null`, so a payload key the base
     * does not have rendered as an ordinary null→value change. That is a diff
     * asserting the record HAS a field it does not, which is the one thing a
     * before/after column exists to be trusted about.
     *
     * Always `true` where there is no base to ask (CREATE, TARGET_MISSING) — the
     * status already carries that story, and a second `false` there would mean
     * something different from the one this flag is for.
     */
    baseHasField: boolean;
}

export interface ProposalDiff {
    status: ProposalDiffStatus;
    fields: ProposalDiffField[];
    /**
     * `sha256:<hex>` over the BASE the fields were computed against - the
     * fingerprint of what the reviewer was shown in the before-column.
     *
     * `null` for CREATE (there is no base) and for the two uncomputable
     * statuses (there is nothing to fingerprint). For an UPDATE it is the token
     * the approve path demands back: a reviewer consents to a specific delta
     * from a specific base, and an approval that cannot name the base it read
     * is an approval of whatever the row happens to say now.
     */
    baseDigest: string | null;
    /**
     * How many fields the payload carried that were actually COMPARED against a
     * base. Zero for a create (nothing to compare against) and zero for either
     * refusal (no comparison happened), so a caller can tell "compared and found
     * nothing" from "never compared" without re-deriving it from the status.
     */
    comparedFieldCount: number;
    /**
     * A PROCESS_MAP proposal's steps and arrows, with the per-step boxes the
     * server layout computed (#5053) — the boxes approval creates the map at.
     * Set only on a reviewable PROCESS_MAP diff; `fields` then carries just
     * the name and the description.
     */
    processMap?: ProcessMapPreview;
    /**
     * An EVIDENCE proposal's file (agent code execution, Step 5): which run
     * and which of its code files, so the review surfaces can show it (an
     * image inline) and link to the run. Set only on a reviewable EVIDENCE
     * diff; `fields` carries the title, description, name, size, hash and
     * controls.
     */
    evidenceFile?: ProposalEvidenceFile;
    /**
     * The module action whose approval does less than a reviewer may expect
     * (`ModuleProposalAction.explainsApproval`): the panel says what approving
     * does, from `agents.proposals.approvalNote.<id>`.
     */
    approvalNote?: ModuleProposalActionId;
    /**
     * A module proposal that its module draws itself
     * (`ModuleProposalAction.drawsReview`): the payload as the action's own schema
     * read it. `fields` holds the same in plain lines, which stand in until the
     * drawing is there. Set only on a reviewable diff.
     */
    modulePreview?: ModuleProposalPreviewData;
}

/** What a module's own drawing of its proposal is handed. */
export interface ModuleProposalPreviewData {
    readonly module: ModuleProposalActionEntry['module'];
    readonly action: string;
    readonly payload: Readonly<Record<string, unknown>>;
}

/** The file an EVIDENCE proposal names, as the review surfaces show it. */
export interface ProposalEvidenceFile {
    readonly runId: string;
    readonly artefactId: string;
    readonly fileName: string;
    /** `IMAGE` when the name claims a PNG, JPEG, GIF or WebP (the file route checks the bytes). */
    readonly display: 'IMAGE' | 'DOWNLOAD';
}

/** Statuses whose diff is a computed, trustworthy answer. */
const REVIEWABLE: readonly ProposalDiffStatus[] = ['CREATE', 'UPDATE', 'NO_CHANGES'];

/**
 * May a human approve this proposal?
 *
 * The predicate the review UI gates the approve control on, and the one the
 * approve usecase re-evaluates server-side. `NO_CHANGES` is deliberately TRUE:
 * the diff was computed and is being shown truthfully, and "the answer is
 * nothing" is an answer. The two refusals are FALSE because the reviewer would
 * be consenting to something nobody rendered - which is the entire failure this
 * module exists to prevent. `KIND_NOT_APPROVABLE` is FALSE because the approve
 * usecase would refuse the click anyway.
 */
export function isDiffReviewable(diff: Pick<ProposalDiff, 'status'>): boolean {
    return REVIEWABLE.includes(diff.status);
}
