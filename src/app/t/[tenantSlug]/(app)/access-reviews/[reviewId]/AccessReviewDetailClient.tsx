'use client';

/**
 * Epic G-4 — Access Review detail / reviewer page.
 *
 * The reviewer's working surface — every snapshot subject is one
 * row in a table with:
 *   • Subject identity (name + email)
 *   • Snapshot role at campaign creation (frozen evidence)
 *   • Live role today (changes if anyone updated the membership
 *     after snapshot)
 *   • Last sign-in (latest UserSession.createdAt across all of the user's sessions, #5106)
 *   • Decision dropdown — CONFIRM / REVOKE / MODIFY
 *   • Decision-aware modal for MODIFY's `modifiedToRole` + notes
 *
 * Permission gating in this component:
 *   - Only the assigned reviewer (ctx.userId === review.reviewerUserId)
 *     OR an admin can submit decisions — and nobody on the row whose
 *     subject is themselves (#4130); that row says why instead.
 *   - Only an admin can press "Close campaign", or produce a closed
 *     campaign's evidence PDF again when it failed at close (#4130).
 *   - Only a caller who may create campaigns can change an open
 *     campaign's reviewer or due date (#4130).
 *   - Anyone with read can browse + download the evidence PDF when
 *     the campaign is CLOSED, and read each decision's justification.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useSWRConfig } from 'swr';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { useEntityListIds } from '@/lib/hooks/use-entity-list-ids';
import { StatusBadge } from '@/components/ui/status-badge';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress-bar';
import { Modal } from '@/components/ui/modal';
import { FormField } from '@/components/ui/form-field';
import { UserCombobox } from '@/components/ui/user-combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { DataTable, createColumns } from '@/components/ui/table';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { OverflowAction } from '@/components/layout/PageActions';
import { CAMPAIGN_MODIFY_ROLES, TENANT_ROLES, type CampaignModifyRole } from '@/lib/roles';
import { apiErrorMessage } from '@/lib/api-error';
import { MEMBER_DECISION_REFUSAL } from '@/lib/access-review/member-decision-rules';
import { TextButton } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import { LeaverAccessNotice } from '@/components/members/LeaverAccessNotice';
import {
    AGENT_CAMPAIGNS_IMPLEMENTED,
    campaignSettingsEditable,
    readAgentSubjectSnapshot,
    scopeLabelKey,
    subjectTableOf,
    type StoredAccessReviewScope,
    isMemberScope,
} from '@/lib/access-review/scope';
import { frozenCampaignCoverage } from '@/lib/legacy-access/coverage';

/**
 * The roles a MODIFY decision may target — a writer's list, because closing the
 * campaign writes the target to the membership. Neither AI_ADMIN (#3699) nor
 * OWNER (#3727) is offered: a campaign never promotes anybody to either, and the
 * API refuses both. No custom role is offered either; a MODIFY sets a built-in
 * role only (#3727).
 */
const MODIFY_TARGET_ROLES = CAMPAIGN_MODIFY_ROLES;
type ModifyTargetRole = CampaignModifyRole;
/** A role a row can CARRY — a reader's type, so AI_ADMIN included. */
type Role = (typeof TENANT_ROLES)[number];
type DecisionType = 'CONFIRM' | 'REVOKE' | 'MODIFY';
type Status = 'OPEN' | 'IN_REVIEW' | 'CLOSED';

interface DecisionRow {
    id: string;
    subjectUserId: string;
    subjectUser: { id: string; email: string; name: string | null };
    snapshotRole: Role;
    snapshotMembershipStatus: string;
    decision: DecisionType | null;
    decidedAt: string | Date | null;
    decidedBy: { id: string; email: string; name: string | null } | null;
    notes: string | null;
    modifiedToRole: Role | null;
    executedAt: string | Date | null;
    membership: {
        id: string;
        role: Role;
        status: string;
    } | null;
}

/**
 * Step 5a — a CONNECTED_APP subject.
 *
 * These rows were already in the database and already decidable through
 * `/connected-decisions`, and this page rendered none of them: it reads
 * `review.decisions`, which holds MEMBER rows only. So a connected campaign
 * showed an empty subject table — and, because the Close button's gate was
 * `decided !== decisionsTotal`, an empty table meant `0 !== 0`, which is
 * false, which ENABLED Close. A connected campaign could be closed with every
 * one of its subjects undecided, from a page that showed no subjects.
 */
interface ConnectedSnapshot {
    provider?: string;
    email?: string;
    displayName?: string | null;
    isAdmin?: boolean;
    mfaEnrolled?: boolean;
    /**
     * A LEGACY_APP subject's snapshot (`access-review-legacy.ts`) carries the
     * application's own privilege flag instead of `isAdmin`, and no MFA state:
     * a legacy access table does not report one.
     */
    isPrivileged?: boolean | null;
    groups?: unknown;
    connectionId?: string;
    externalUserId?: string;
    /** Read-only HR context, or null when the account is linked to no worker. */
    hr?: {
        employeeId: string;
        fullName: string;
        workEmail: string;
        employmentStatus: string;
        department: string | null;
        jobTitle: string | null;
        managerName: string | null;
        managerEmail: string | null;
        matchMethod: string;
        contradicted: boolean;
    } | null;
}

interface ConnectedDecisionRow {
    id: string;
    subjectRef: string;
    decision: DecisionType | null;
    decidedAt: string | Date | null;
    decidedBy: { id: string; email: string; name: string | null } | null;
    notes: string | null;
    executedAt: string | Date | null;
    /**
     * Prisma types this `JsonValue`, which genuinely admits a string, a number
     * and an array — the column has no schema. Declaring the narrow object
     * shape here and asserting it at the boundary would be a lie the compiler
     * believes; `readSnapshot` narrows instead.
     */
    snapshotJson: unknown;
    /** The account is the viewer's own, so somebody else decides it. */
    isViewersOwn?: boolean;
}

/**
 * Narrow a `snapshotJson` to the shape the table reads, degrading to `{}`.
 *
 * A snapshot that is not a JSON object cannot describe an account, and the
 * columns already have a fallback for every field — the account cell falls back
 * to `subjectRef`, HR renders "no linked worker". So degrading renders a row
 * that is honest about knowing nothing, rather than throwing and taking the
 * whole campaign page down over one malformed row.
 */
function readSnapshot(value: unknown): ConnectedSnapshot {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as ConnectedSnapshot;
    }
    return {};
}

// ─── #3674 — an AGENT campaign's packs, narrowings and sample ──────────

type NarrowingOutcome = 'PENDING' | 'ACCEPTED' | 'REJECTED';
type SampleOutcome = 'PENDING' | 'CONCURRED' | 'DISSENTED' | 'INDETERMINATE';

interface AgentPackRow {
    id: string;
    decisionId: string;
    agentId: string;
    preparedByRunId: string;
    /** The registered agent whose run prepared it — never `agentId` itself — or null when a person did. */
    preparedByAgentId: string | null;
    /** `AGENT_RUN`, or `PERSON_STATIC_SELF_PACK` for the preparer's own pack prepared by a person. */
    preparationBasis: string;
    windowStart: string;
    windowEnd: string;
    sectionsJson: unknown;
    contentHash: string;
    preparedAt: string;
}

interface AgentNarrowingRow {
    id: string;
    decisionId: string;
    packId: string;
    grantId: string;
    toolName: string;
    grantedByUserId: string;
    grantedAt: string;
    basis: string;
    outcome: NarrowingOutcome;
    decidedAt: string | null;
    decidedByUserId: string | null;
    executedAt: string | null;
    executionResult: string | null;
}

/** Agent Pay 1.4 (#5333) — a proposed withdrawal of the agent's spending authority. */
type SpendingWithdrawalGround =
    | 'EXPIRED_BY_WINDOW_END'
    | 'SUSPENDED_AFTER_KILL'
    | 'NEVER_REVIEWED'
    | 'EXPIRES_DURING_CAMPAIGN'
    | 'NO_PAYMENT_ABILITY_CONFIRMED';
type SpendingWithdrawalResult =
    | 'ENVELOPE_WITHDRAWN'
    | 'ENVELOPE_ALREADY_WITHDRAWN'
    | 'ENVELOPE_REDECLARED'
    | 'ENVELOPE_ABSENT';
const SPENDING_WITHDRAWAL_GROUNDS: readonly SpendingWithdrawalGround[] = [
    'EXPIRED_BY_WINDOW_END', 'SUSPENDED_AFTER_KILL', 'NEVER_REVIEWED',
    'EXPIRES_DURING_CAMPAIGN', 'NO_PAYMENT_ABILITY_CONFIRMED',
];
const SPENDING_WITHDRAWAL_RESULTS: readonly SpendingWithdrawalResult[] = [
    'ENVELOPE_WITHDRAWN', 'ENVELOPE_ALREADY_WITHDRAWN', 'ENVELOPE_REDECLARED', 'ENVELOPE_ABSENT',
];
type SpendingRail = 'AGENT_PAY_TOKEN' | 'AP4M' | 'OTHER';
const SPENDING_RAILS: readonly SpendingRail[] = ['AGENT_PAY_TOKEN', 'AP4M', 'OTHER'];

interface AgentSpendingWithdrawalRow {
    id: string;
    decisionId: string;
    packId: string;
    rail: string;
    declaredAt: string;
    statusAtPack: string;
    expiresAt: string;
    grounds: string[];
    outcome: NarrowingOutcome;
    decidedAt: string | null;
    decidedByUserId: string | null;
    executedAt: string | null;
    executionResult: string | null;
    ownerTaskId: string | null;
}

interface AgentSampleRow {
    id: string;
    decisionId: string;
    samplingEpoch: string;
    sampledAt: string;
    outcome: SampleOutcome;
    dissentCodes: string[];
    reviewedByUserId: string | null;
    reviewedAt: string | null;
}

/**
 * A background preparation of a large campaign's packs (#5317), as the packs
 * route reads it off the queue; null when there is none to show.
 */
type AgentPackPreparation =
    | { state: 'QUEUED' | 'RUNNING'; done: number; total: number | null }
    | { state: 'FAILED'; reason: string | null }
    | { state: 'UNKNOWN' };

/** How often the page re-reads a preparation that is queued or running. */
const PREPARATION_POLL_MS = 3000;

function preparationIsLive(p: AgentPackPreparation | null | undefined): boolean {
    return p?.state === 'QUEUED' || p?.state === 'RUNNING';
}

interface AgentPacksResponse {
    packs: AgentPackRow[];
    narrowings: AgentNarrowingRow[];
    /** Agent Pay 1.4 — absent from a response that predates it, which reads as none. */
    spendingWithdrawals?: AgentSpendingWithdrawalRow[];
    samples: AgentSampleRow[];
    /** Absent from a response that predates it, which reads as none. */
    preparation?: AgentPackPreparation | null;
    evidence: {
        fileRecordId: string;
        storedSha256: string | null;
        recomputedSha256: string;
        matches: boolean;
    } | null;
}

/** Mirrors `RECERT_SAMPLE_DISSENT_CODES`; the server refuses any other. */
const RECERT_DISSENT_CODES = [
    'ACCESS_SHOULD_HAVE_BEEN_REVOKED',
    'NARROWING_SHOULD_HAVE_BEEN_ACCEPTED',
    'NARROWING_SHOULD_HAVE_BEEN_REJECTED',
    'DECISION_NOT_SUPPORTED_BY_PACK',
    'OWNERSHIP_OR_REMIT_NOT_QUESTIONED',
] as const;

interface PackSummary {
    grants: number;
    unusedGrants: number;
    /** Tools an Owner lets the agent use without an approval. */
    withoutApproval: number;
    harnessLevel: string | null;
    harnessDrift: string | null;
    guardFlags: number;
    breakerTripped: boolean;
    kills: number;
    /**
     * Spending envelopes the agent holds (not withdrawn) and how many of them
     * nobody but the declarer has reviewed (Agent Pay Phase 1.4, #5333). Zero
     * for a pack filed before the section, which could not tell.
     */
    spendingEnvelopes: number;
    spendingUnreviewed: number;
    /** The rails of those envelopes, in the pack's order. */
    spendingRails: SpendingRail[];
    /**
     * The sections whose read hit its cap (#5317), in the order shown. A
     * capped section is not every row, and the reviewer must not read it as
     * if it were. A pack filed before a flag existed carries no key, which
     * reads as not capped: that read could not tell.
     */
    truncated: Array<'grants' | 'timeBounded' | 'kills'>;
}

/**
 * The few figures the subject table shows from a pack's sections. Degrades to
 * zeros field by field, as `readAgentSubjectSnapshot` does, so one malformed
 * pack cannot take the page down; the hash beside it is what vouches for the
 * stored sections, not this summary.
 */
function readPackSummary(value: unknown): PackSummary {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const grants = Array.isArray(v.grants) ? (v.grants as Array<Record<string, unknown>>) : [];
    const harness = v.harness && typeof v.harness === 'object' ? (v.harness as Record<string, unknown>) : {};
    const flags = v.guardFlags && typeof v.guardFlags === 'object' ? Object.values(v.guardFlags as Record<string, unknown>) : [];
    const breaker = v.breaker && typeof v.breaker === 'object' ? (v.breaker as Record<string, unknown>) : null;
    const spending = Array.isArray(v.spendingAuthority)
        ? (v.spendingAuthority as Array<Record<string, unknown>>).filter((e) => e && typeof e === 'object')
        : [];
    return {
        grants: grants.length,
        unusedGrants: grants.filter((g) => g.lastCalledAt === null && g.heldForWholeWindow === true).length,
        withoutApproval: grants.filter((g) => Boolean(g.withoutApproval)).length,
        harnessLevel: typeof harness.level === 'string' ? harness.level : null,
        harnessDrift: typeof harness.drift === 'string' ? harness.drift : null,
        guardFlags: flags.reduce<number>((n, x) => n + (typeof x === 'number' ? x : 0), 0),
        breakerTripped: breaker?.trippedInWindow === true,
        kills: Array.isArray(v.killEngagements) ? v.killEngagements.length : 0,
        spendingEnvelopes: spending.filter((e) => e.status !== 'WITHDRAWN').length,
        spendingUnreviewed: spending.filter((e) => e.unreviewed === true).length,
        spendingRails: spending
            .filter((e) => e.status !== 'WITHDRAWN')
            .map((e) => SPENDING_RAILS.find((r) => r === e.rail))
            .filter((r): r is SpendingRail => r !== undefined),
        truncated: [
            ...(v.grantsTruncated === true ? (['grants'] as const) : []),
            ...(v.timeBoundedTruncated === true ? (['timeBounded'] as const) : []),
            ...(v.killsTruncated === true ? (['kills'] as const) : []),
        ],
    };
}

/** The note for each capped section, by message key. */
const TRUNCATED_SECTION_MESSAGE = {
    grants: 'agentPackGrantsTruncated',
    timeBounded: 'agentPackTimeBoundedTruncated',
    kills: 'agentPackKillsTruncated',
} as const;

/**
 * A request the server refused, worded for the person (#4699): the named
 * reason in their language when the page knows it, else the server's
 * message, else the action's own sentence. Never "HTTP 409".
 */
class AccessReviewRefusal extends Error {}

type Translate = (key: string) => string;

export function refusalText(t: Translate & { has?: (key: string) => boolean }, body: unknown, fallback: string): string {
    const reason = (body as { error?: { details?: { reason?: unknown } } } | null)?.error?.details?.reason;
    if (typeof reason === 'string' && KNOWN_REFUSALS.has(reason) && (t.has?.(`refused.${reason}`) ?? false)) {
        return t(`refused.${reason}`);
    }
    return apiErrorMessage(body, fallback);
}

const KNOWN_REFUSALS: ReadonlySet<string> = new Set<string>(Object.values(MEMBER_DECISION_REFUSAL));

/** The sentence for a caught error: a refusal's own, else the generic one. */
function caughtText(err: unknown, fallback: string): string {
    return err instanceof AccessReviewRefusal ? err.message : fallback;
}

async function postJson(url: string, describe: (body: unknown) => string, body?: unknown): Promise<void> {
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
        throw new AccessReviewRefusal(describe(await res.json().catch(() => null)));
    }
}

interface ReviewDetail {
    id: string;
    name: string;
    description: string | null;
    /** Every stored scope, AGENT included (#3674). */
    scope: StoredAccessReviewScope;
    status: Status;
    periodStartAt: string | Date | null;
    periodEndAt: string | Date | null;
    dueAt: string | Date | null;
    closedAt: string | Date | null;
    createdAt: string | Date;
    reviewerUserId: string;
    evidenceFileRecordId: string | null;
    reviewer: { id: string; email: string; name: string | null };
    createdBy: { id: string; email: string; name: string | null };
    closedBy: { id: string; email: string; name: string | null } | null;
    decisions: DecisionRow[];
    connectedDecisions: ConnectedDecisionRow[];
    /** The subject snapshot was cut off at the cap; the campaign covers a prefix. */
    snapshotTruncated: boolean;
    /**
     * #3674 — an AGENT campaign's subjects were withheld from this viewer: they
     * are register data, readable by the campaign's reviewer and by holders of
     * `admin.agent_registry`. Optional because only an AGENT campaign sets it.
     */
    subjectsRestricted?: boolean;
    lastSignInByUser: Record<string, string | Date>;
}

interface Props {
    tenantSlug: string;
    initialReview: ReviewDetail;
    currentUserId: string;
    isAdmin: boolean;
    /**
     * May change an open campaign's reviewer and due date: the PATCH route's
     * `access_reviews.create` AND the usecase's `canAdmin`, computed on the
     * server. Defaults to `isAdmin`, which is the same answer for every
     * built-in role.
     */
    canManage?: boolean;
    /**
     * May produce a closed campaign's evidence PDF again: the regenerate
     * route's `access_reviews.close` AND `canAdmin`. Defaults to `isAdmin`.
     */
    canRegenerateEvidence?: boolean;
    /**
     * May close the campaign: the close route's `access_reviews.close` AND the
     * usecase's `canAdmin`, computed on the server (#5313). Defaults to
     * `isAdmin`, the same answer for every built-in role.
     */
    canCloseCampaign?: boolean;
    /**
     * Holds `access_reviews.decide`, the key every decision route takes
     * (#5313). Every built-in role holds it; a custom role can drop it.
     */
    holdsDecide?: boolean;
    /**
     * Holds `admin.agent_registry`. A sampled agent decision is answered by
     * the campaign's reviewer or a holder of that key, never by `canAdmin`
     * (`recordAgentDecisionSampleOutcome`, #5274).
     */
    holdsAgentRegistry?: boolean;
}

const STATUS_VARIANT: Record<Status, 'warning' | 'info' | 'success'> = {
    OPEN: 'warning',
    IN_REVIEW: 'info',
    CLOSED: 'success',
};

const DECISION_VARIANT: Record<DecisionType, 'success' | 'error' | 'warning'> = {
    CONFIRM: 'success',
    REVOKE: 'error',
    MODIFY: 'warning',
};

export function AccessReviewDetailClient({
    tenantSlug,
    initialReview,
    currentUserId,
    isAdmin,
    canManage = isAdmin,
    canRegenerateEvidence = isAdmin,
    canCloseCampaign = isAdmin,
    holdsDecide = true,
    holdsAgentRegistry = false,
}: Props) {
    const t = useTranslations('accessReviews');
    // Roles, statuses and verdicts render through their labels (#4130), never
    // as the raw enum value (`IN_REVIEW`, `ADMIN`, `CONFIRM`): `statusLabels`,
    // `roleLabels` and `verdictLabels`. The role labels live under this
    // namespace rather than `roles`, so the file keeps the one translator
    // namespace the key guard can read.
    const { mutate: swrMutate } = useSWRConfig();
    const router = useRouter();
    const apiBase = `/api/t/${tenantSlug}/access-reviews/${initialReview.id}`;
    // The register reads its list through `useTenantSWR`, whose cache key is
    // the RESOLVED URL. Revalidating the bare `CACHE_KEYS` path hit no entry,
    // so the register kept its pre-change progress and reviewer (#5313).
    const listCacheKey = `/api/t/${tenantSlug}${CACHE_KEYS.accessReviews.list()}`;

    const reviewQuery = useTenantSWR<ReviewDetail>(
        CACHE_KEYS.accessReviews.detail(initialReview.id),
        { fallbackData: initialReview },
    );
    const review = reviewQuery.data!;

    const isReviewer = currentUserId === review.reviewerUserId;
    // #3674 — an AGENT campaign is decided and closed by the agent flow, under
    // rules the page mirrors below (the owner may not decide their own agent; a
    // subject waits for its pack and its narrowings). While the brake
    // (`AGENT_CAMPAIGNS_IMPLEMENTED`) is on the page is read-only, matching the
    // server, which refuses every act by name — showing a control that always
    // fails is worse than showing none.
    const isAgent = review.scope === 'AGENT';
    const agentActionsAvailable = !isAgent || AGENT_CAMPAIGNS_IMPLEMENTED;
    // #5313 — each follows the route's key as well as the usecase's tier: the
    // decision routes take `access_reviews.decide`, the close route
    // `access_reviews.close`.
    const canDecide = holdsDecide && (isReviewer || isAdmin) && review.status !== 'CLOSED' && agentActionsAvailable;
    const canClose = canCloseCampaign && review.status !== 'CLOSED' && agentActionsAvailable;
    // #4130 — the reviewer and the due date of an OPEN or IN_REVIEW campaign,
    // for every scope `campaignSettingsEditable` admits (not AGENT).
    const canEditSettings = canManage && review.status !== 'CLOSED' && campaignSettingsEditable(review.scope);
    // #4130 — a member campaign closed without its PDF (the close commits
    // before it renders the PDF, so a storage failure left none and nothing
    // could produce it). The member flow only: connected campaigns build theirs
    // in their own close.
    const canRegenerate =
        canRegenerateEvidence &&
        review.status === 'CLOSED' &&
        !review.evidenceFileRecordId &&
        subjectTableOf(review.scope) === 'MEMBER';

    // #107 READ side. The register publishes what it rendered; the fallback
    // to the list cache is left ENABLED here (a real `listKey`, not the
    // null-key shape) because this list endpoint is a genuine SWR resource in
    // the `CappedList` shape the hook already unwraps — so a campaign opened
    // by deep link or from a notification still gets server order, which for
    // an unfiltered, unsorted register is the same order the page shows.
    //
    // `accessReview` IS in the `ui.recordStepper` catalog (en + bg), so the
    // tooltips read the real phrase rather than the generic record one.
    const reviewIds = useEntityListIds(CACHE_KEYS.accessReviews.list());

    const [undoTarget, setUndoTarget] = useState<DecisionRow | null>(null);
    const [activeDecision, setActiveDecision] = useState<{
        target: DecisionTarget;
        type: DecisionType;
    } | null>(null);
    const [closing, setClosing] = useState(false);
    const [connectedError, setConnectedError] = useState<string | null>(null);
    const [editingSettings, setEditingSettings] = useState(false);
    const [regenerating, setRegenerating] = useState(false);
    const [regenerateError, setRegenerateError] = useState<string | null>(null);

    // ─── Progress over the subjects this campaign ACTUALLY has ──────────
    //
    // A campaign is one scope or the other, so exactly one of these two lists
    // is populated. Counting over both means the progress figure, the progress
    // bar and the Close gate all describe the same population, whichever scope
    // the campaign is — rather than describing member rows and silently
    // reporting 0/0 for a connected one.
    //
    // Which table holds the subjects is `SUBJECT_TABLE`'s answer, not a
    // comparison against one scope. It was `scope === 'CONNECTED_APP'`, so a
    // LEGACY_APP campaign — whose subjects are connected-decision rows keyed
    // `connectionId:accountKey` — fell through to the member roster, which is
    // always empty for it, and its detail page showed no subjects (#3716). An
    // AGENT campaign is CONNECTED too and is branched on first, below.
    const isConnected = subjectTableOf(review.scope) === 'CONNECTED';
    const isLegacy = review.scope === 'LEGACY_APP';
    const connectedRows = useMemo(() => review.connectedDecisions ?? [], [review.connectedDecisions]);
    const subjectCount = review.decisions.length + connectedRows.length;
    const decided =
        review.decisions.filter((d) => d.decision !== null).length +
        connectedRows.filter((d) => d.decision !== null).length;
    const decisionsTotal = subjectCount;
    const pct = subjectCount === 0 ? 0 : Math.round((decided / subjectCount) * 100);
    // ZERO IS NOT COMPLETE. `decided !== subjectCount` is false when both are
    // zero, so the old gate enabled Close on a campaign with no subjects at
    // all. A review over zero subjects evidences nothing, and the usecase now
    // refuses it too — this is the same rule stated where the operator sees it,
    // so the button is disabled rather than failing on press.
    const everySubjectDecided = subjectCount > 0 && decided === subjectCount;
    // #3325 — VERIFIED only when every frozen subject says so; a legacy
    // campaign with no subjects, or subjects frozen before coverage existed,
    // reads unverified. `frozenCampaignCoverage` is the evidence PDF's reader too.
    const legacyCoverageUnverified =
        isLegacy && frozenCampaignCoverage(connectedRows.map((r) => r.snapshotJson)) !== 'VERIFIED';

    // ─── #3674 — the AGENT campaign's packs, narrowings and sample ──────
    //
    // Read only by somebody the server will answer: the packs are register
    // data, narrowed to the reviewer or a holder of `admin.agent_registry`,
    // and a withheld campaign (`subjectsRestricted`) would only fetch a 403.
    // A preparation handed to the background job (#5317) is re-read until it
    // ends; nothing else on the packs read changes without a press here. A
    // NUMBER, set from the last read, rather than SWR's function form: SWR
    // asks the function only when it arms the next tick, and with no data at
    // mount it answers 0 and never arms one.
    const [preparationPollMs, setPreparationPollMs] = useState(0);
    const packsQuery = useTenantSWR<AgentPacksResponse>(
        isAgent && !review.subjectsRestricted ? `/access-reviews/${review.id}/agent-packs` : null,
        // `dedupingInterval` below the poll, or the default 5 s deduping
        // swallows every tick (see MonitorTab).
        {
            refreshInterval: preparationPollMs,
            dedupingInterval: PREPARATION_POLL_MS - 1000,
            onSuccess: (data) => setPreparationPollMs(preparationIsLive(data?.preparation) ? PREPARATION_POLL_MS : 0),
        },
    );
    const preparation = packsQuery.data?.preparation ?? null;
    const preparationLive = preparationIsLive(preparation);
    const packs = useMemo(() => packsQuery.data?.packs ?? [], [packsQuery.data]);
    const narrowings = useMemo(() => packsQuery.data?.narrowings ?? [], [packsQuery.data]);
    const samples = useMemo(() => packsQuery.data?.samples ?? [], [packsQuery.data]);
    const packByDecision = useMemo(() => new Map(packs.map((p) => [p.decisionId, p])), [packs]);
    const spendingWithdrawals = useMemo(() => packsQuery.data?.spendingWithdrawals ?? [], [packsQuery.data]);
    const pendingByDecision = useMemo(() => {
        const m = new Map<string, number>();
        for (const n of narrowings) if (n.outcome === 'PENDING') m.set(n.decisionId, (m.get(n.decisionId) ?? 0) + 1);
        return m;
    }, [narrowings]);
    // Agent Pay 1.4 — a subject waits for its spending withdrawals as for its
    // narrowings: the server refuses its verdict while either is pending.
    const pendingWithdrawalsByDecision = useMemo(() => {
        const m = new Map<string, number>();
        for (const w of spendingWithdrawals) if (w.outcome === 'PENDING') m.set(w.decisionId, (m.get(w.decisionId) ?? 0) + 1);
        return m;
    }, [spendingWithdrawals]);
    const pendingNarrowings = narrowings.filter((n) => n.outcome === 'PENDING').length;
    const pendingWithdrawals = spendingWithdrawals.filter((w) => w.outcome === 'PENDING').length;
    const agentRowById = useMemo(() => new Map(connectedRows.map((r) => [r.id, r])), [connectedRows]);
    // Every preparing agent is ACTIVE, so it is a subject too: its name is in a snapshot.
    const agentNameByAgentId = useMemo(() => {
        const m = new Map<string, string>();
        for (const r of connectedRows) {
            const snap = readAgentSubjectSnapshot(r.snapshotJson);
            if (snap) m.set(snap.agentId, snap.agentName ?? snap.agentId);
        }
        return m;
    }, [connectedRows]);
    /** The agent's frozen owner, from the subject's snapshot. */
    const ownerOf = useCallback(
        (decisionId: string): string | null =>
            readAgentSubjectSnapshot(agentRowById.get(decisionId)?.snapshotJson)?.ownerUserId ?? null,
        [agentRowById],
    );
    // An AGENT campaign closes only with every pack prepared and every
    // narrowing decided as well — the server's rule, stated where it is pressed.
    const agentCloseReady = !isAgent
        || (packs.length === subjectCount && pendingNarrowings === 0 && pendingWithdrawals === 0);
    const [agentBusy, setAgentBusy] = useState(false);

    const mutateReview = reviewQuery.mutate;
    const mutatePacks = packsQuery.mutate;

    // When a background preparation ends, the campaign it prepared is read
    // again: its packs came with the packs read, and the subjects beside them
    // are the review's.
    const wasPreparing = useRef(false);
    useEffect(() => {
        if (wasPreparing.current && !preparationLive) {
            void mutateReview();
            void swrMutate(listCacheKey);
        }
        wasPreparing.current = preparationLive;
    }, [preparationLive, mutateReview, swrMutate, listCacheKey]);
    const agentAct = useCallback(async (url: string, body?: unknown) => {
        setAgentBusy(true);
        setConnectedError(null);
        try {
            await postJson(url, (b) => refusalText(t, b, t('submitFailed')), body);
            await Promise.all([mutateReview(), mutatePacks()]);
            void swrMutate(listCacheKey);
        } catch (err) {
            setConnectedError(caughtText(err, t('unknownError')));
        } finally {
            setAgentBusy(false);
        }
    }, [mutateReview, mutatePacks, swrMutate, listCacheKey, t]);

    const decisionColumns = useMemo(
        () => createColumns<DecisionRow>([
            {
                id: 'subject',
                header: t('colSubject'),
                cell: ({ row }) => (
                    <div data-testid={`decision-row-${row.original.id}`}>
                        <div className="font-medium text-content-default">
                            {row.original.subjectUser.name || '—'}
                        </div>
                        <div className="text-xs text-content-muted">
                            {row.original.subjectUser.email}
                        </div>
                    </div>
                ),
            },
            {
                id: 'snapshotRole',
                header: t('colSnapshotRole'),
                cell: ({ row }) => (
                    <span className="text-sm">{t(`roleLabels.${row.original.snapshotRole}`)}</span>
                ),
            },
            {
                id: 'liveRole',
                header: t('colLiveRole'),
                cell: ({ row }) =>
                    row.original.membership ? (
                        <span className="text-sm">{t(`roleLabels.${row.original.membership.role}`)}</span>
                    ) : (
                        <span className="text-sm text-content-muted italic">{t('deleted')}</span>
                    ),
            },
            {
                id: 'lastSignIn',
                header: t('colLastSignIn'),
                cell: ({ row }) => {
                    const lastSignInAt =
                        review.lastSignInByUser[row.original.subjectUserId] ?? null;
                    return (
                        <span className="text-sm text-content-muted">
                            {lastSignInAt ? formatDate(lastSignInAt) : t('never')}
                        </span>
                    );
                },
            },
            {
                id: 'decision',
                header: t('colDecision'),
                cell: ({ row }) => {
                    const d = row.original;
                    // #4130 — nobody decides, changes or discards the verdict on
                    // their own access, and the server refuses it by name. The
                    // row says so rather than offering a control that fails.
                    const ownRow = d.subjectUserId === currentUserId;
                    if (d.decision) {
                        return (
                            <div className="flex items-center gap-tight">
                                <StatusBadge variant={DECISION_VARIANT[d.decision]}>
                                    {t(`verdictLabels.${d.decision}`)}
                                    {d.decision === 'MODIFY' && d.modifiedToRole
                                        ? ` → ${t(`roleLabels.${d.modifiedToRole}`)}`
                                        : ''}
                                </StatusBadge>
                                {/*
                                  UNDO, NOT "REVOKE" (#3269). `REVOKE` is one of the
                                  three VERDICTS and it is rendered in the badge
                                  immediately to the left of this control — it means
                                  "take this person's access away". The usecase behind
                                  this button is `revokeDecision`, which means "unwind
                                  the verdict I recorded". A control labelled Revoke
                                  sitting beside a REVOKE badge would invite exactly
                                  the wrong click on exactly the row where it is
                                  hardest to undo.

                                  Hidden once executed, matching the usecase's own gate:
                                  a closeout-executed row is an evidentiary fact and
                                  `revokeDecision` refuses it. Showing a control that
                                  always fails is worse than showing none.
                                */}
                                {canDecide && !d.executedAt ? (
                                    ownRow ? (
                                        <span
                                            className="text-xs text-content-muted"
                                            data-testid={`own-row-cannot-decide-${d.id}`}
                                        >
                                            {t('ownRowCannotDecide')}
                                        </span>
                                    ) : (
                                        <button
                                            type="button"
                                            className="text-xs text-content-muted underline hover:text-content"
                                            data-testid={`undo-decision-${d.id}`}
                                            onClick={() => setUndoTarget(d)}
                                        >
                                            {t('undoVerdict')}
                                        </button>
                                    )
                                ) : null}
                            </div>
                        );
                    }
                    if (canDecide && ownRow) {
                        return (
                            <span
                                className="text-xs text-content-muted"
                                data-testid={`own-row-cannot-decide-${d.id}`}
                            >
                                {t('ownRowCannotDecide')}
                            </span>
                        );
                    }
                    if (canDecide) {
                        return (
                            <select
                                className="input"
                                defaultValue=""
                                data-testid={`decision-select-${d.id}`}
                                onChange={(e) => {
                                    const v = e.target.value as DecisionType | '';
                                    if (v) setActiveDecision({ target: { kind: 'member', row: d }, type: v });
                                    e.target.value = '';
                                }}
                            >
                                <option value="" disabled>{t('decidePrompt')}</option>
                                <option value="CONFIRM">{t('confirmAccess')}</option>
                                <option value="REVOKE">{t('revokeAccess')}</option>
                                <option value="MODIFY">{t('modifyRole')}</option>
                            </select>
                        );
                    }
                    return (
                        <span className="text-xs text-content-muted">{t('pending')}</span>
                    );
                },
            },
            {
                // #4130 — the reviewer's justification. Recorded with every
                // verdict and shown nowhere until now; it is also in the
                // evidence PDF.
                id: 'notes',
                header: t('colNotes'),
                cell: ({ row }) => (
                    <NotesCell id={row.original.id} notes={row.original.notes} />
                ),
            },
        ]),
        [canDecide, currentUserId, review.lastSignInByUser, t],
    );


    /**
     * Record a verdict on a connected subject, through a dialog that collects
     * the justification (#4130).
     *
     * It used to post straight from the row: there is no target role to
     * collect — a directory account has no tenant role, and MODIFY here means
     * "adjust this account in the identity provider", which
     * `closeConnectedAccessReview` turns into a remediation task. But there IS
     * a justification, which the API accepts and the evidence PDF prints, and
     * posting from the row meant no connected verdict could ever carry one.
     */
    const openConnectedDecision = (row: ConnectedDecisionRow, type: DecisionType) => {
        setConnectedError(null);
        const snap = readSnapshot(row.snapshotJson);
        setActiveDecision({
            target: { kind: 'connected', row, label: snap.displayName || snap.email || row.subjectRef },
            type,
        });
    };

    /** Produce a closed member campaign's missing evidence PDF (#4130). */
    const regenerateEvidence = async () => {
        setRegenerating(true);
        setRegenerateError(null);
        try {
            await postJson(`${apiBase}/evidence/regenerate`, (b) => refusalText(t, b, t('unknownError')));
            await reviewQuery.mutate();
        } catch (err) {
            setRegenerateError(caughtText(err, t('unknownError')));
        } finally {
            setRegenerating(false);
        }
    };

    // ─── Step 5a — the CONNECTED_APP subject table ──────────────────────
    //
    // Deliberately a SEPARATE column set rather than a widened `DecisionRow`:
    // a directory account and a tenant membership share almost no columns. The
    // member table shows snapshot role vs LIVE role and last activity in the
    // product; a directory account has no membership to compare against and no
    // product activity. What a reviewer needs instead is who the account
    // belongs to according to HR, whether MFA is on, and whether the HR link
    // is still believed.
    const connectedColumns = useMemo(
        () => createColumns<ConnectedDecisionRow>([
            {
                id: 'account',
                header: t('colAccount'),
                cell: ({ row }) => {
                    const snap = readSnapshot(row.original.snapshotJson);
                    return (
                        <div data-testid={`connected-row-${row.original.id}`}>
                            <div className="font-medium text-content-default">
                                {snap.displayName || snap.email || row.original.subjectRef}
                            </div>
                            <div className="text-xs text-content-muted">
                                {snap.email ?? row.original.subjectRef}
                                {snap.provider ? ` · ${snap.provider}` : ''}
                            </div>
                        </div>
                    );
                },
            },
            {
                id: 'directoryPosture',
                header: t('colSnapshotRole'),
                cell: ({ row }) => {
                    const snap = readSnapshot(row.original.snapshotJson);
                    // A legacy subject is an APPLICATION account: it has a
                    // privilege flag and no directory role, and its source
                    // reports no MFA. Rendering it through the directory
                    // branch would print "MFA not enrolled" on every row — a
                    // finding the snapshot never made. A privilege flag the
                    // application did not report renders as unknown, not as
                    // "standard": absence is not evidence of either.
                    if (isLegacy) {
                        return (
                            <div className="text-sm">
                                {snap.isPrivileged === true
                                    ? t('appPrivileged')
                                    : snap.isPrivileged === false
                                      ? t('appStandard')
                                      : <span className="text-content-muted">—</span>}
                            </div>
                        );
                    }
                    return (
                        <div className="text-sm">
                            <div>{snap.isAdmin ? t('directoryAdmin') : t('directoryUser')}</div>
                            {typeof snap.mfaEnrolled === 'boolean' ? (
                                <div className="text-xs text-content-muted">
                                    {snap.mfaEnrolled ? t('mfaEnrolled') : t('mfaMissing')}
                                </div>
                            ) : null}
                        </div>
                    );
                },
            },
            {
                id: 'hr',
                header: t('colHrContext'),
                cell: ({ row }) => {
                    const hr = readSnapshot(row.original.snapshotJson).hr ?? null;
                    if (!hr) {
                        // An unlinked account is a REVIEWABLE fact, not missing
                        // data: it is a service account, a contractor the HR
                        // feed does not carry, or an unreconciled one. Saying
                        // "—" would read as "we did not look".
                        return (
                            <span className="text-xs text-content-muted italic">
                                {t('hrUnlinked')}
                            </span>
                        );
                    }
                    return (
                        <div className="text-sm">
                            <div>{hr.fullName}</div>
                            <div className="text-xs text-content-muted">
                                {hr.employmentStatus}
                                {hr.department ? ` · ${hr.department}` : ''}
                            </div>
                            {hr.managerName ? (
                                <div className="text-xs text-content-muted">
                                    {t('hrManager', { name: hr.managerName })}
                                </div>
                            ) : null}
                            {hr.contradicted ? (
                                <div className="text-xs font-medium text-content-warning">
                                    {t('hrContradicted')}
                                </div>
                            ) : null}
                        </div>
                    );
                },
            },
            {
                id: 'decision',
                header: t('colDecision'),
                cell: ({ row }) => {
                    const d = row.original;
                    if (d.decision) {
                        return (
                            <StatusBadge variant={DECISION_VARIANT[d.decision]}>
                                {t(`verdictLabels.${d.decision}`)}
                            </StatusBadge>
                        );
                    }
                    if (canDecide && d.isViewersOwn) {
                        return (
                            <span
                                className="text-xs text-content-muted"
                                data-testid={`own-row-cannot-decide-${d.id}`}
                            >
                                {t('ownRowCannotDecide')}
                            </span>
                        );
                    }
                    if (canDecide) {
                        return (
                            <select
                                className="input"
                                defaultValue=""
                                aria-label={t('colDecision')}
                                data-testid={`connected-decision-select-${d.id}`}
                                onChange={(e) => {
                                    const v = e.target.value as DecisionType | '';
                                    if (v) openConnectedDecision(d, v);
                                    e.target.value = '';
                                }}
                            >
                                <option value="" disabled>{t('decidePrompt')}</option>
                                <option value="CONFIRM">{t('confirmAccess')}</option>
                                <option value="REVOKE">{t('revokeAccess')}</option>
                                <option value="MODIFY">{t('modifyRole')}</option>
                            </select>
                        );
                    }
                    return (
                        <span className="text-xs text-content-muted">{t('pending')}</span>
                    );
                },
            },
            {
                id: 'notes',
                header: t('colNotes'),
                cell: ({ row }) => (
                    <NotesCell id={row.original.id} notes={row.original.notes} />
                ),
            },
        ]),
        [canDecide, isLegacy, t],
    );

    // ─── #3674 — the AGENT subject table ──────────────────────────────
    //
    // A SEPARATE column set, for the reason the connected table is separate:
    // an agent shares no columns with a membership or a directory account.
    // What a reviewer recertifies is who owns the agent and what it is
    // granted. A row whose subject was withheld (`subjectsRestricted`) renders
    // as restricted rather than as an agent with no name.
    const agentColumns = useMemo(
        () => createColumns<ConnectedDecisionRow>([
            {
                id: 'agent',
                header: t('colAgent'),
                cell: ({ row }) => {
                    const snap = readAgentSubjectSnapshot(row.original.snapshotJson);
                    return (
                        <div data-testid={`agent-row-${row.original.id}`}>
                            <div className="font-medium text-content-default">
                                {snap ? (snap.agentName ?? snap.agentId) : t('agentRestricted')}
                            </div>
                            {snap?.agentStatus ? (
                                <div className="text-xs text-content-muted">{snap.agentStatus}</div>
                            ) : null}
                        </div>
                    );
                },
            },
            {
                id: 'owner',
                header: t('colAgentOwner'),
                cell: ({ row }) => {
                    const snap = readAgentSubjectSnapshot(row.original.snapshotJson);
                    return (
                        <span className="text-sm">
                            {snap?.ownerEmail ?? '—'}
                        </span>
                    );
                },
            },
            {
                id: 'grants',
                header: t('colAgentGrants'),
                cell: ({ row }) => {
                    const snap = readAgentSubjectSnapshot(row.original.snapshotJson);
                    return (
                        <span className="text-sm">
                            {snap?.grantCount ?? '—'}
                        </span>
                    );
                },
            },
            {
                id: 'pack',
                header: t('colAgentPack'),
                cell: ({ row }) => {
                    const pack = packByDecision.get(row.original.id);
                    if (!pack) {
                        return <span className="text-xs text-content-muted">{t('agentPackMissing')}</span>;
                    }
                    const sum = readPackSummary(pack.sectionsJson);
                    return (
                        <div className="text-xs" data-testid={`agent-pack-${row.original.id}`}>
                            <div>{t('agentPackUnused', { unused: sum.unusedGrants, total: sum.grants })}</div>
                            {sum.withoutApproval > 0 ? (
                                <div className="text-content-warning">{t('agentPackWithoutApproval', { count: sum.withoutApproval })}</div>
                            ) : null}
                            <div className="text-content-muted">
                                {t('agentPackHarness', { level: sum.harnessLevel ?? '—', drift: sum.harnessDrift ?? '—' })}
                                {sum.guardFlags > 0 ? ` · ${t('agentPackGuardFlags', { count: sum.guardFlags })}` : ''}
                                {sum.breakerTripped ? ` · ${t('agentPackBreakerTripped')}` : ''}
                                {sum.kills > 0 ? ` · ${t('agentPackKills', { count: sum.kills })}` : ''}
                            </div>
                            {/* Agent Pay 1.4 (#5333) — the agent can spend
                                money; an unreviewed envelope is said loudly. */}
                            {sum.spendingEnvelopes > 0 ? (
                                <div
                                    className={sum.spendingUnreviewed > 0 ? 'text-content-warning' : 'text-content-muted'}
                                    data-testid={`agent-pack-spending-${row.original.id}`}
                                >
                                    {t('agentPackSpending', { count: sum.spendingEnvelopes })}
                                    {sum.spendingUnreviewed > 0
                                        ? ` · ${t('agentPackSpendingUnreviewed', { count: sum.spendingUnreviewed })}`
                                        : ''}
                                </div>
                            ) : null}
                            {/* #5317 — a capped section is not the whole
                                list; say so beside the figures it bounds. */}
                            {sum.truncated.length > 0 ? (
                                <div className="text-content-warning" data-testid={`agent-pack-truncated-${row.original.id}`}>
                                    {sum.truncated.map((section) => (
                                        <div key={section}>{t(TRUNCATED_SECTION_MESSAGE[section])}</div>
                                    ))}
                                </div>
                            ) : null}
                            <div className="text-content-muted" data-testid={`agent-pack-prepared-by-${row.original.id}`}>
                                {pack.preparedByAgentId
                                    ? t('agentPackPreparedBy', { agent: agentNameByAgentId.get(pack.preparedByAgentId) ?? pack.preparedByAgentId })
                                    : t('agentPackPreparedByPerson')}
                            </div>
                            <div className="font-mono text-content-muted">
                                {pack.contentHash.slice(0, 19)}…
                            </div>
                        </div>
                    );
                },
            },
            {
                id: 'decision',
                header: t('colDecision'),
                cell: ({ row }) => {
                    const d = row.original;
                    if (d.decision) {
                        return (
                            <StatusBadge variant={DECISION_VARIANT[d.decision]}>
                                {t(`verdictLabels.${d.decision}`)}
                            </StatusBadge>
                        );
                    }
                    if (!canDecide) {
                        return <span className="text-xs text-content-muted">{t('pending')}</span>;
                    }
                    // The server refuses each of these; saying so here means the
                    // reviewer is not offered a control that always fails.
                    if (ownerOf(d.id) === currentUserId) {
                        return (
                            <span className="text-xs text-content-muted" data-testid={`agent-owner-cannot-decide-${d.id}`}>
                                {t('agentOwnerCannotDecide')}
                            </span>
                        );
                    }
                    if (!packByDecision.has(d.id)) {
                        return <span className="text-xs text-content-muted">{t('agentPackMissing')}</span>;
                    }
                    const pending = pendingByDecision.get(d.id) ?? 0;
                    if (pending > 0) {
                        return (
                            <span className="text-xs text-content-muted" data-testid={`agent-narrowings-first-${d.id}`}>
                                {t('agentNarrowingsFirst', { count: pending })}
                            </span>
                        );
                    }
                    const pendingWithdrawalsHere = pendingWithdrawalsByDecision.get(d.id) ?? 0;
                    if (pendingWithdrawalsHere > 0) {
                        return (
                            <span className="text-xs text-content-muted" data-testid={`agent-withdrawals-first-${d.id}`}>
                                {t('agentWithdrawalsFirst', { count: pendingWithdrawalsHere })}
                            </span>
                        );
                    }
                    // Agent Pay 1.4, ground (d): a scan cannot show the agent
                    // can no longer pay, so the reviewer says so — once per
                    // envelope the pack describes and no withdrawal names yet.
                    const proposedRails = new Set(
                        spendingWithdrawals.filter((w) => w.decisionId === d.id).map((w) => w.rail),
                    );
                    const confirmable = readPackSummary(packByDecision.get(d.id)?.sectionsJson)
                        .spendingRails.filter((r) => !proposedRails.has(r));
                    return (
                        <div className="space-y-tight">
                        <select
                            className="input"
                            defaultValue=""
                            disabled={agentBusy}
                            data-testid={`agent-decision-select-${d.id}`}
                            onChange={(e) => {
                                const v = e.target.value as DecisionType | '';
                                e.target.value = '';
                                if (v) void agentAct(`${apiBase}/connected-decisions/${d.id}`, { decision: v });
                            }}
                        >
                            <option value="" disabled>{t('decidePrompt')}</option>
                            <option value="CONFIRM">{t('agentConfirm')}</option>
                            <option value="REVOKE">{t('agentRevoke')}</option>
                            <option value="MODIFY">{t('agentModify')}</option>
                        </select>
                        {confirmable.map((rail) => (
                            <Button
                                key={rail}
                                variant="secondary"
                                size="sm"
                                disabled={agentBusy}
                                data-testid={`agent-no-payment-ability-${d.id}-${rail}`}
                                onClick={() => void agentAct(`${apiBase}/agent-spending-withdrawals`, { decisionId: d.id, rail })}
                            >{t('agentNoPaymentAbility', { rail: t(`withdrawalRail.${rail}`) })}</Button>
                        ))}
                        </div>
                    );
                },
            },
        ]),
        [t, packByDecision, pendingByDecision, pendingWithdrawalsByDecision, spendingWithdrawals, canDecide, currentUserId, agentBusy, ownerOf, agentAct, apiBase, agentNameByAgentId],
    );

    const agentNameOf = useCallback((decisionId: string): string => {
        const snap = readAgentSubjectSnapshot(agentRowById.get(decisionId)?.snapshotJson);
        return snap ? (snap.agentName ?? snap.agentId) : t('agentRestricted');
    }, [agentRowById, t]);

    const narrowingColumns = useMemo(
        () => createColumns<AgentNarrowingRow>([
            {
                id: 'agent',
                header: t('colAgent'),
                cell: ({ row }) => <span className="text-sm">{agentNameOf(row.original.decisionId)}</span>,
            },
            {
                id: 'tool',
                header: t('colNarrowingTool'),
                cell: ({ row }) => (
                    <div data-testid={`agent-narrowing-${row.original.id}`}>
                        <div className="font-mono text-sm">{row.original.toolName}</div>
                        <div className="text-xs text-content-muted">
                            {t('narrowingGranted', { date: formatDate(row.original.grantedAt) })}
                        </div>
                    </div>
                ),
            },
            {
                id: 'basis',
                header: t('colNarrowingBasis'),
                cell: () => <span className="text-xs text-content-muted">{t('narrowingBasisUnused')}</span>,
            },
            {
                id: 'outcome',
                header: t('colDecision'),
                cell: ({ row }) => {
                    const n = row.original;
                    if (n.outcome !== 'PENDING') {
                        // Plain text, not a badge: the subject's verdict is the
                        // row's one loud status.
                        return (
                            <span className="text-sm font-medium">
                                {n.outcome === 'ACCEPTED' ? t('narrowingAccepted') : t('narrowingRejected')}
                            </span>
                        );
                    }
                    if (!canDecide || ownerOf(n.decisionId) === currentUserId) {
                        return <span className="text-xs text-content-muted">{t('pending')}</span>;
                    }
                    return (
                        <div className="flex gap-tight">
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={agentBusy}
                                data-testid={`agent-narrowing-accept-${n.id}`}
                                onClick={() => void agentAct(`${apiBase}/agent-narrowings/${n.id}`, { outcome: 'ACCEPT' })}
                            >{t('narrowingAccept')}</Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={agentBusy}
                                data-testid={`agent-narrowing-reject-${n.id}`}
                                onClick={() => void agentAct(`${apiBase}/agent-narrowings/${n.id}`, { outcome: 'REJECT' })}
                            >{t('narrowingReject')}</Button>
                        </div>
                    );
                },
            },
        ]),
        [t, canDecide, currentUserId, agentBusy, agentNameOf, ownerOf, agentAct, apiBase],
    );

    // Agent Pay 1.4 (#5333) — what each pack proposes to withdraw, and the
    // person's answer. Offered where the server takes it: a reviewer or admin
    // who does not own the agent, on an open campaign.
    const withdrawalColumns = useMemo(
        () => createColumns<AgentSpendingWithdrawalRow>([
            {
                id: 'agent',
                header: t('colAgent'),
                cell: ({ row }) => <span className="text-sm">{agentNameOf(row.original.decisionId)}</span>,
            },
            {
                id: 'rail',
                header: t('colWithdrawalRail'),
                cell: ({ row }) => {
                    const w = row.original;
                    const rail = SPENDING_RAILS.find((r) => r === w.rail);
                    return (
                        <div data-testid={`agent-withdrawal-${w.id}`}>
                            <div className="text-sm">{rail ? t(`withdrawalRail.${rail}`) : w.rail}</div>
                            <div className="text-xs text-content-muted">
                                {t('withdrawalDeclared', { date: formatDate(w.declaredAt) })}
                            </div>
                        </div>
                    );
                },
            },
            {
                id: 'grounds',
                header: t('colWithdrawalGrounds'),
                cell: ({ row }) => (
                    <ul className="text-xs text-content-muted" data-testid={`agent-withdrawal-grounds-${row.original.id}`}>
                        {row.original.grounds.map((g) => {
                            const known = SPENDING_WITHDRAWAL_GROUNDS.find((x) => x === g);
                            return <li key={g}>{known ? t(`withdrawalGround.${known}`) : g}</li>;
                        })}
                    </ul>
                ),
            },
            {
                id: 'outcome',
                header: t('colDecision'),
                cell: ({ row }) => {
                    const w = row.original;
                    if (w.outcome !== 'PENDING') {
                        const result = SPENDING_WITHDRAWAL_RESULTS.find((r) => r === w.executionResult);
                        return (
                            <div>
                                <span className="text-sm font-medium">
                                    {w.outcome === 'ACCEPTED' ? t('withdrawalAccepted') : t('withdrawalRejected')}
                                </span>
                                {result ? (
                                    <div className="text-xs text-content-muted" data-testid={`agent-withdrawal-result-${w.id}`}>
                                        {t(`withdrawalResult.${result}`)}
                                    </div>
                                ) : null}
                            </div>
                        );
                    }
                    if (!canDecide || ownerOf(w.decisionId) === currentUserId) {
                        return <span className="text-xs text-content-muted">{t('pending')}</span>;
                    }
                    return (
                        <div className="flex gap-tight">
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={agentBusy}
                                data-testid={`agent-withdrawal-accept-${w.id}`}
                                onClick={() => void agentAct(`${apiBase}/agent-spending-withdrawals/${w.id}`, { outcome: 'ACCEPT' })}
                            >{t('withdrawalAccept')}</Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={agentBusy}
                                data-testid={`agent-withdrawal-reject-${w.id}`}
                                onClick={() => void agentAct(`${apiBase}/agent-spending-withdrawals/${w.id}`, { outcome: 'REJECT' })}
                            >{t('withdrawalReject')}</Button>
                        </div>
                    );
                },
            },
        ]),
        [t, canDecide, currentUserId, agentBusy, agentNameOf, ownerOf, agentAct, apiBase],
    );

    const sampleColumns = useMemo(
        () => createColumns<AgentSampleRow>([
            {
                id: 'agent',
                header: t('colAgent'),
                cell: ({ row }) => (
                    <span className="text-sm" data-testid={`agent-sample-${row.original.id}`}>
                        {agentNameOf(row.original.decisionId)}
                    </span>
                ),
            },
            {
                id: 'decision',
                header: t('colSampleDecision'),
                cell: ({ row }) => {
                    const decision = agentRowById.get(row.original.decisionId)?.decision ?? null;
                    return <span className="text-sm">{decision ? t(`verdictLabels.${decision}`) : '—'}</span>;
                },
            },
            {
                id: 'outcome',
                header: t('colSampleOutcome'),
                cell: ({ row }) => {
                    const sample = row.original;
                    if (sample.outcome !== 'PENDING') {
                        return (
                            <span className="text-sm">
                                {t(`sampleOutcome.${sample.outcome}`)}
                                {sample.dissentCodes.length ? ` — ${sample.dissentCodes.map((c) => t(`dissentCodes.${c}`)).join(', ')}` : ''}
                            </span>
                        );
                    }
                    const first = agentRowById.get(sample.decisionId)?.decidedBy?.id ?? null;
                    // The second human is neither the first nor the agent's owner.
                    if (first === currentUserId || ownerOf(sample.decisionId) === currentUserId) {
                        return <span className="text-xs text-content-muted">{t('sampleNotYours')}</span>;
                    }
                    if (!(isReviewer || holdsAgentRegistry)) {
                        return <span className="text-xs text-content-muted">{t('pending')}</span>;
                    }
                    const url = `${apiBase}/agent-samples/${sample.id}`;
                    return (
                        <div className="flex flex-wrap gap-tight">
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={agentBusy}
                                data-testid={`agent-sample-concur-${sample.id}`}
                                onClick={() => void agentAct(url, { outcome: 'CONCURRED' })}
                            >{t('sampleConcur')}</Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={agentBusy}
                                onClick={() => void agentAct(url, { outcome: 'INDETERMINATE' })}
                            >{t('sampleIndeterminate')}</Button>
                            <select
                                className="input"
                                defaultValue=""
                                disabled={agentBusy}
                                aria-label={t('sampleDissent')}
                                data-testid={`agent-sample-dissent-${sample.id}`}
                                onChange={(e) => {
                                    const code = e.target.value;
                                    e.target.value = '';
                                    if (code) void agentAct(url, { outcome: 'DISSENTED', dissentCodes: [code] });
                                }}
                            >
                                <option value="" disabled>{t('sampleDissent')}</option>
                                {RECERT_DISSENT_CODES.map((c) => (
                                    <option key={c} value={c}>{t(`dissentCodes.${c}`)}</option>
                                ))}
                            </select>
                        </div>
                    );
                },
            },
        ]),
        [t, currentUserId, isReviewer, holdsAgentRegistry, agentBusy, agentRowById, agentNameOf, ownerOf, agentAct, apiBase],
    );

    return (
        <EntityDetailLayout
            id="access-review-detail-page"
            back={{ smart: true }}
            prevNext={{
                ids: reviewIds,
                currentId: review.id,
                hrefFor: (id) => `/t/${tenantSlug}/access-reviews/${id}`,
                labelSingular: 'accessReview',
            }}
            breadcrumbs={[
                { label: t('crumbDashboard'), href: `/t/${tenantSlug}/dashboard` },
                { label: t('crumbList'), href: `/t/${tenantSlug}/access-reviews` },
                { label: review.name },
            ]}
            title={<span data-testid="access-review-detail-title">{review.name}</span>}
            meta={
                <MetaStrip
                    items={[
                        {
                            kind: 'status',
                            label: t('metaStatus'),
                            value: t(`statusLabels.${review.status}`),
                            variant:
                                STATUS_VARIANT[review.status] ?? 'neutral',
                        },
                    ]}
                />
            }
            actions={
                // A fragment (#5815): the nested non-wrapping rows this was
                // clipped the buttons at 360 px. On a phone the progress takes
                // its own row, "Close campaign" sits under it, and the two
                // evidence actions are in the "⋯" menu.
                <>
                    <div className="flex items-center gap-tight max-sm:w-full">
                        <ProgressBar
                            value={pct}
                            variant={pct >= 100 ? 'success' : pct >= 50 ? 'info' : 'brand'}
                            aria-label={t('decisionsAria', { decided, total: decisionsTotal })}
                            className="w-full sm:w-48"
                        />
                        <span className="text-xs text-content-muted whitespace-nowrap">
                            {decided}/{decisionsTotal}
                        </span>
                    </div>
                    {review.evidenceFileRecordId ? (
                        <OverflowAction
                            label={t('downloadEvidence')}
                            onSelect={() => window.open(`${apiBase}/evidence`, '_blank')}
                            data-testid="access-review-evidence-download-menu-item"
                        >
                            <Button
                                variant="secondary"
                                onClick={() =>
                                    window.open(`${apiBase}/evidence`, '_blank')
                                }
                                data-testid="access-review-download-evidence"
                            >{t('downloadEvidence')}</Button>
                        </OverflowAction>
                    ) : null}
                    {canRegenerate ? (
                        <OverflowAction
                            label={regenerating ? t('regenerating') : t('regenerateEvidence')}
                            onSelect={() => void regenerateEvidence()}
                            disabled={regenerating}
                            data-testid="access-review-evidence-regenerate-menu-item"
                        >
                            <Button
                                variant="secondary"
                                onClick={() => void regenerateEvidence()}
                                disabled={regenerating}
                                data-testid="access-review-regenerate-evidence"
                            >{regenerating ? t('regenerating') : t('regenerateEvidence')}</Button>
                        </OverflowAction>
                    ) : null}
                    {canClose ? (
                        // Secondary (#4130): it only OPENS the close dialog,
                        // whose "Close + generate evidence" is this region's
                        // primary — the trigger precedent of #3687/#3807. That
                        // demotion pays for the settings dialog's save, which
                        // `modal-action-order` requires to be primary, so the
                        // product-wide primary count is unchanged. It is the
                        // only visible button on a phone, under the progress.
                        <Button
                            variant="secondary"
                            onClick={() => setClosing(true)}
                            disabled={!everySubjectDecided || !agentCloseReady}
                            data-testid="access-review-close-button"
                        >{t('closeCampaign')}</Button>
                    ) : null}
                </>
            }
        >
            {/* Description + meta data list — preserved as the first body
                element since EntityDetailLayout's `meta` prop is sized
                for inline badges, not multi-row metadata. */}
            <div className="space-y-tight">
                {review.description ? (
                    <p className="text-sm text-content-muted max-w-prose">
                        {review.description}
                    </p>
                ) : null}
                <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-content-muted">
                    <div>
                        <dt className="font-semibold uppercase">{t('dlReviewer')}</dt>
                        <dd data-testid="access-review-reviewer">
                            {review.reviewer.email}
                            {canEditSettings ? (
                                <>
                                    {' '}
                                    <TextButton
                                        tone="underline"
                                        data-testid="access-review-change-reviewer"
                                        onClick={() => setEditingSettings(true)}
                                    >
                                        {t('changeReviewer')}
                                    </TextButton>
                                </>
                            ) : null}
                        </dd>
                    </div>
                    <div>
                        <dt className="font-semibold uppercase">{t('dlScope')}</dt>
                        <dd data-testid="access-review-scope">{t(`scopeLabels.${scopeLabelKey(review.scope)}`)}</dd>
                    </div>
                    <div>
                        <dt className="font-semibold uppercase">{t('dlPeriod')}</dt>
                        <dd data-testid="access-review-period">
                            {review.periodStartAt && review.periodEndAt
                                ? `${formatDate(review.periodStartAt)} → ${formatDate(review.periodEndAt)}`
                                : '—'}
                        </dd>
                    </div>
                    <div>
                        <dt className="font-semibold uppercase">{t('dlDue')}</dt>
                        <dd data-testid="access-review-due">
                            {review.dueAt ? formatDate(review.dueAt) : '—'}
                            {canEditSettings ? (
                                <>
                                    {' '}
                                    <TextButton
                                        tone="underline"
                                        data-testid="access-review-change-due"
                                        onClick={() => setEditingSettings(true)}
                                    >
                                        {t('changeDueDate')}
                                    </TextButton>
                                </>
                            ) : null}
                        </dd>
                    </div>
                    {review.closedAt ? (
                        <div>
                            <dt className="font-semibold uppercase">{t('dlClosed')}</dt>
                            <dd>{formatDateTime(review.closedAt)}</dd>
                        </div>
                    ) : null}
                </dl>
            </div>

            {/* Step 5a — a campaign that covers a PREFIX of the directory must
                say so on the page an operator closes it from, not only in the
                audit log they read afterwards. */}
            {review.snapshotTruncated ? (
                <div
                    role="alert"
                    data-testid="access-review-snapshot-truncated"
                    className="rounded-md border border-border-warning bg-bg-warning p-3 text-sm text-content-warning"
                >
                    <strong className="font-semibold">{t('truncatedTitle')}</strong>{' '}
                    {t('truncatedBody', { count: subjectCount })}
                </div>
            ) : null}

            {/* #3325 — the same warning one level up. A legacy application's
                snapshot is not known to hold every account it has, so a page
                that showed a decided campaign with no caveat would read as a
                whole-population review. Read off the FROZEN subjects, as the
                evidence is, so the page and the artefact cannot disagree. */}
            {legacyCoverageUnverified ? (
                <div
                    role="status"
                    data-testid="access-review-coverage-unverified"
                    className="rounded-md border border-border-warning bg-bg-warning p-3 text-sm text-content-warning"
                >
                    <strong className="font-semibold">{t('coverageUnverifiedTitle')}</strong>{' '}
                    {t('coverageUnverifiedBody')}
                </div>
            ) : null}

            {/* #4130 — a member campaign closed without its PDF. It used to say
                nothing: the download button was simply absent, and nothing on
                the page could produce the file. */}
            {review.status === 'CLOSED' && !review.evidenceFileRecordId && subjectTableOf(review.scope) === 'MEMBER' ? (
                <div
                    role="status"
                    data-testid="access-review-evidence-missing"
                    className="rounded-md border border-border-warning bg-bg-warning p-3 text-sm text-content-warning"
                >
                    {canRegenerate ? t('evidenceMissingCanRegenerate') : t('evidenceMissingAskAdmin')}
                </div>
            ) : null}
            {regenerateError ? (
                <div
                    role="alert"
                    data-testid="access-review-regenerate-error"
                    className="rounded-md border border-border-error bg-bg-error p-3 text-sm text-content-error"
                >
                    {regenerateError}
                </div>
            ) : null}

            {/* Roster — DataTable. Connected campaigns render their OWN
                subjects: `review.decisions` is empty for them, and showing an
                empty roster beside a live Close button was the whole defect. */}
            {connectedError ? (
                <div
                    role="alert"
                    data-testid="connected-decision-error"
                    className="rounded-md border border-border-error bg-bg-error p-3 text-sm text-content-error"
                >
                    {connectedError}
                </div>
            ) : null}

            {isAgent && !AGENT_CAMPAIGNS_IMPLEMENTED ? (
                <div
                    role="status"
                    data-testid="access-review-agent-read-only"
                    className="rounded-md border border-border-subtle bg-bg-muted p-3 text-sm text-content-muted"
                >
                    {t('agentReadOnlyNotice')}
                </div>
            ) : null}
            {isAgent && review.subjectsRestricted ? (
                <div
                    role="status"
                    data-testid="access-review-agent-subjects-restricted"
                    className="rounded-md border border-border-subtle bg-bg-muted p-3 text-sm text-content-muted"
                >
                    {t('agentSubjectsRestricted')}
                </div>
            ) : null}

            {/* The prepare route takes `access_reviews.create` and the usecase
                `canAdmin` — `canManage` is that pair (#5313). */}
            {isAgent && canManage && review.status === 'OPEN' && !review.subjectsRestricted
                && packsQuery.data && packs.length === 0 && !preparationLive ? (
                <div
                    role="status"
                    data-testid="access-review-agent-packs-missing"
                    className="flex items-center justify-between gap-default rounded-md border border-border-subtle bg-bg-muted p-3 text-sm"
                >
                    <span className="text-content-muted">{t('agentPacksMissingNotice')}</span>
                    <Button
                        variant="secondary"
                        disabled={agentBusy}
                        onClick={() => void agentAct(`${apiBase}/agent-packs`)}
                        data-testid="access-review-agent-prepare-packs"
                    >{agentBusy ? t('agentPreparing') : t('agentPreparePacks')}</Button>
                </div>
            ) : null}

            {isAgent && preparationLive && preparation && 'done' in preparation ? (
                <div
                    role="status"
                    aria-live="polite"
                    data-testid="access-review-agent-packs-preparing"
                    data-state={preparation.state}
                    className="flex flex-col gap-tight rounded-md border border-border-subtle bg-bg-muted p-3 text-sm"
                >
                    <span className="text-content-default">
                        {preparation.total === null
                            ? t('agentPacksQueued')
                            : t('agentPacksPreparingProgress', { done: preparation.done, total: preparation.total })}
                    </span>
                    {preparation.total ? (
                        <ProgressBar
                            value={Math.round((preparation.done / preparation.total) * 100)}
                            variant="info"
                            aria-label={t('agentPacksPreparingProgress', { done: preparation.done, total: preparation.total })}
                            className="w-full sm:w-48"
                        />
                    ) : null}
                </div>
            ) : null}

            {isAgent && preparation?.state === 'FAILED' && packs.length === 0 ? (
                <div
                    role="alert"
                    data-testid="access-review-agent-packs-preparation-failed"
                    className="rounded-md border border-border-error bg-bg-error p-3 text-sm text-content-error"
                >
                    {t('agentPacksPreparationFailed')}
                    {preparation.reason ? <> <span className="font-mono text-xs">{preparation.reason}</span></> : null}
                </div>
            ) : null}

            {isAgent && preparation?.state === 'UNKNOWN' && packs.length === 0 ? (
                <div
                    role="status"
                    data-testid="access-review-agent-packs-preparation-unknown"
                    className="rounded-md border border-border-subtle bg-bg-muted p-3 text-sm text-content-muted"
                >
                    {t('agentPacksPreparationUnknown')}
                </div>
            ) : null}

            {isAgent && packsQuery.data?.evidence ? (
                <div
                    role="status"
                    data-testid="access-review-agent-evidence-hash"
                    data-matches={packsQuery.data.evidence.matches ? 'true' : 'false'}
                    className={packsQuery.data.evidence.matches
                        ? 'rounded-md border border-border-subtle bg-bg-muted p-3 text-xs text-content-muted'
                        : 'rounded-md border border-border-error bg-bg-error p-3 text-xs text-content-error'}
                >
                    {packsQuery.data.evidence.matches ? t('agentEvidenceMatches') : t('agentEvidenceMismatch')}{' '}
                    <span className="font-mono">{packsQuery.data.evidence.recomputedSha256}</span>
                </div>
            ) : null}

            {isAgent ? (
                <DataTable
                    data={connectedRows}
                    columns={agentColumns}
                    getRowId={(d) => d.id}
                    emptyState={t('rosterEmpty')}
                    resourceName={(p) => (p ? t('resource.agentMany') : t('resource.agentOne'))}
                    data-testid="access-review-agent-table"
                />
            ) : isConnected ? (
                <DataTable
                    data={connectedRows}
                    columns={connectedColumns}
                    getRowId={(d) => d.id}
                    emptyState={t('rosterEmpty')}
                    resourceName={(p) => (p ? t('resource.accountMany') : t('resource.accountOne'))}
                    data-testid="access-review-connected-table"
                />
            ) : (
                <DataTable
                    data={review.decisions}
                    columns={decisionColumns}
                    getRowId={(d) => d.id}
                    emptyState={t('rosterEmpty')}
                    resourceName={(p) => (p ? t('resource.subjectMany') : t('resource.subjectOne'))}
                    data-testid="access-review-roster-table"
                />
            )}

            {/* #3674 — what each pack proposes to remove, and the person's
                answer. Accepting deletes the grant; nothing here can add one. */}
            {isAgent && narrowings.length > 0 ? (
                <section className="space-y-tight" aria-labelledby="access-review-agent-narrowings-heading">
                    <Heading level={3} id="access-review-agent-narrowings-heading">
                        {t('agentNarrowingsTitle')}
                    </Heading>
                    <p className="text-xs text-content-muted max-w-prose">{t('agentNarrowingsHint')}</p>
                    <DataTable
                        data={narrowings}
                        columns={narrowingColumns}
                        getRowId={(n) => n.id}
                        emptyState={t('rosterEmpty')}
                        resourceName={(p) => (p ? t('resource.narrowingMany') : t('resource.narrowingOne'))}
                        data-testid="access-review-agent-narrowings-table"
                    />
                </section>
            ) : null}

            {/* Agent Pay 1.4 (#5333) — what each pack proposes to withdraw from
                the agent's spending authority. Accepting withdraws it on the
                register and opens a task for the owner; nothing here adds one. */}
            {isAgent && spendingWithdrawals.length > 0 ? (
                <section className="space-y-tight" aria-labelledby="access-review-agent-withdrawals-heading">
                    <Heading level={3} id="access-review-agent-withdrawals-heading">
                        {t('agentWithdrawalsTitle')}
                    </Heading>
                    <p className="text-xs text-content-muted max-w-prose">{t('agentWithdrawalsHint')}</p>
                    <DataTable
                        data={spendingWithdrawals}
                        columns={withdrawalColumns}
                        getRowId={(w) => w.id}
                        emptyState={t('rosterEmpty')}
                        resourceName={(p) => (p ? t('resource.withdrawalMany') : t('resource.withdrawalOne'))}
                        data-testid="access-review-agent-withdrawals-table"
                    />
                </section>
            ) : null}

            {/* #3674 — the decisions drawn at close for a second human. */}
            {isAgent && samples.length > 0 ? (
                <section className="space-y-tight" aria-labelledby="access-review-agent-sample-heading">
                    <Heading level={3} id="access-review-agent-sample-heading">
                        {t('agentSampleTitle')}
                    </Heading>
                    <p className="text-xs text-content-muted max-w-prose">{t('agentSampleHint')}</p>
                    <DataTable
                        data={samples}
                        columns={sampleColumns}
                        getRowId={(x) => x.id}
                        emptyState={t('rosterEmpty')}
                        resourceName={(p) => (p ? t('resource.sampleMany') : t('resource.sampleOne'))}
                        data-testid="access-review-agent-sample-table"
                    />
                </section>
            ) : null}

            {activeDecision ? (
                <DecisionDialog
                    apiBase={apiBase}
                    decision={activeDecision}
                    onClose={() => setActiveDecision(null)}
                    onSuccess={() => {
                        setActiveDecision(null);
                        void reviewQuery.mutate();
                        void swrMutate(listCacheKey);
                    }}
                />
            ) : null}

            {editingSettings ? (
                <CampaignSettingsDialog
                    apiBase={apiBase}
                    tenantSlug={tenantSlug}
                    reviewerUserId={review.reviewerUserId}
                    dueAt={review.dueAt}
                    onClose={() => setEditingSettings(false)}
                    onSuccess={() => {
                        setEditingSettings(false);
                        void reviewQuery.mutate();
                        void swrMutate(listCacheKey);
                    }}
                />
            ) : null}

            {undoTarget ? (
                <UndoVerdictDialog
                    apiBase={apiBase}
                    row={undoTarget}
                    onClose={() => setUndoTarget(null)}
                    onSuccess={() => {
                        setUndoTarget(null);
                        void reviewQuery.mutate();
                    }}
                />
            ) : null}

            {closing ? (
                <CloseDialog
                    apiBase={apiBase}
                    endsMemberships={isMemberScope(review.scope) && review.decisions.some((d) => d.decision === 'REVOKE')}
                    onClose={() => setClosing(false)}
                    onSuccess={() => {
                        setClosing(false);
                        void reviewQuery.mutate();
                        // List page sees the new CLOSED state too.
                        void swrMutate(listCacheKey);
                        router.refresh();
                    }}
                />
            ) : null}
        </EntityDetailLayout>
    );
}

// ─── Decision dialog ─────────────────────────────────────────────────

/**
 * Unwind a recorded verdict (#3269).
 *
 * `reason` is REQUIRED — 3..2000 characters, enforced by `RevokeDecisionSchema`
 * at the route. That is not form ceremony: the reason is the whole content of
 * the `ACCESS_REVIEW_DECISION_REVOKED` audit row, which exists so an auditor
 * reviewing a campaign can see which verdicts were unwound and why. A revoke
 * with no reason would leave the trail saying only that something changed.
 *
 * So the submit button is disabled below the minimum rather than letting the
 * route reject it: the reviewer finds out while they are still typing instead of
 * after a round trip.
 *
 * `variant="destructive"`, and that is a claim about the action rather than a
 * way around the primary-button ceiling. `revokeDecision` nulls `decision`,
 * `notes`, `decidedAt`, `decidedByUserId` and `modifiedToRole`: a reviewer's
 * recorded work is erased and the audit row is its only remaining trace. There
 * is no un-discard — the verdict has to be recorded again from scratch.
 *
 * It also has to be primary or destructive and cannot be secondary:
 * `modal-action-order` requires the LAST button in a footer to be one of those,
 * so the hand learns one direction across every dialog. Destructive is the
 * accurate half of that pair here.
 *
 * "DISCARD", not "undo" and emphatically not "revoke". `REVOKE` is one of the
 * three VERDICTS and means "take this person's access away"; it renders in the
 * badge this control sits beside. Discard is in the canonical destructive verb
 * list (`destructive-vocabulary`) and describes what happens: the verdict is
 * abandoned and the row returns to undecided.
 */
function UndoVerdictDialog({
    apiBase,
    row,
    onClose,
    onSuccess,
}: {
    apiBase: string;
    row: DecisionRow;
    onClose: () => void;
    onSuccess: () => void;
}) {
    const t = useTranslations('accessReviews');
    const [reason, setReason] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    const handleSubmit = async () => {
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(`${apiBase}/decisions/${row.id}/revoke`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason }),
            });
            if (!res.ok) {
                // The server's message, not its envelope (#4130): `res.text()`
                // rendered the raw JSON — braces, code and requestId — here.
                throw new AccessReviewRefusal(refusalText(t, await res.json().catch(() => null), t('submitFailed')));
            }
            onSuccess();
        } catch (err) {
            setError(caughtText(err, t('unknownError')));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal showModal={true} setShowModal={(v) => !v && onClose()}>
            <Modal.Header
                title={t('undoDialogTitle', { email: row.subjectUser.email })}
            />
            <Modal.Body>
                <div className="space-y-default">
                    <p className="text-sm text-content-muted">
                        {t('undoExplainer', { verdict: row.decision ? t(`verdictLabels.${row.decision}`) : '' })}
                    </p>
                    <FormField label={t('undoReasonLabel')} required>
                        <textarea
                            className="input"
                            rows={3}
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder={t('undoReasonPlaceholder')}
                            data-testid="undo-modal-reason"
                        />
                    </FormField>
                    {error ? (
                        <p
                            className="text-sm text-content-error"
                            data-testid="undo-modal-error"
                        >
                            {error}
                        </p>
                    ) : null}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
                <Button
                    variant="destructive"
                    onClick={() => void handleSubmit()}
                    disabled={submitting || reason.trim().length < 3}
                    data-testid="undo-modal-submit"
                >
                    {t('undoConfirm')}
                </Button>
            </Modal.Footer>
        </Modal>
    );
}

/**
 * What a decision dialog records a verdict on: a member row (which also
 * carries a role and may be MODIFIED to another), or a connected row, which
 * has no tenant role — its MODIFY becomes a remediation task at close.
 */
type DecisionTarget =
    | { kind: 'member'; row: DecisionRow }
    | { kind: 'connected'; row: ConnectedDecisionRow; label: string };

function DecisionDialog({
    apiBase,
    decision,
    onClose,
    onSuccess,
}: {
    apiBase: string;
    decision: { target: DecisionTarget; type: DecisionType };
    onClose: () => void;
    onSuccess: () => void;
}) {
    const t = useTranslations('accessReviews');
    const roleLabel = (role: string) => t(`roleLabels.${role}`);
    const { target } = decision;
    const member = target.kind === 'member' ? target.row : null;
    const [notes, setNotes] = useState('');
    const [error, setError] = useState<string | null>(null);

    // The roles a MODIFY may set, minus the one the member holds NOW — the
    // role the close would write over. A MODIFY to it changes nothing (#4130).
    // It falls back to the snapshot role for a membership that is gone.
    const currentRole = member ? (member.membership?.role ?? member.snapshotRole) : null;
    const targetRoles = useMemo(
        () => MODIFY_TARGET_ROLES.filter((r) => r !== currentRole),
        [currentRole],
    );
    // The selected role starts as the FIRST role offered (#4130). It started as
    // READER, which a Reader's list leaves out — so the select showed ADMIN
    // while the state, and the submission, said READER: a MODIFY that changed
    // nothing except clearing any custom role.
    const [modifiedToRole, setModifiedToRole] = useState<ModifyTargetRole | undefined>(targetRoles[0]);

    const [submitting, setSubmitting] = useState(false);
    const handleSubmit = async () => {
        setSubmitting(true);
        setError(null);
        try {
            const url =
                target.kind === 'member'
                    ? `${apiBase}/decisions/${target.row.id}`
                    : `${apiBase}/connected-decisions/${target.row.id}`;
            const body =
                target.kind === 'member' && decision.type === 'MODIFY'
                    ? { decision: 'MODIFY', modifiedToRole, notes: notes || undefined }
                    : { decision: decision.type, notes: notes || undefined };
            const res = await fetch(url, {
                method: target.kind === 'member' ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                // The server's message, not its envelope (#4130).
                throw new AccessReviewRefusal(refusalText(t, await res.json().catch(() => null), t('submitFailed')));
            }
            onSuccess();
        } catch (err) {
            setError(caughtText(err, t('unknownError')));
        } finally {
            setSubmitting(false);
        }
    };

    const titleByType: Record<DecisionType, string> = {
        CONFIRM: t('confirmAccess'),
        REVOKE: t('revokeAccess'),
        MODIFY: t('modifyRole'),
    };

    return (
        <Modal showModal={true} setShowModal={(v) => !v && onClose()}>
            <Modal.Header
                title={t('dialogTitle', {
                    type: titleByType[decision.type],
                    email: target.kind === 'member' ? target.row.subjectUser.email : target.label,
                })}
            />
            <Modal.Body>
                <div className="space-y-default">
                    {member ? (
                        <p className="text-sm text-content-muted">
                            {t('snapshotRoleLabel')}{' '}
                            <strong>{roleLabel(member.snapshotRole)}</strong>
                            {member.membership &&
                            member.membership.role !== member.snapshotRole ? (
                                <>
                                    {' '}
                                    ({t('liveNow')} <strong>{roleLabel(member.membership.role)}</strong>)
                                </>
                            ) : null}
                        </p>
                    ) : null}
                    {member && decision.type === 'MODIFY' ? (
                        <FormField label={t('targetRole')} required>
                            <select
                                className="input"
                                value={modifiedToRole}
                                onChange={(e) => setModifiedToRole(e.target.value as ModifyTargetRole)}
                                data-testid="decision-modal-modified-to-role"
                            >
                                {targetRoles.map((r) => (
                                    <option key={r} value={r}>
                                        {roleLabel(r)}
                                    </option>
                                ))}
                            </select>
                        </FormField>
                    ) : null}
                    <FormField
                        label={
                            decision.type === 'CONFIRM'
                                ? t('justOptional')
                                : t('justRecommended')
                        }
                    >
                        <textarea
                            className="input"
                            rows={3}
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            placeholder={t('whyDecision')}
                            data-testid="decision-modal-notes"
                        />
                    </FormField>
                    {error ? (
                        <p
                            className="text-sm text-content-error"
                            data-testid="decision-modal-error"
                        >
                            {error}
                        </p>
                    ) : null}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
                <Button
                    onClick={() => void handleSubmit()}
                    disabled={submitting || (member !== null && decision.type === 'MODIFY' && !modifiedToRole)}
                    data-testid="decision-modal-submit"
                >
                    {submitting ? t('submitting') : t('submitDecision')}
                </Button>
            </Modal.Footer>
        </Modal>
    );
}

/** A decision's justification, or a dash. Plain text: notes are sanitised on write. */
function NotesCell({ id, notes }: { id: string; notes: string | null }) {
    return (
        <span
            className="block max-w-xs whitespace-pre-wrap break-words text-xs text-content-muted"
            data-testid={`decision-notes-${id}`}
        >
            {notes && notes.trim() ? notes : '—'}
        </span>
    );
}

// ─── Campaign settings dialog (#4130) ────────────────────────────────

/**
 * Change an open campaign's reviewer and due date — and nothing else; the
 * server refuses any other field. Sends only what changed, and a cleared due
 * date as `null`.
 */
function CampaignSettingsDialog({
    apiBase,
    tenantSlug,
    reviewerUserId: initialReviewerUserId,
    dueAt: initialDueAt,
    onClose,
    onSuccess,
}: {
    apiBase: string;
    tenantSlug: string;
    reviewerUserId: string;
    dueAt: string | Date | null;
    onClose: () => void;
    onSuccess: () => void;
}) {
    const t = useTranslations('accessReviews');
    const [reviewerUserId, setReviewerUserId] = useState(initialReviewerUserId);
    const [dueAt, setDueAt] = useState<Date | null>(initialDueAt ? new Date(initialDueAt) : null);
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    const handleSave = async () => {
        const body: { reviewerUserId?: string; dueAt?: string | null } = {};
        if (reviewerUserId && reviewerUserId !== initialReviewerUserId) body.reviewerUserId = reviewerUserId;
        const before = initialDueAt ? new Date(initialDueAt).getTime() : null;
        const after = dueAt ? dueAt.getTime() : null;
        if (before !== after) body.dueAt = dueAt ? dueAt.toISOString() : null;
        if (Object.keys(body).length === 0) {
            onClose();
            return;
        }
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(apiBase, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                throw new AccessReviewRefusal(refusalText(t, await res.json().catch(() => null), t('settingsFailed')));
            }
            onSuccess();
        } catch (err) {
            setError(caughtText(err, t('unknownError')));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal showModal={true} setShowModal={(v) => !v && onClose()}>
            <Modal.Header title={t('settingsTitle')} />
            <Modal.Body>
                <div className="space-y-default">
                    <p className="text-sm text-content-muted">{t('settingsExplainer')}</p>
                    <FormField label={t('fieldReviewer')} required>
                        <div data-testid="access-review-settings-reviewer">
                            <UserCombobox
                                tenantSlug={tenantSlug}
                                selectedId={reviewerUserId || null}
                                onChange={(userId) => setReviewerUserId(userId ?? '')}
                                placeholder={t('reviewerPlaceholder')}
                                searchPlaceholder={t('searchMembers')}
                                forceDropdown
                                matchTriggerWidth
                                id="access-review-settings-reviewer-select"
                            />
                        </div>
                    </FormField>
                    <FormField label={t('fieldDue')}>
                        <DatePicker
                            id="access-review-settings-due"
                            value={dueAt}
                            onChange={setDueAt}
                            clearable
                        />
                    </FormField>
                    {error ? (
                        <p
                            className="text-sm text-content-error"
                            data-testid="access-review-settings-error"
                        >
                            {error}
                        </p>
                    ) : null}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
                <Button
                    onClick={() => void handleSave()}
                    disabled={submitting || !reviewerUserId}
                    data-testid="access-review-settings-save"
                >
                    {submitting ? t('saving') : t('saveSettings')}
                </Button>
            </Modal.Footer>
        </Modal>
    );
}

// ─── Close-campaign dialog ───────────────────────────────────────────

function CloseDialog({
    apiBase,
    endsMemberships,
    onClose,
    onSuccess,
}: {
    apiBase: string;
    /** A review of members that revokes one: closing it ends their membership. */
    endsMemberships: boolean;
    onClose: () => void;
    onSuccess: () => void;
}) {
    const t = useTranslations('accessReviews');
    const [error, setError] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);

    const [submitting, setSubmitting] = useState(false);
    const handleCloseCampaign = async () => {
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(`${apiBase}/close`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
            });
            if (!res.ok) {
                throw new AccessReviewRefusal(refusalText(t, await res.json().catch(() => null), t('closeFailed')));
            }
            onSuccess();
        } catch (err) {
            setError(caughtText(err, t('unknownError')));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal showModal={true} setShowModal={(v) => !v && onClose()}>
            <Modal.Header title={t('closeTitle')} />
            <Modal.Body>
                <p className="text-sm text-content-muted">
                    {t.rich('closeBody', { b: (c) => <strong>{c}</strong> })}
                </p>
                {endsMemberships ? (
                    <div className="mt-3">
                        <LeaverAccessNotice urls={[`${apiBase}/leaver-access`]} onChecking={setChecking} />
                    </div>
                ) : null}
                {error ? (
                    <p
                        className="mt-3 text-sm text-content-error"
                        data-testid="close-modal-error"
                    >
                        {error}
                    </p>
                ) : null}
            </Modal.Body>
            <Modal.Footer>
                <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
                <Button
                    onClick={() => void handleCloseCampaign()}
                    disabled={submitting || checking}
                    data-testid="close-modal-submit"
                >
                    {submitting ? t('closing') : t('closeGenerate')}
                </Button>
            </Modal.Footer>
        </Modal>
    );
}
