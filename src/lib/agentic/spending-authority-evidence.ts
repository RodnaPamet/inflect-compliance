/**
 * One agent's spending authority for a month, as evidence (Agent Pay 3.1,
 * docs/ai-architecture/mastercard-agent-pay.md; owner decisions D-L1-8, D-L1-9).
 *
 * Pure: the facts an `AGENT_SPENDING_AUTHORITY_PER_AGENT` artefact may render,
 * its completeness, and its body. The identity, the targets and the digest are
 * the shared ones in `evidence-artefact.ts`; the emitter,
 * `usecases/agentic-evidence-emission.ts`, is the only writer.
 *
 * ── WHAT IT SAYS ───────────────────────────────────────────────────────────
 *
 * The envelopes the agent held in the month as they stood when it was last
 * emitted, every declaration, narrowing, review, suspension and withdrawal of
 * them in the month, the findings about its spending, and the kill events that
 * reached it. It has no tenant-wide twin, so nothing else counts these records.
 *
 * ── WHAT IT MUST NOT SAY ───────────────────────────────────────────────────
 *
 * `Evidence.content` is the widest read surface in the product: rendered into
 * PDF exports and reachable through an audit-pack share link. The fact types
 * below are the COMPLETE set of fields a body may render, so what is missing from
 * them cannot be printed: the token requestor and its token reference, the
 * merchant host names and category codes (counts only), every person (who
 * declared, reviewed, consented, owned, stopped or lifted), the agent's name, and
 * every free text (a kill's reason, a finding's title and description).
 *
 * ── A CLOSED MONTH KEEPS ITS OWN ENVELOPE ──────────────────────────────────
 *
 * An envelope is ONE ROW CHANGED IN PLACE, unlike a receipt or a scan. Rebuilding
 * October in December would print December's limits under October's name. So a
 * closed month is re-emitted only for an agent none of whose envelopes changed
 * after the month ended (`services/spending-authority-facts.ts` leaves the others
 * out); theirs stands as the month's last daily pass wrote it.
 *
 * Client-safe: no server imports.
 */
import type { ArtefactBody, ArtefactPeriod } from './evidence-artefact';
import { paymentDiscoveryReasonClauses, type PaymentDiscoveryBasis } from './payment-discovery-basis';
import { awaitsSecondPersonReview, type SpendingBudgetPeriod, type SpendingRail } from './spending-authority';

/** The acts on an envelope the month lists, by the action its writer records on the audit trail. */
export const SPENDING_ACT_LABEL = {
    SPENDING_AUTHORITY_DECLARED: 'declared',
    SPENDING_AUTHORITY_REDECLARED: 'declared again (widened, or a different consent or token)',
    SPENDING_AUTHORITY_NARROWED: 'narrowed',
    SPENDING_AUTHORITY_REVIEWED: 'reviewed by a second person',
    SPENDING_AUTHORITY_SUSPENSION_REQUESTED: 'suspension requested when the agent was stopped',
    SPENDING_AUTHORITY_WITHDRAWN: 'withdrawn',
} as const;
export type SpendingAct = keyof typeof SPENDING_ACT_LABEL;
export const SPENDING_ACTS = Object.keys(SPENDING_ACT_LABEL) as readonly SpendingAct[];

export function isSpendingAct(action: string): action is SpendingAct {
    return Object.prototype.hasOwnProperty.call(SPENDING_ACT_LABEL, action);
}

const RAIL_LABEL: Readonly<Record<SpendingRail, string>> = {
    AGENT_PAY_TOKEN: 'Mastercard Agent Pay token',
    AP4M: 'Agent Pay for Machines',
    OTHER: 'other rail',
};
/** How a document names a payment rail. */
export function spendingRailLabel(rail: SpendingRail): string {
    return RAIL_LABEL[rail];
}

export type SpendingEnvelopeStatus = 'DECLARED' | 'REVIEWED' | 'SUSPENDED_REQUESTED' | 'WITHDRAWN';

/** One envelope as it stood at emission. Instants are ISO 8601. */
export interface SpendingEnvelopeFact {
    readonly fact: 'ENVELOPE';
    readonly id: string;
    readonly rail: SpendingRail;
    readonly status: SpendingEnvelopeStatus;
    /** Minor units, as decimal text: the column is a BigInt, which canonical JSON cannot carry. */
    readonly perTransactionLimitMinor: string;
    readonly periodBudgetMinor: string;
    readonly budgetPeriod: SpendingBudgetPeriod;
    readonly currency: string;
    /** How many merchants the scope names, never which. Both zero is an unrestricted scope. */
    readonly merchantDomainCount: number;
    readonly merchantCategoryCodeCount: number;
    readonly expiresAt: string;
    readonly declaredAt: string;
    readonly reviewedAt: string | null;
    readonly suspensionRequestedAt: string | null;
    readonly withdrawnAt: string | null;
}

/** One act on an envelope in the month, from the audit trail. `id` is that entry's. */
export interface SpendingActFact {
    readonly fact: 'ACT';
    readonly id: string;
    readonly envelopeId: string;
    readonly act: SpendingAct;
    readonly at: string;
}

/** A finding about this agent's spending. Its text stays in the findings register. */
export interface SpendingFindingFact {
    readonly fact: 'FINDING';
    readonly id: string;
    readonly about: 'PAYS_WITHOUT_DECLARATION' | 'DECLARED_OR_WIDENED_WHILE_ACTIVE';
    /** The rail a widening is about. `null` for undeclared payment, which names the agent alone. */
    readonly rail: SpendingRail | null;
    readonly severity: string;
    readonly status: string;
    readonly raisedAt: string;
}

/** A kill in force at some moment of the month that stopped this agent. */
export interface SpendingKillFact {
    readonly fact: 'KILL';
    readonly id: string;
    readonly reach: 'THIS_AGENT' | 'WHOLE_WORKSPACE' | 'WHOLE_PLATFORM';
    /** Engaged by the pass that contains an agent whose accountable owner left. */
    readonly ownerDeparted: boolean;
    readonly engagedAt: string;
    /** `null` = still in force when the month ended, or at this emission. */
    readonly liftedAt: string | null;
}

/** Whether anything looked for undeclared payment, over the month. */
export interface SpendingDiscoveryFact {
    readonly fact: 'DISCOVERY';
    readonly basis: PaymentDiscoveryBasis;
}

/** The bounds the emitter read to. Digested, so a bound tripping rewrites the body. */
export interface SpendingBoundsFact {
    readonly fact: 'BOUNDS';
    readonly actsTruncated: boolean;
    readonly findingsTruncated: boolean;
    readonly killsTruncated: boolean;
}

export type SpendingAuthorityFact =
    | SpendingEnvelopeFact
    | SpendingActFact
    | SpendingFindingFact
    | SpendingKillFact
    | SpendingDiscoveryFact
    | SpendingBoundsFact;

export interface SpendingAuthorityFacts {
    readonly envelopes: readonly SpendingEnvelopeFact[];
    readonly acts: readonly SpendingActFact[];
    readonly findings: readonly SpendingFindingFact[];
    readonly kills: readonly SpendingKillFact[];
    readonly discovery: SpendingDiscoveryFact;
    readonly bounds: SpendingBoundsFact;
}

/** Every fact the digest covers, in one place. */
export function spendingDigestFacts(facts: SpendingAuthorityFacts): readonly SpendingAuthorityFact[] {
    return [...facts.envelopes, ...facts.acts, ...facts.findings, ...facts.kills, facts.discovery, facts.bounds];
}

export function spendingReadWasBounded(facts: SpendingAuthorityFacts): boolean {
    return facts.bounds.actsTruncated || facts.bounds.findingsTruncated || facts.bounds.killsTruncated;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const oldestFirst = <T extends { readonly id: string }>(rows: readonly T[], at: (row: T) => string): T[] =>
    [...rows].sort((a, b) => compare(at(a), at(b)) || compare(a.id, b.id));

const inRailOrder = (rows: readonly SpendingEnvelopeFact[]): SpendingEnvelopeFact[] =>
    [...rows].sort((a, b) => compare(a.rail, b.rail));

/**
 * Every reason the month falls short of complete evidence, in a fixed order.
 * Empty means COMPLETE once there is an envelope to speak of.
 *
 * What the envelope ALLOWS, the findings raised and the kills engaged never enter
 * this: a month in which an agent was stopped, read in full, is complete evidence
 * of exactly that. What does enter it is whether the four-eyes control behind the
 * declaration operated, because an envelope nobody else has reviewed is not
 * access granted under authorisation, and whether a search for undeclared
 * payment this workspace set up covered the month. A workspace that set none up
 * is told so in the body (NOT ASSESSED) and is not held back by it: it never
 * claimed to have looked.
 */
export function spendingIncompleteReasons(facts: SpendingAuthorityFacts): string[] {
    const reasons: string[] = [];
    if (facts.envelopes.length === 0) {
        reasons.push('no spending authority is on record for the agent, and an empty population evidences nothing');
    }
    for (const e of inRailOrder(facts.envelopes)) {
        if (awaitsSecondPersonReview(e)) {
            reasons.push(`the ${spendingRailLabel(e.rail)} declaration has not been reviewed by a second person`);
        }
    }
    if (facts.bounds.actsTruncated) reasons.push('more changes to spending authority fell in the period than the emitter reads');
    if (facts.bounds.findingsTruncated) reasons.push('more spending findings are on record than the emitter reads');
    if (facts.bounds.killsTruncated) reasons.push('more kill events reached the period than the emitter reads');
    const { basis } = facts.discovery;
    if (basis.state === 'INCOMPLETE') {
        reasons.push(`the search of agent code for undeclared payment fell short: ${paymentDiscoveryReasonClauses(basis).join('; ')}`);
    }
    return reasons;
}

export type SpendingArtefactCompleteness = 'COMPLETE' | 'INCOMPLETE';

/** COMPLETE needs an envelope AND no reason, in one expression: zero is never complete. */
export function spendingArtefactCompleteness(facts: SpendingAuthorityFacts): SpendingArtefactCompleteness {
    return facts.envelopes.length > 0 && spendingIncompleteReasons(facts).length === 0 ? 'COMPLETE' : 'INCOMPLETE';
}

/** Only a COMPLETE month is `APPROVED`, as for harness scans and probe runs. */
export function spendingArtefactEvidenceStatus(c: SpendingArtefactCompleteness): 'APPROVED' | 'NEEDS_REVIEW' {
    return c === 'COMPLETE' ? 'APPROVED' : 'NEEDS_REVIEW';
}

const LINE_CAP = 100;

function capped(lines: readonly string[], noun: string): string[] {
    if (lines.length <= LINE_CAP) return [...lines];
    return [...lines.slice(0, LINE_CAP), `  (+${lines.length - LINE_CAP} further ${noun}, counted above)`];
}

function envelopeLines(e: SpendingEnvelopeFact): string[] {
    const scope = e.merchantDomainCount === 0 && e.merchantCategoryCodeCount === 0
        ? 'UNRESTRICTED (no merchant is named, so any merchant is in scope)'
        : `${e.merchantDomainCount} merchant hosts and ${e.merchantCategoryCodeCount} merchant category codes`;
    const review = e.status === 'WITHDRAWN'
        ? `withdrawn ${e.withdrawnAt ?? 'at an unrecorded time'}`
        : awaitsSecondPersonReview(e)
            ? 'AWAITING REVIEW by a second person'
            : `reviewed by a second person ${e.reviewedAt ?? 'at an unrecorded time'}`;
    return [
        `  ${spendingRailLabel(e.rail)} (record ${e.id}) · ${e.status}`,
        `    Limits: ${e.perTransactionLimitMinor} per transaction and ${e.periodBudgetMinor} per ${e.budgetPeriod.toLowerCase()}, in minor units of ${e.currency}`,
        `    Merchant scope: ${scope}`,
        `    Declared ${e.declaredAt} · ${review} · expires ${e.expiresAt}`,
        ...(e.suspensionRequestedAt === null ? [] : [`    Suspension requested ${e.suspensionRequestedAt}, when the agent was stopped`]),
    ];
}

const FINDING_ABOUT: Readonly<Record<SpendingFindingFact['about'], string>> = {
    PAYS_WITHOUT_DECLARATION: 'a scan found a payment client in the agent\'s code and no reviewed declaration',
    DECLARED_OR_WIDENED_WHILE_ACTIVE: 'spending authority was declared or widened while the agent was active',
};

/** What a spending finding is about, in words both documents that list one use. */
export function spendingFindingSubject(f: Pick<SpendingFindingFact, 'about' | 'rail'>): string {
    return `${f.rail === null ? '' : `${spendingRailLabel(f.rail)}: `}${FINDING_ABOUT[f.about]}`;
}

const KILL_REACH: Readonly<Record<SpendingKillFact['reach'], string>> = {
    THIS_AGENT: 'this agent was stopped',
    WHOLE_WORKSPACE: 'every agent in the workspace was stopped',
    WHOLE_PLATFORM: 'every agent on the platform was stopped',
};

function discoveryLine({ basis }: SpendingDiscoveryFact): string {
    if (basis.state === 'COMPLETE') {
        return 'Search for undeclared payment: COMPLETE — every scanner that reads agent code read it in full in the period and looked for payment clients';
    }
    const why = paymentDiscoveryReasonClauses(basis).join('; ');
    const state = basis.state === 'NOT_RUN' ? 'NOT ASSESSED' : 'INCOMPLETE';
    return `Search for undeclared payment: ${state} — ${why}, so an absence of such a finding below is ` +
        'not evidence that the agent pays only as declared';
}

const SPENDING_REDACTION_CONTRACT =
    'REDACTION CONTRACT — this artefact reports identifiers, limits, dates, states and counts ' +
    'only. It deliberately carries no card number, token or wallet key (Inflect holds none), ' +
    'no name of the platform holding a token and no reference to one, no merchant host or ' +
    'category code, no name, address or identifier of any person who declared, reviewed, ' +
    'consented to, owned, stopped or released anything, no agent name, and no free text: not ' +
    'the reason typed for a kill, nor the title or description of a finding. The text is ' +
    'rendered into PDF exports and reachable through an audit-pack share link, so it is the ' +
    'widest surface these records could reach. They are listed in full, to holders of the ' +
    'agent-register right, on the agent\'s own page and the audit log.';

/** One agent's spending authority for the period. */
export function buildSpendingAuthorityArtefact(
    period: ArtefactPeriod,
    agentId: string,
    facts: SpendingAuthorityFacts,
    digest: string,
    digestBasis: string,
): ArtefactBody & { readonly completeness: SpendingArtefactCompleteness } {
    const completeness = spendingArtefactCompleteness(facts);
    const reasons = spendingIncompleteReasons(facts);
    const envelopes = inRailOrder(facts.envelopes);
    const inForce = envelopes.filter((e) => e.status !== 'WITHDRAWN');
    const awaiting = inForce.filter(awaitsSecondPersonReview).length;
    const railOf = new Map(envelopes.map((e) => [e.id, spendingRailLabel(e.rail)]));

    const acts = oldestFirst(facts.acts, (a) => a.at);
    const findings = oldestFirst(facts.findings, (f) => f.raisedAt);
    const kills = oldestFirst(facts.kills, (k) => k.engagedAt);
    const open = findings.filter((f) => f.status !== 'CLOSED').length;

    const lines = [
        `Period: ${period.label} (${period.start.toISOString()} .. ${period.end.toISOString()}, end exclusive)`,
        completeness === 'COMPLETE'
            ? 'Artefact completeness: COMPLETE — every spending authority in force has been reviewed by a second person, and every record of the period was read'
            : `Artefact completeness: INCOMPLETE — ${reasons.join('; ')}`,
        `Agent: ${agentId} (agent register id)`,
        'Spending authority here is a declaration two people make and review, not a limit Inflect ' +
            'applies to a payment: the card network and the issuer enforce a token\'s limits. The ' +
            'declarations and findings below stand as they did when this artefact was last emitted, and ' +
            'once the period has ended it is not rewritten for a declaration changed after it.',
        digestBasis,
        '',
        `Spending authority on record in the period: ${envelopes.length} (in force: ${inForce.length}, of which awaiting a second person's review: ${awaiting} · withdrawn in the period: ${envelopes.length - inForce.length})`,
        ...envelopes.flatMap(envelopeLines),
        '',
        `Declarations, reviews and changes in the period: ${acts.length}`,
        ...capped(
            acts.map((a) => `  ${a.at} · ${railOf.get(a.envelopeId) ?? a.envelopeId} · ${SPENDING_ACT_LABEL[a.act]} (audit entry ${a.id})`),
            'changes',
        ),
        '',
        discoveryLine(facts.discovery),
        `Findings about this agent's spending, raised, open or changed in the period: ${findings.length} (open: ${open})`,
        ...capped(
            findings.map((f) =>
                `  ${f.raisedAt} · ${spendingFindingSubject(f)} · ${f.severity} · ${f.status} (finding ${f.id})`),
            'findings',
        ),
        '',
        `Kill events that reached this agent in the period: ${kills.length}`,
        ...capped(
            kills.map((k) =>
                `  ${k.engagedAt} · ${KILL_REACH[k.reach]}${k.ownerDeparted ? ', because its accountable owner had left' : ''}` +
                ` · ${k.liftedAt === null ? 'in force at the end of the period or at this emission' : `lifted ${k.liftedAt}`} (kill ${k.id})`),
            'kill events',
        ),
    ];
    if (spendingReadWasBounded(facts)) {
        lines.push('', 'BOUNDED: the emitter stopped reading at its bound, so the counts above describe what was read, not the whole period.');
    }
    lines.push('', `Population digest: ${digest}`, '', SPENDING_REDACTION_CONTRACT);

    return {
        title: `Agent spending authority — agent ${agentId} — ${period.label}${completeness === 'COMPLETE' ? '' : ' — INCOMPLETE'}`,
        content: lines.join('\n'),
        completeness,
    };
}
