/**
 * How one framework's coverage and evidence stood at two instants, and what
 * changed between them. Pure: the caller hands over the facts of each instant
 * (`CoverageHistoryRepository`) and the catalogue as it stands today.
 *
 * NO RULE OF ITS OWN. What each date says is what the live surfaces would have
 * said on it:
 *   - COVERED: a control that was not deleted was linked to the requirement, in
 *     either representation of the framework (`computeCoverage`; applicability
 *     plays no part there and none here);
 *   - EVIDENCED: an applicable one of those controls held evidence that counts
 *     (`isCoverageQualifyingEvidence`, asked at that instant);
 *   - REACHED THROUGH A MAPPING: `pairedRequirementReach`, which its own test
 *     holds to `computeInheritedCoverage`. NIS2's two representations both count,
 *     on both dates: a date before that was decided is told by today's rule, or
 *     the decision itself would read as a change in the workspace.
 *
 * THE DENOMINATOR IS TODAY'S. Both dates are counted over the requirements the
 * framework has now and the packs chosen now, so a figure moves only because
 * the workspace or a mapping did.
 *
 * NET CHANGE. A link removed and put back between the dates is no change: the
 * question is how the two dates differ, not all that happened.
 */
import { isCoverageQualifyingEvidence } from '@/lib/compliance/coverage-evidence';
import type { ControlThen, EvidenceLinkThen, EvidenceThen, MappingThen, RequirementLinkThen } from '../repositories/CoverageHistoryRepository';
import type { MappingStrengthValue } from '../domain/requirement-mapping.types';
import { collapseLinksToOwnRequirements, type FamilyRequirementAliases } from './framework-representation-aliases';
import { pairedRequirementReach, withArticles, type ObligationRef, type PairedReach } from './paired-requirement-reach';

export interface CoverageCatalogue {
    readonly family: string;
    /** The framework's own requirements in scope, in its order, with canonical codes. */
    readonly requirements: readonly { readonly id: string; readonly code: string }[];
    readonly aliases: FamilyRequirementAliases;
    /** Every requirement row a link or a mapping may name, as its obligation. */
    readonly obligations: ReadonlyMap<string, ObligationRef>;
}

export interface CoverageFacts {
    readonly at: Date;
    readonly requirementLinks: readonly RequirementLinkThen[];
    /** Of the controls linked on EITHER date, those that were there and not deleted on this one. */
    readonly controls: readonly ControlThen[];
    readonly mappings: readonly MappingThen[];
    /** Absent when the reader may not see evidence: then nothing is said about it. Items as controls: those linked on either date. */
    readonly evidence?: { readonly links: readonly EvidenceLinkThen[]; readonly items: readonly EvidenceThen[] };
}

export type ReachThen = PairedReach['status'];

export interface RequirementThen {
    readonly covered: boolean;
    /** NULL when evidence is withheld. */
    readonly evidenced: boolean | null;
    readonly reach: ReachThen;
}

export interface CoverageFigures {
    readonly total: number;
    readonly covered: number;
    /** NULL when evidence is withheld, or no requirement had a control to hold any. */
    readonly evidenced: number | null;
    /** No control of its own, reached through a mapping. */
    readonly partiallyCovered: number;
    readonly reviewNeeded: number;
    readonly notCovered: number;
}

/** Why an evidence item that counted for a control no longer does. */
export type EvidenceLossCause = 'DELETED' | 'UNLINKED' | 'EXPIRED' | 'ARCHIVED' | 'STATUS';

export interface EvidenceLoss {
    readonly controlId: string;
    readonly evidenceId: string;
    readonly cause: EvidenceLossCause;
    /** With STATUS: what it is instead of approved. */
    readonly status?: EvidenceThen['evidenceStatus'];
}

export interface MappedRouteChange {
    /** The obligation in the other framework. */
    readonly from: ObligationRef;
    /** The strength it reached this requirement with, or NULL if it did not. */
    readonly before: MappingStrengthValue | null;
    readonly after: MappingStrengthValue | null;
    /** What moved: the mapping, or the workspace's controls on the other end. */
    readonly because: 'MAPPING' | 'CONTROLS' | 'BOTH';
    /**
     * Where the workspace's controls were linked, on either date. Present only
     * when that is not `from` alone: an article under the library row it names.
     */
    readonly linkedCodes?: readonly string[];
}

export interface RequirementChange {
    readonly requirementId: string;
    readonly direction: 'DOWN' | 'UP' | 'SAME';
    readonly before: RequirementThen;
    readonly after: RequirementThen;
    readonly controlsAdded: readonly string[];
    readonly controlsRemoved: readonly { readonly controlId: string; readonly cause: 'UNLINKED' | 'CONTROL_DELETED' }[];
    /** Linked on both dates, and counting towards evidence on only one of them. */
    readonly applicabilityChanged: readonly { readonly controlId: string; readonly applicable: boolean }[];
    /**
     * Of the controls that count on both dates. One that came, went or changed
     * its applicability brings or takes its evidence with it, and is named above.
     */
    readonly evidenceGained: readonly EvidenceLinkThen[];
    readonly evidenceLost: readonly EvidenceLoss[];
    /** Only for a requirement with no control of its own on one of the dates: with one, a mapping decides nothing. */
    readonly routes: readonly MappedRouteChange[];
}

export type CoverageComparison = {
    /** NULL for a date on which nothing the workspace held reached this framework: not assessed, never 0 %. */
    readonly before: CoverageFigures | null;
    readonly after: CoverageFigures | null;
    /** Down first, then up, then the rest; each in the framework's order. */
    readonly changes: readonly RequirementChange[];
};

const pair = (a: string, b: string) => `${a} ${b}`;
const keyOf = (o: ObligationRef) => `${o.family}::${o.code}`;

function assess(catalogue: CoverageCatalogue, facts: CoverageFacts) {
    const controls = new Map(facts.controls.map((c) => [c.controlId, c]));
    const links = facts.requirementLinks.filter((l) => controls.has(l.controlId));
    const items = new Map((facts.evidence?.items ?? []).map((e) => [e.evidenceId, e]));
    const counts = (id: string) => {
        const e = items.get(id);
        return e !== undefined && isCoverageQualifyingEvidence(
            { status: e.evidenceStatus, isArchived: e.archived, deletedAt: e.deleted ? facts.at : null, expiredAt: e.expiredAt }, facts.at,
        );
    };
    const evidenceOf = new Map<string, string[]>();
    for (const { controlId, evidenceId } of facts.evidence?.links ?? []) {
        if (counts(evidenceId)) evidenceOf.set(controlId, [...(evidenceOf.get(controlId) ?? []), evidenceId]);
    }

    const own = new Map(catalogue.requirements.map((r) => [r.id, { controls: new Map<string, boolean>(), evidence: new Map<string, EvidenceLinkThen>() }]));
    for (const link of collapseLinksToOwnRequirements(links.map((l) => ({ ...l, control: { id: l.controlId } })), catalogue.aliases)) {
        const at = own.get(link.requirementId);
        if (!at) continue;
        const applicable = (link.applicability ?? controls.get(link.controlId)!.applicability) !== 'NOT_APPLICABLE';
        at.controls.set(link.controlId, applicable);
        if (!applicable) continue;
        for (const evidenceId of evidenceOf.get(link.controlId) ?? []) {
            at.evidence.set(pair(link.controlId, evidenceId), { controlId: link.controlId, evidenceId });
        }
    }

    const byObligation = new Map<string, Set<string>>();
    for (const link of links) {
        const obligation = catalogue.obligations.get(link.requirementId);
        if (!obligation) continue;
        const key = keyOf(obligation);
        byObligation.set(key, (byObligation.get(key) ?? new Set()).add(link.controlId));
    }
    const mappings = facts.mappings.flatMap((m) => {
        const [from, to] = [catalogue.obligations.get(m.sourceRequirementId), catalogue.obligations.get(m.targetRequirementId)];
        return from && to ? [{ from, to, strength: m.strength as MappingStrengthValue }] : [];
    });
    const reach = pairedRequirementReach(catalogue.family, catalogue.requirements.map((r) => r.code), mappings, byObligation);

    const state = (r: { id: string; code: string }): RequirementThen => {
        const at = own.get(r.id)!;
        return {
            covered: at.controls.size > 0,
            evidenced: facts.evidence ? at.evidence.size > 0 : null,
            reach: reach.get(r.code)!.status,
        };
    };
    /** Which of the codes a mapping from this obligation starts at held a control. Not only whether one did: an article says less than its row. */
    const heldOn = ({ family, code }: ObligationRef) =>
        withArticles(family, code).map((start) => start.code).filter((start) => (byObligation.get(keyOf({ family, code: start }))?.size ?? 0) > 0);
    return { controls, links, items, own, state, heldOn, routes: (code: string) => reach.get(code)!.routes };
}

type Assessed = ReturnType<typeof assess>;

function figures(catalogue: CoverageCatalogue, assessed: Assessed, withEvidence: boolean): CoverageFigures | null {
    const states = catalogue.requirements.map(assessed.state);
    const count = (reach: ReachThen) => states.filter((s) => s.reach === reach).length;
    const notCovered = count('NOT_COVERED');
    if (notCovered === states.length) return null;
    const covered = states.filter((s) => s.covered).length;
    return {
        total: states.length,
        covered,
        evidenced: withEvidence && covered > 0 ? states.filter((s) => s.evidenced === true).length : null,
        partiallyCovered: count('PARTIALLY_COVERED'),
        reviewNeeded: count('REVIEW_NEEDED'),
        notCovered,
    };
}

/** Evidenced, else covered, else reached through a mapping, else needing review, else nothing. */
function standing(s: RequirementThen): number {
    if (s.evidenced) return 4;
    return { DIRECT: 3, PARTIALLY_COVERED: 2, REVIEW_NEEDED: 1, NOT_COVERED: 0 }[s.reach];
}

export function compareCoverage(catalogue: CoverageCatalogue, before: CoverageFacts, after: CoverageFacts): CoverageComparison {
    const [then, now] = [assess(catalogue, before), assess(catalogue, after)];
    const evidenceLinkedAfter = new Set((after.evidence?.links ?? []).map((l) => pair(l.controlId, l.evidenceId)));

    const whyLost = ({ controlId, evidenceId }: EvidenceLinkThen): EvidenceLoss => {
        const lost = (cause: EvidenceLossCause) => ({ controlId, evidenceId, cause });
        const item = now.items.get(evidenceId);
        // Asked first: an item deleted for good takes its links along.
        if (!item || item.deleted) return lost('DELETED');
        if (!evidenceLinkedAfter.has(pair(controlId, evidenceId))) return lost('UNLINKED');
        if (item.expiredAt && item.expiredAt <= after.at) return lost('EXPIRED');
        if (item.archived) return lost('ARCHIVED');
        return { ...lost('STATUS'), status: item.evidenceStatus };
    };

    const changes = catalogue.requirements.flatMap((r): RequirementChange[] => {
        const [was, is] = [then.own.get(r.id)!, now.own.get(r.id)!];
        const [stateBefore, stateAfter] = [then.state(r), now.state(r)];
        const moved = standing(stateAfter) - standing(stateBefore);

        const routes: MappedRouteChange[] = [];
        if (!stateBefore.covered || !stateAfter.covered) {
            const [into, intoNow] = [then.routes(r.code), now.routes(r.code)];
            for (const key of [...new Set([...into.keys(), ...intoNow.keys()])].sort()) {
                const [a, b] = [into.get(key), intoNow.get(key)];
                const from = (a ?? b)!.from;
                const [reachedBefore, reachedAfter] = [a?.reached ?? null, b?.reached ?? null];
                if (reachedBefore === reachedAfter) continue;
                const mappingMoved = a?.mapped !== b?.mapped;
                const [heldBefore, heldAfter] = [then.heldOn(from), now.heldOn(from)];
                const heldMoved = heldBefore.join() !== heldAfter.join();
                const linkedCodes = [...new Set([...heldBefore, ...heldAfter])];
                const because = mappingMoved && heldMoved ? 'BOTH' : mappingMoved ? 'MAPPING' : 'CONTROLS';
                routes.push({
                    from, before: reachedBefore, after: reachedAfter, because,
                    ...(linkedCodes.some((code) => code !== from.code) ? { linkedCodes } : {}),
                });
            }
        }

        const countsOnBoth = ({ controlId }: EvidenceLinkThen) => was.controls.get(controlId) === true && is.controls.get(controlId) === true;
        const change: RequirementChange = {
            requirementId: r.id,
            direction: moved < 0 ? 'DOWN' : moved > 0 ? 'UP' : 'SAME',
            before: stateBefore,
            after: stateAfter,
            controlsAdded: [...is.controls.keys()].filter((id) => !was.controls.has(id)).sort(),
            controlsRemoved: [...was.controls.keys()].filter((id) => !is.controls.has(id)).sort()
                .map((controlId) => ({ controlId, cause: now.controls.has(controlId) ? 'UNLINKED' : 'CONTROL_DELETED' })),
            applicabilityChanged: [...is.controls].filter(([id, applicable]) => was.controls.has(id) && was.controls.get(id) !== applicable)
                .map(([controlId, applicable]) => ({ controlId, applicable })),
            evidenceGained: [...is.evidence].filter(([key, e]) => !was.evidence.has(key) && countsOnBoth(e)).map(([, e]) => e),
            evidenceLost: [...was.evidence].filter(([key, e]) => !is.evidence.has(key) && countsOnBoth(e)).map(([, e]) => whyLost(e)),
            routes,
        };
        const what = [change.controlsAdded, change.controlsRemoved, change.applicabilityChanged, change.evidenceGained, change.evidenceLost, routes];
        return what.every((list) => list.length === 0) ? [] : [change];
    });

    const order = { DOWN: 0, UP: 1, SAME: 2 } as const;
    return {
        before: figures(catalogue, then, before.evidence !== undefined),
        after: figures(catalogue, now, after.evidence !== undefined),
        changes: changes.map((c, i) => [c, i] as const).sort(([a, i], [b, j]) => order[a.direction] - order[b.direction] || i - j).map(([c]) => c),
    };
}
