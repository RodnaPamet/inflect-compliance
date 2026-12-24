/**
 * EU AI Act AI-System Registry — repository.
 *
 * Every query filters by `tenantId` (defence in depth on top of RLS). All
 * writes run inside `runInTenantContext` at the usecase layer, so `db` here is
 * always the tenant-bound client.
 */
import { Prisma, AiRiskTier, AiSystemStatus } from '@prisma/client';
import type { AiDeploymentRole } from '@prisma/client';
import { PrismaTx } from '@/lib/db-context';
import { RequestContext } from '../types';
import { parseEnumListFilter } from '../domain/list-filter';
import type { AiRiskTier as ClassifiedAiRiskTier } from '@/lib/eu-ai-act/classification';

const listSelect = {
    id: true,
    tenantId: true,
    name: true,
    provider: true,
    deploymentRole: true,
    riskTier: true,
    classificationClauseId: true,
    status: true,
    ownerUserId: true,
    createdAt: true,
    _count: { select: { requirementLinks: true } },
} as const satisfies Prisma.AiSystemSelect;

const detailInclude = {
    requirementLinks: {
        select: {
            id: true,
            requirementId: true,
            requirement: {
                select: {
                    id: true,
                    code: true,
                    title: true,
                    framework: { select: { key: true, name: true } },
                },
            },
        },
        orderBy: { createdAt: 'asc' },
    },
} as const satisfies Prisma.AiSystemInclude;

/** Whether an entry states no purpose: absent, or nothing but white space. */
export function purposeIsEmpty(purpose: string | null): boolean {
    return purpose === null || purpose.trim() === '';
}

export class AiSystemRepository {
    static async list(
        db: PrismaTx,
        ctx: RequestContext,
        options: { take?: number; riskTier?: string; status?: string } = {},
    ) {
        return db.aiSystem.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: null,
                // Both filters are raw `?riskTier=` / `?status=` query-string
                // values. `riskTier` used to be typed `AiRiskTier` here while
                // the route `as`-cast a bare string into it — the cast moved
                // the same bug one layer up, out of this file's ratchet.
                // Prisma still rejects an unknown or comma-joined value with
                // a validation error (a 500). Same class as /risks?status=ACTIVE.
                riskTier: parseEnumListFilter<AiRiskTier>(
                    options.riskTier,
                    Object.values(AiRiskTier),
                    'AI risk tier',
                ),
                status: parseEnumListFilter<AiSystemStatus>(
                    options.status,
                    Object.values(AiSystemStatus),
                    'AI system status',
                ),
            },
            select: listSelect,
            orderBy: [{ riskTier: 'asc' }, { createdAt: 'desc' }],
            take: options.take ?? 200,
        });
    }

    static async getById(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.aiSystem.findFirst({
            where: { id, tenantId: ctx.tenantId, deletedAt: null },
            include: detailInclude,
        });
    }

    /**
     * Fill an entry's purpose where it states NONE, and never otherwise (agent
     * personas, Step 3; owner decision D4, 2026-12-21). True when it was filled.
     *
     * The row is locked before it is read, so a purpose written meanwhile is
     * seen and kept. A blank purpose counts as none: the column is encrypted, so
     * "blank" can only be asked of the value read back, not in the WHERE.
     */
    static async fillEmptyPurpose(db: PrismaTx, ctx: RequestContext, id: string, purpose: string): Promise<boolean> {
        await db.$queryRaw`SELECT "id" FROM "AiSystem" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        const entry = await db.aiSystem.findFirst({
            where: { id, tenantId: ctx.tenantId, deletedAt: null },
            select: { purpose: true },
        });
        if (!entry || !purposeIsEmpty(entry.purpose)) return false;
        const filled = await db.aiSystem.updateMany({ where: { id, tenantId: ctx.tenantId, deletedAt: null }, data: { purpose } });
        return filled.count === 1;
    }

    static async create(
        db: PrismaTx,
        ctx: RequestContext,
        data: {
            name: string;
            purpose: string | null;
            useContext: string | null;
            provider: string | null;
            deploymentRole: AiDeploymentRole;
            /**
             * A CLASSIFIED tier only — the classifier's output type, not the
             * column's. UNCLASSIFIED is a different act (a provisional entry
             * from the registration intake, #3669, through `createProvisional`
             * below) and this method cannot store it.
             * `tests/guards/ai-risk-tier-unclassified-writers.test.ts`.
             */
            riskTier: ClassifiedAiRiskTier;
            classificationClauseId: string;
            classificationRationale: string;
            /**
             * The answers the tier was derived from, or NULL when the
             * questionnaire was not answered at all. See the column's own
             * comment: the difference between `null` and an object is the
             * difference between "nobody assessed this" and "assessed, and
             * these were the answers".
             */
            classificationAnswersJson: Prisma.InputJsonValue | typeof Prisma.DbNull;
            ownerUserId: string | null;
        },
    ) {
        return db.aiSystem.create({
            data: {
                tenantId: ctx.tenantId,
                createdByUserId: ctx.userId,
                ...data,
            },
            select: { id: true, riskTier: true, classificationClauseId: true },
        });
    }

    /**
     * A PROVISIONAL entry at UNCLASSIFIED — the only method that stores that
     * value (#3669, deploy 2 of the tier), and it takes no tier at all.
     *
     * UNCLASSIFIED is not a tier the Act defines: it marks an entry nobody has
     * classified yet. Its one caller is the registration intake
     * (`usecases/agent-registration-intake.ts`), which registers a shadow agent
     * in DRAFT before anybody has answered the classification questionnaire.
     * The value is fixed HERE rather than passed in, so no caller can choose
     * it and `create` above keeps its classifier-only type. The clause,
     * rationale and answers are NULL, which is what "nobody assessed this"
     * means on each of those columns. Obligations are linked when the entry is
     * classified (`classifyProvisional`), not here: an unclassified entry
     * carries none. `tests/guards/ai-risk-tier-unclassified-writers.test.ts`
     * pins the single caller.
     */
    static async createProvisional(
        db: PrismaTx,
        ctx: RequestContext,
        data: {
            name: string;
            purpose: string | null;
            useContext: string | null;
            provider: string | null;
            deploymentRole: AiDeploymentRole;
            ownerUserId: string | null;
        },
    ) {
        return db.aiSystem.create({
            data: {
                tenantId: ctx.tenantId,
                createdByUserId: ctx.userId,
                ...data,
                riskTier: 'UNCLASSIFIED',
                classificationClauseId: null,
                classificationRationale: null,
                classificationAnswersJson: Prisma.DbNull,
            },
            select: { id: true, riskTier: true },
        });
    }

    /**
     * Classify a PROVISIONAL entry: the one move out of UNCLASSIFIED.
     *
     * Conditional on the stored tier still being UNCLASSIFIED, so the WHERE is
     * the precondition and a concurrent classification of the same entry
     * matches zero rows — the count is the caller's evidence. It moves an
     * entry OUT of the value and never into it: `riskTier` is the classifier's
     * four-tier type (proved in the writers guard), and an entry that is
     * already classified is not reclassified here.
     */
    static async classifyProvisional(
        db: PrismaTx,
        ctx: RequestContext,
        id: string,
        data: {
            riskTier: ClassifiedAiRiskTier;
            classificationClauseId: string;
            classificationRationale: string;
            classificationAnswersJson: Prisma.InputJsonValue;
        },
    ): Promise<number> {
        const res = await db.aiSystem.updateMany({
            where: { id, tenantId: ctx.tenantId, deletedAt: null, riskTier: 'UNCLASSIFIED' },
            data,
        });
        return res.count;
    }

    /**
     * Link an AI system to framework requirements, idempotently. Returns the
     * count of NEW links created. Requirement ids MUST already be validated as
     * belonging to the AI-Act / ISO 42001 library (the usecase resolves them).
     */
    static async linkRequirements(
        db: PrismaTx,
        ctx: RequestContext,
        aiSystemId: string,
        requirementIds: string[],
    ): Promise<number> {
        let created = 0;
        for (const requirementId of requirementIds) {
            try {
                await db.aiSystemRequirementLink.create({
                    data: { tenantId: ctx.tenantId, aiSystemId, requirementId },
                });
                created++;
            } catch {
                // @@unique([aiSystemId, requirementId]) violation → already linked.
            }
        }
        return created;
    }
}
