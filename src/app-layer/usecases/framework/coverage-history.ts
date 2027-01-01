/**
 * How one framework stood on two dates, from the record the database keeps
 * (`CoverageHistoryEvent`, `RequirementMappingRevision`; owner decision,
 * 2026-12-31). The rules are `services/coverage-over-time.ts`'s; this loads the
 * facts of each date and adds the names a reader needs.
 *
 *   - A DATE is a day in UTC, and stands for its end; today stands for now.
 *   - NEVER BEFORE THE RECORD. A date before the day it began for this
 *     workspace is refused with a reason, and so is one that has not come.
 *   - A CUT READ GIVES NO COMPARISON. It is named, with its limit: from part of
 *     the links, a link past the limit would read as one that was removed.
 *   - ZERO IS NOT ASSESSED. A date on which nothing the workspace held reached
 *     the framework has no figures, not figures of nought.
 *   - EVIDENCE needs `evidence.view` beside the page's `frameworks.view`.
 *     Without it nothing is said about evidence, and nothing of it is read.
 *   - A CONTROL'S NAME needs `controls.view`. Without it the change is listed,
 *     and says that the name is withheld, never that the control is deleted.
 *   - NAMES ARE TODAY'S. A control or an item deleted since has none: the
 *     record holds ids, and what was deleted is not shown again here.
 *   - SWITCHED OFF by default (`TenantSecuritySettings.coverageHistoryEnabled`):
 *     the answer is `{ enabled: false }` and nothing is worked out. The record
 *     itself is kept either way.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { INHERITED_REQUIREMENT_CAP } from '@/lib/inherited-reach-bounds';
import { MAPPING_EDGE_CAP } from '@/lib/mapping-edge-cap';
import { logger } from '@/lib/observability/logger';
import { canonicalRequirementCode, frameworkFamilyId, requirementCodeSpellings } from '../../domain/framework-representation';
import { canViewDomain } from '../../policies/discovery.policies';
import { assertCanViewFrameworks } from '../../policies/framework.policies';
import { CoverageHistoryRepository } from '../../repositories/CoverageHistoryRepository';
import {
    compareCoverage,
    type CoverageFacts,
    type CoverageFigures,
    type EvidenceLoss,
    type MappedRouteChange,
    type RequirementChange,
} from '../../services/coverage-over-time';
import { resolveFamilyRequirementAliases } from '../../services/framework-representation-aliases';
import { loadFrameworkCatalogue } from '../../services/inherited-requirement-coverage';
import { resolvePairedLibraryRows } from '../../services/paired-library-rows';
import { withArticles } from '../../services/paired-requirement-reach';
import type { RequestContext } from '../../types';
import { partitionByScope, resolveRequirementScope } from './pack-scope';

/** How many rows one date may rest on. Past any of them there is no comparison. */
export const COVERAGE_HISTORY_READ_CAPS = {
    requirements: INHERITED_REQUIREMENT_CAP,
    mappings: MAPPING_EDGE_CAP,
    requirementLinks: 10_000,
    evidenceLinks: 10_000,
} as const;
export type CoverageHistoryRead = keyof typeof COVERAGE_HISTORY_READ_CAPS;

/** Why the two dates were not taken; `details.reason` of the 400. */
export type CoverageHistoryRefusal = 'HISTORY_NOT_STARTED' | 'DATE_BEFORE_HISTORY' | 'DATE_IN_FUTURE' | 'DATES_NOT_IN_ORDER';

export interface NamedControl {
    readonly controlId: string;
    /** NULL once the control is deleted, or when `controlWithheld`. */
    readonly control: { readonly code: string | null; readonly name: string } | null;
    /** The reader may not see controls, so nothing is said of this one's name. */
    readonly controlWithheld: boolean;
}
export interface NamedEvidence extends NamedControl {
    readonly evidenceId: string;
    /** NULL once the item is deleted. */
    readonly title: string | null;
}

export interface CoverageHistoryChangeView extends Pick<RequirementChange, 'requirementId' | 'direction' | 'before' | 'after'> {
    readonly code: string;
    readonly title: string;
    readonly controlsAdded: readonly NamedControl[];
    readonly controlsRemoved: readonly (NamedControl & Pick<RequirementChange['controlsRemoved'][number], 'cause'>)[];
    readonly applicabilityChanged: readonly (NamedControl & { readonly applicable: boolean })[];
    readonly evidenceGained: readonly NamedEvidence[];
    readonly evidenceLost: readonly (NamedEvidence & Pick<EvidenceLoss, 'cause' | 'status'>)[];
    readonly routes: readonly (Omit<MappedRouteChange, 'from'> & {
        readonly framework: { readonly key: string; readonly name: string };
        readonly code: string;
        readonly title: string;
    })[];
}

export type InstantsCompared =
    | { readonly status: 'INCOMPLETE'; readonly read: CoverageHistoryRead; readonly cap: number }
    | {
          readonly status: 'COMPARED' | 'NOT_ASSESSED';
          readonly evidence: 'SHOWN' | 'WITHHELD';
          /** NULL: not assessed on that date. */
          readonly before: CoverageFigures | null;
          readonly after: CoverageFigures | null;
          readonly changes: readonly CoverageHistoryChangeView[];
      };
export type CoverageHistoryComparison = { readonly from: string; readonly to: string } & InstantsCompared;

export type FrameworkCoverageHistory =
    | { readonly enabled: false }
    | {
          readonly enabled: true;
          readonly framework: { readonly key: string; readonly name: string };
          /** The first day that can be compared; NULL while nothing is recorded. */
          readonly startsOn: string | null;
          readonly today: string;
          /** NULL until two dates are asked for. */
          readonly comparison: CoverageHistoryComparison | null;
      };

export interface CoverageHistoryOptions {
    /** Tests pin it. */
    readonly now?: Date;
    /** Smaller caps, for tests. No production caller passes any. */
    readonly caps?: Partial<Record<CoverageHistoryRead, number>>;
}

const dayOf = (at: Date) => at.toISOString().slice(0, 10);

class ReadCut extends Error {
    constructor(readonly read: CoverageHistoryRead, readonly cap: number) {
        super(`coverage history: ${read} past its limit`);
    }
}

export async function compareCoverageOverTime(
    ctx: RequestContext,
    frameworkKey: string,
    /** Two days, `YYYY-MM-DD`; absent to ask only which days there are. */
    dates: { readonly from: string; readonly to: string } | null,
    options: CoverageHistoryOptions = {},
): Promise<FrameworkCoverageHistory> {
    assertCanViewFrameworks(ctx);
    const now = options.now ?? new Date();
    const today = dayOf(now);

    return runInTenantContext(ctx, async (db) => {
        const settings = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { coverageHistoryEnabled: true },
        });
        if (!settings?.coverageHistoryEnabled) return { enabled: false };

        const framework = await db.framework.findFirst({
            where: { key: frameworkKey },
            select: { id: true, key: true, name: true, sourceUrn: true },
        });
        if (!framework) throw notFound('Framework not found');

        const started = await CoverageHistoryRepository.startedAt(db, ctx);
        const startsOn = started && dayOf(started);
        const answer = { enabled: true as const, framework: { key: framework.key, name: framework.name }, startsOn, today };
        if (!dates) return { ...answer, comparison: null };

        const { from, to } = dates;
        const because = (reason: CoverageHistoryRefusal) => ({ reason, startsOn });
        if (!startsOn) throw badRequest('Coverage history has not started yet.', because('HISTORY_NOT_STARTED'));
        if (from < startsOn || to < startsOn) throw badRequest('One of the days is before coverage history began.', because('DATE_BEFORE_HISTORY'));
        if (from > today || to > today) throw badRequest('One of the days has not come yet.', because('DATE_IN_FUTURE'));
        if (from >= to) throw badRequest('The first day must be before the second.', because('DATES_NOT_IN_ORDER'));

        const endOf = (day: string) => new Date(Math.min(Date.parse(`${day}T23:59:59.999Z`), now.getTime()));
        const compared = await compareInstants(db, ctx, framework, [endOf(from), endOf(to)], options.caps);
        if (compared.status === 'INCOMPLETE') {
            // The reader can do nothing about a limit, so the operator is told.
            logger.warn('Coverage dates not compared: a read stopped at its limit', {
                component: 'coverage-history', tenantId: ctx.tenantId, frameworkKey, read: compared.read, cap: compared.cap,
            });
        }
        return { ...answer, comparison: { from, to, ...compared } };
    });
}

/**
 * The comparison itself, at any two instants. It asks for no permission but the
 * evidence one: the caller above has asked for the framework's, and the replay
 * test is its only other caller.
 */
export async function compareInstants(
    db: PrismaTx,
    ctx: RequestContext,
    framework: { readonly id: string; readonly key: string; readonly sourceUrn: string | null },
    instants: readonly [Date, Date],
    caps: CoverageHistoryOptions['caps'] = {},
): Promise<InstantsCompared> {
    try {
        return await compare(db, ctx, framework, instants, { ...COVERAGE_HISTORY_READ_CAPS, ...caps });
    } catch (error) {
        if (error instanceof ReadCut) return { status: 'INCOMPLETE', read: error.read, cap: error.cap };
        throw error;
    }
}

async function compare(
    db: PrismaTx,
    ctx: RequestContext,
    framework: { readonly id: string; readonly key: string; readonly sourceUrn: string | null },
    instants: readonly [Date, Date],
    caps: Readonly<Record<CoverageHistoryRead, number>>,
): Promise<Exclude<InstantsCompared, { status: 'INCOMPLETE' }>> {
    const whole = <T,>(read: CoverageHistoryRead, rows: T[]): T[] => {
        if (rows.length > caps[read]) throw new ReadCut(read, caps[read]);
        return rows;
    };

    // ── The catalogue, as it stands today ──
    const family = frameworkFamilyId(framework);
    const requirements = partitionByScope(
        await resolveRequirementScope(db, ctx.tenantId, framework.id),
        whole('requirements', await db.frameworkRequirement.findMany({
            where: { frameworkId: framework.id, deprecatedAt: null },
            select: { id: true, code: true, title: true },
            orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
            take: caps.requirements + 1,
        })),
    ).inScope;
    const aliases = await resolveFamilyRequirementAliases(db, framework, requirements);
    // Where NIS2's mappings land: never in `aliases`, which decides what is a requirement's own.
    const paired = await resolvePairedLibraryRows(db, framework, requirements, caps.requirements);
    if (paired.truncated) throw new ReadCut('requirements', caps.requirements);

    const mappings = await each(instants, async (at) =>
        whole('mappings', await CoverageHistoryRepository.mappingsInto(db, ctx, [...aliases.lookupIds, ...paired.rows.keys()], at, caps.mappings + 1)));

    // The other end of every mapping, in each representation and spelling of its framework,
    // and each article under it.
    const byId = new Map((await loadFrameworkCatalogue(db)).map((f) => [f.id, { ...f, family: frameworkFamilyId(f) }]));
    const obligationOf = (r: { code: string; frameworkId: string }) => {
        const of = byId.get(r.frameworkId)?.family ?? '';
        return { family: of, code: canonicalRequirementCode(of, r.code) };
    };
    const select = { id: true, code: true, title: true, frameworkId: true } as const;
    const sourceIds = [...new Set(mappings.flat().map((m) => m.sourceRequirementId))];
    const sources = await db.frameworkRequirement.findMany({ where: { id: { in: sourceIds } }, select, take: sourceIds.length });
    const families = new Set(sources.map((s) => byId.get(s.frameworkId)?.family));
    const siblings = whole('requirements', await db.frameworkRequirement.findMany({
        where: {
            frameworkId: { in: [...byId.values()].filter((f) => families.has(f.family)).map((f) => f.id) },
            code: { in: [...new Set(sources.flatMap((s) => {
                const of = obligationOf(s);
                return [...requirementCodeSpellings(of.family, s.code), ...withArticles(of.family, of.code).map((start) => start.code)];
            }))] },
            deprecatedAt: null,
        },
        select,
        orderBy: { id: 'asc' },
        take: caps.requirements + 1,
    }));
    const own = requirements.map((r) => ({ id: r.id, code: canonicalRequirementCode(family, r.code) }));
    const ownCode = new Map(own.map((r) => [r.id, r.code]));
    const obligations = new Map([
        ...[...sources, ...siblings].map((r) => [r.id, obligationOf(r)] as const),
        ...[...paired.rows].map(([rowId, { code }]) => [rowId, { family, code }] as const),
        ...[...aliases.toOwnRequirementId].map(([anyId, ownId]) => [anyId, { family, code: ownCode.get(ownId)! }] as const),
    ]);

    // ── What the workspace held on each date ──
    const evidenceShown = canViewDomain(ctx, 'evidence');
    const linkable = [...new Set([...aliases.lookupIds, ...siblings.map((s) => s.id)])];
    // A control or an item is read on BOTH dates when it was linked on either:
    // the second date says what became of one that is no longer linked.
    const requirementLinks = await each(instants, async (at) =>
        whole('requirementLinks', await CoverageHistoryRepository.requirementLinks(db, ctx, linkable, at, caps.requirementLinks + 1)));
    const linked = requirementLinks.flat();
    const controls = await each(instants, async (at) => CoverageHistoryRepository.controls(db, ctx, [...new Set(linked.map((l) => l.controlId))], at));
    const onOwn = [...new Set(linked.filter((l) => aliases.toOwnRequirementId.has(l.requirementId)).map((l) => l.controlId))];
    const evidenceLinks = evidenceShown
        ? await each(instants, async (at) => whole('evidenceLinks', await CoverageHistoryRepository.evidenceLinks(db, ctx, onOwn, at, caps.evidenceLinks + 1)))
        : [[], []];
    const evidenceIds = [...new Set(evidenceLinks.flat().map((l) => l.evidenceId))];
    const items = await each(instants, async (at) => CoverageHistoryRepository.evidence(db, ctx, evidenceIds, at));

    const [before, after] = instants.map((at, i): CoverageFacts => ({
        at,
        requirementLinks: requirementLinks[i],
        controls: controls[i],
        mappings: mappings[i],
        ...(evidenceShown ? { evidence: { links: evidenceLinks[i], items: items[i] } } : {}),
    }));
    const compared = compareCoverage({ family, requirements: own, aliases, obligations }, before, after);

    // ── Names, for what changed ──
    const named = compared.changes;
    const controlIds = [...new Set(named.flatMap((c) =>
        [...c.controlsAdded, ...[...c.controlsRemoved, ...c.applicabilityChanged, ...c.evidenceGained, ...c.evidenceLost].map((x) => x.controlId)]))];
    const controlWithheld = !canViewDomain(ctx, 'controls');
    const controlName = new Map(controlWithheld ? [] : (await db.control.findMany({
        where: { tenantId: ctx.tenantId, id: { in: controlIds }, deletedAt: null }, select: { id: true, code: true, name: true }, take: controlIds.length,
    })).map((c) => [c.id, { code: c.code, name: c.name }]));
    const itemIds = [...new Set(named.flatMap((c) => [...c.evidenceGained, ...c.evidenceLost].map((e) => e.evidenceId)))];
    const titleOf = new Map((await db.evidence.findMany({
        where: { tenantId: ctx.tenantId, id: { in: itemIds }, deletedAt: null }, select: { id: true, title: true }, take: itemIds.length,
    })).map((e) => [e.id, e.title]));
    const control = (controlId: string): NamedControl => ({ controlId, control: controlName.get(controlId) ?? null, controlWithheld });
    const requirementOf = new Map(requirements.map((r) => [r.id, r]));
    const sourceOf = new Map([...sources].reverse().map((s) => {
        const { family: f, code } = obligationOf(s);
        return [`${f}::${code}`, s] as const;
    }));

    return {
        status: compared.before || compared.after ? 'COMPARED' : 'NOT_ASSESSED',
        evidence: evidenceShown ? 'SHOWN' : 'WITHHELD',
        before: compared.before,
        after: compared.after,
        changes: named.map((c) => ({
            requirementId: c.requirementId,
            code: requirementOf.get(c.requirementId)!.code,
            title: requirementOf.get(c.requirementId)!.title,
            direction: c.direction,
            before: c.before,
            after: c.after,
            controlsAdded: c.controlsAdded.map(control),
            controlsRemoved: c.controlsRemoved.map((x) => ({ ...control(x.controlId), cause: x.cause })),
            applicabilityChanged: c.applicabilityChanged.map((x) => ({ ...control(x.controlId), applicable: x.applicable })),
            evidenceGained: c.evidenceGained.map((e) => ({ ...control(e.controlId), evidenceId: e.evidenceId, title: titleOf.get(e.evidenceId) ?? null })),
            evidenceLost: c.evidenceLost.map(({ controlId, ...e }) => ({ ...control(controlId), ...e, title: titleOf.get(e.evidenceId) ?? null })),
            routes: c.routes.map(({ from: obligation, ...route }) => {
                const source = sourceOf.get(`${obligation.family}::${obligation.code}`)!;
                const of = byId.get(source.frameworkId)!;
                return { ...route, framework: { key: of.key, name: of.name }, code: source.code, title: source.title };
            }),
        })),
    };
}

/** One after the other: a transaction has one connection. */
async function each<T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = [];
    for (const item of items) out.push(await read(item));
    return out;
}
