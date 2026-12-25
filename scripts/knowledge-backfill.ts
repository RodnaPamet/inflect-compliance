/**
 * Offer the knowledge index the sources stored before it was turned on
 * (`src/app-layer/services/knowledge-backfill.ts`, whose docstring is the
 * contract). This file resolves the tenants and prints the result.
 *
 * Without `--confirm` it only plans: it reads ids and writes nothing. With it,
 * it enqueues the `knowledge-index` job the write paths enqueue, and one
 * `notes-index` job for a workspace's vault notes; files run in the nightly
 * parser window, every other source at once.
 *
 * It prints ids of tenants (slugs), counts, and for the files the index does
 * not hold how their last run ended (codes, `knowledge-index-last-runs.ts`):
 * never a row id, a title, text or a file name.
 *
 * `--totals` prints ONE line for the whole run instead, with no tenant in it,
 * and withholds an error's message. It is how the `VM apply` actions
 * `knowledge-backfill-preflight` and `knowledge-backfill` run this, because
 * their log is public (`deploy/vm-apply/remote.sh`, which keeps only lines
 * starting `[knowledge-backfill] `).
 *
 * ## Usage
 *   node dist/knowledge-backfill.mjs --tenant=<slug-or-id> [--totals] [--confirm]
 *   node dist/knowledge-backfill.mjs --all [--totals] [--confirm]
 */
import { prisma } from '@/lib/prisma';
import { backfillTenantKnowledge, type KnowledgeBackfillCounts, type KnowledgeBackfillResult } from '@/app-layer/services/knowledge-backfill';
import {
    describeUnindexedFiles,
    mergeUnindexedFiles,
    readKnowledgeIndexRunRecords,
    type KnowledgeIndexRunRecords,
    type UnindexedFiles,
} from '@/app-layer/services/knowledge-index-last-runs';

/** The most tenants one `--all` run walks; more is refused, never cut short. */
export const BACKFILL_MAX_TENANTS = 1000;

export interface BackfillDeps {
    readonly tenants: (arg: string | null) => Promise<ReadonlyArray<{ id: string; slug: string }>>;
    /** What the queue remembers, read once and BEFORE anything is enqueued. */
    readonly records: () => Promise<KnowledgeIndexRunRecords>;
    readonly unindexed: (tenantId: string, fileRecordIds: readonly string[], records: KnowledgeIndexRunRecords) => Promise<UnindexedFiles[]>;
    readonly backfill: (input: { tenantId: string; confirm: boolean }) => Promise<KnowledgeBackfillResult>;
    readonly out: (line: string) => void;
    readonly err: (line: string) => void;
}

async function liveTenants(arg: string | null): Promise<ReadonlyArray<{ id: string; slug: string }>> {
    return prisma.tenant.findMany({
        where: arg === null ? { deletedAt: null } : { OR: [{ id: arg }, { slug: arg }], deletedAt: null },
        select: { id: true, slug: true },
        orderBy: { slug: 'asc' },
        take: BACKFILL_MAX_TENANTS + 1,
    });
}

const DEFAULT_DEPS: BackfillDeps = {
    tenants: liveTenants,
    records: readKnowledgeIndexRunRecords,
    unindexed: describeUnindexedFiles,
    backfill: backfillTenantKnowledge,
    out: (line) => console.info(line),
    err: (line) => console.error(line),
};

type Counts = KnowledgeBackfillCounts;
/** One value per source, so a source added to the counts is added to every line here or `tsc` fails. */
const perSource = <T>(of: (source: keyof Counts) => T): Record<keyof Counts, T> => ({
    policyVersions: of('policyVersions'),
    controls: of('controls'),
    questionnaireAnswers: of('questionnaireAnswers'),
    notes: of('notes'),
    files: of('files'),
});
const add = (a: Counts, b: Counts): Counts => perSource((s) => a[s] + b[s]);
const NONE: Counts = perSource(() => 0);

/** One tenant's result as counts and codes. */
function reportOf(r: KnowledgeBackfillResult, unindexedFiles: UnindexedFiles[]) {
    return {
        outcome: r.outcome,
        ...(r.outcome === 'REFUSED' ? { reason: r.reason } : {}),
        candidates: {
            policyVersions: r.plan.policyVersionIds.length,
            controls: r.plan.controlIds.length,
            questionnaireAnswers: r.plan.answerIds.length,
            notes: r.plan.unindexedNotes,
            files: r.plan.fileRecordIds.length,
        },
        unindexedFiles,
        alreadyIndexed: r.plan.alreadyIndexed,
        truncated: r.plan.truncated,
        ...(r.outcome === 'PLANNED' ? {} : { enqueued: r.enqueued }),
    };
}
type Report = ReturnType<typeof reportOf>;

/** Every tenant's counts added up. It names no tenant and does not say how many there are. */
function totalsOf(reports: readonly Report[], confirm: boolean) {
    const refused = [...new Set(reports.flatMap((r) => (r.reason ? [r.reason] : [])))].sort();
    return {
        outcome: refused.length > 0 ? 'REFUSED' : confirm ? 'ENQUEUED' : 'PLANNED',
        ...(refused.length > 0 ? { reasons: refused } : {}),
        candidates: reports.map((r) => r.candidates).reduce(add, NONE),
        unindexedFiles: mergeUnindexedFiles(reports.flatMap((r) => r.unindexedFiles)),
        alreadyIndexed: reports.map((r) => r.alreadyIndexed).reduce(add, NONE),
        truncated: perSource((s) => reports.some((r) => r.truncated[s])),
        ...(confirm ? { enqueued: reports.map((r) => r.enqueued ?? NONE).reduce(add, NONE) } : {}),
    };
}

/** One line per tenant (one line in all with `--totals`), counts and codes only. Exit 0 when every tenant planned or enqueued; 1 on a refusal; 2 on usage. */
export async function run(argv: readonly string[], deps: BackfillDeps = DEFAULT_DEPS): Promise<number> {
    const tenantArg = argv.find((a) => a.startsWith('--tenant='))?.slice('--tenant='.length) ?? null;
    const all = argv.includes('--all');
    const confirm = argv.includes('--confirm');
    const totals = argv.includes('--totals');
    if ((tenantArg === null) === !all || tenantArg === '') {
        deps.err('usage: knowledge-backfill (--tenant=<slug-or-id> | --all) [--totals] [--confirm]');
        return 2;
    }
    const tenants = await deps.tenants(tenantArg);
    if (tenants.length === 0) {
        deps.err('[knowledge-backfill] REFUSED TENANT_NOT_FOUND: no live tenant matches');
        return 1;
    }
    if (tenants.length > BACKFILL_MAX_TENANTS) {
        deps.err(`[knowledge-backfill] REFUSED TOO_MANY_TENANTS: more than ${BACKFILL_MAX_TENANTS}; run per tenant`);
        return 1;
    }
    const records = await deps.records();
    const reports: Report[] = [];
    for (const tenant of tenants) {
        const r = await deps.backfill({ tenantId: tenant.id, confirm });
        const report = reportOf(r, await deps.unindexed(tenant.id, r.plan.fileRecordIds, records));
        reports.push(report);
        if (!totals) deps.out(JSON.stringify({ tenant: tenant.slug, ...report }));
    }
    if (totals) deps.out(`[knowledge-backfill] totals ${JSON.stringify(totalsOf(reports, confirm))}`);
    return reports.some((r) => r.outcome === 'REFUSED') ? 1 : 0;
}

export async function main(argv: readonly string[]): Promise<number> {
    try {
        return await run(argv);
    } catch (err) {
        // An error's message can carry a connection string or a row; its class cannot.
        const detail = argv.includes('--totals')
            ? `${err instanceof Error ? err.constructor.name : typeof err} (message withheld by --totals)`
            : err instanceof Error
              ? err.message
              : err;
        console.error('[knowledge-backfill] FAILED', detail);
        return 1;
    } finally {
        await prisma.$disconnect().catch(() => {});
    }
}
