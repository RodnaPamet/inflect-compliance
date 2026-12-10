/**
 * Offer the knowledge index the sources stored before it was turned on
 * (`src/app-layer/services/knowledge-backfill.ts`, whose docstring is the
 * contract). This file resolves the tenants and prints the result.
 *
 * Without `--confirm` it only plans: it reads ids and writes nothing. With it,
 * it enqueues the `knowledge-index` job the write paths enqueue; policy
 * versions run at once, files in the nightly parser window.
 *
 * It prints ids of tenants (slugs) and counts only: never a row id, a title,
 * text or a file name.
 *
 * ## Usage
 *   node dist/knowledge-backfill.mjs --tenant=<slug-or-id> [--confirm]
 *   node dist/knowledge-backfill.mjs --all [--confirm]
 */
import { prisma } from '@/lib/prisma';
import { backfillTenantKnowledge, type KnowledgeBackfillResult } from '@/app-layer/services/knowledge-backfill';

/** The most tenants one `--all` run walks; more is refused, never cut short. */
export const BACKFILL_MAX_TENANTS = 1000;

export interface BackfillDeps {
    readonly tenants: (arg: string | null) => Promise<ReadonlyArray<{ id: string; slug: string }>>;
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
    backfill: backfillTenantKnowledge,
    out: (line) => console.info(line),
    err: (line) => console.error(line),
};

/** One line per tenant, counts only. Exit 0 when every tenant planned or enqueued; 1 on a refusal; 2 on usage. */
export async function run(argv: readonly string[], deps: BackfillDeps = DEFAULT_DEPS): Promise<number> {
    const tenantArg = argv.find((a) => a.startsWith('--tenant='))?.slice('--tenant='.length) ?? null;
    const all = argv.includes('--all');
    const confirm = argv.includes('--confirm');
    if ((tenantArg === null) === !all || tenantArg === '') {
        deps.err('usage: knowledge-backfill (--tenant=<slug-or-id> | --all) [--confirm]');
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
    let code = 0;
    for (const tenant of tenants) {
        const r = await deps.backfill({ tenantId: tenant.id, confirm });
        if (r.outcome === 'REFUSED') code = 1;
        deps.out(
            JSON.stringify({
                tenant: tenant.slug,
                outcome: r.outcome,
                ...(r.outcome === 'REFUSED' ? { reason: r.reason } : {}),
                candidates: { policyVersions: r.plan.policyVersionIds.length, files: r.plan.fileRecordIds.length },
                alreadyIndexed: r.plan.alreadyIndexed,
                truncated: r.plan.truncated,
                ...(r.outcome === 'PLANNED' ? {} : { enqueued: r.enqueued }),
            }),
        );
    }
    return code;
}

export async function main(argv: readonly string[]): Promise<number> {
    try {
        return await run(argv);
    } catch (err) {
        console.error('[knowledge-backfill] FAILED', err instanceof Error ? err.message : err);
        return 1;
    } finally {
        await prisma.$disconnect().catch(() => {});
    }
}
