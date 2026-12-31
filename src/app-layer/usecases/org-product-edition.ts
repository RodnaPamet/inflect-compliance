/**
 * The one writer of `Organization.productEdition` (Infleqt Audit 0b).
 *
 * The edition decides which product an organization's people see, so it is
 * the PLATFORM OPERATOR's to set, on the platform key, and never the
 * organization's own: a firm that could set it could give itself the whole
 * of Inflect Compliance. There is no org-admin route to this usecase.
 *
 * Every change is one `ORG_PRODUCT_EDITION_CHANGED` row on the organization's
 * own hash-chained trail, with the edition before and after. A call that
 * changes nothing writes nothing.
 *
 * The switch TO the audit edition is refused (409, `EDITION_SWITCH_NOT_CLEAR`)
 * while the organization holds something that edition hides and that would go
 * on working behind its pages: a module grant, EXPLICIT module mode, an
 * enabled integration connection, a directory pass above DISABLED, or a card
 * that goes on paying for a module. The
 * refusal says what to clear first. A grant to an audit organization is
 * refused the other way round (`org-module-grants.ts`).
 */
import prisma from '@/lib/prisma';
import { ConflictError, notFound } from '@/lib/errors/types';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { logger } from '@/lib/observability/logger';
import { coerceEdition, type ProductEdition } from '@/lib/edition/edition';
import { MODULE_OFFERS } from '@/lib/billing/module-plans';
import { readOrganizationLiveGrants, readTenantModulePolicy } from '@/lib/server/module-grants.server';

/** The refusal code for moving an organization to the audit edition with something still to clear. */
export const EDITION_SWITCH_NOT_CLEAR = 'EDITION_SWITCH_NOT_CLEAR' as const;

/** More live workspaces than any organization runs, as the organization console reads them. */
const ORG_WORKSPACE_READ_CAP = 500;

export interface OrgProductEditionResult {
    readonly organizationSlug: string;
    readonly edition: ProductEdition;
    readonly changed: boolean;
    readonly workspaceCount: number;
}

/**
 * Refuse the switch while anything has to be cleared first. The message names
 * the first kind found; `details` names every one, so one call shows them all.
 */
async function assertClearForAuditEdition(organizationId: string): Promise<void> {
    const [policy, modules, cards, workspaces] = await Promise.all([
        readTenantModulePolicy({ organizationId }),
        readOrganizationLiveGrants(organizationId),
        prisma.organizationModuleSubscription.findMany({
            where: { organizationId, stripeSubscriptionId: { not: null } },
            select: { offer: true },
            orderBy: { offer: 'asc' },
            take: MODULE_OFFERS.length,
        }),
        prisma.tenant.findMany({
            where: {
                organizationId,
                deletedAt: null,
                OR: [
                    { integrationConnections: { some: { isEnabled: true } } },
                    { securitySettings: { identityLeaverMode: { not: 'DISABLED' } } },
                    { securitySettings: { identityJoinerMode: { not: 'DISABLED' } } },
                ],
            },
            select: {
                slug: true,
                integrationConnections: { where: { isEnabled: true }, select: { provider: true }, orderBy: { provider: 'asc' } },
                securitySettings: { select: { identityLeaverMode: true, identityJoinerMode: true } },
            },
            orderBy: { slug: 'asc' },
            take: ORG_WORKSPACE_READ_CAP,
        }),
    ]);
    const explicitModuleMode = policy === 'EXPLICIT';
    const connections = workspaces
        .filter((w) => w.integrationConnections.length > 0)
        .map((w) => ({ workspace: w.slug, providers: [...new Set(w.integrationConnections.map((c) => c.provider))] }));
    const identityAutomation = workspaces.flatMap((w) => {
        const s = w.securitySettings;
        const directions = [
            ...(s && s.identityLeaverMode !== 'DISABLED' ? ['leaver'] : []),
            ...(s && s.identityJoinerMode !== 'DISABLED' ? ['joiner'] : []),
        ];
        return directions.length > 0 ? [{ workspace: w.slug, directions }] : [];
    });
    const paidByCard = cards.map((c) => c.offer);
    const details = { reason: EDITION_SWITCH_NOT_CLEAR, explicitModuleMode, modules, paidByCard, connections, identityAutomation };

    if (explicitModuleMode) {
        throw new ConflictError(
            'This organization is in explicit module mode, which cannot be undone, so it cannot move to the audit edition. Create a new organization for the audit firm.',
            details,
        );
    }
    if (modules.length > 0) {
        throw new ConflictError(
            `Withdraw these modules from the organization before it moves to the audit edition: ${modules.join(', ')}.`,
            details,
        );
    }
    if (paidByCard.length > 0) {
        throw new ConflictError(
            `A card still pays for these module plans: ${paidByCard.join(', ')}. Cancel them in Stripe before the organization moves to the audit edition.`,
            details,
        );
    }
    if (connections.length > 0) {
        const names = connections.map((c) => `${c.workspace} (${c.providers.join(', ')})`).join('; ');
        throw new ConflictError(
            `Switch off the integration connections in these workspaces before the organization moves to the audit edition: ${names}.`,
            details,
        );
    }
    if (identityAutomation.length > 0) {
        const names = identityAutomation.map((i) => `${i.workspace} (${i.directions.join(', ')})`).join('; ');
        throw new ConflictError(
            `Set these directions of the Directory write policy to Disabled before the organization moves to the audit edition: ${names}.`,
            details,
        );
    }
}

export async function setOrganizationEditionAsPlatform(input: {
    organizationSlug: string;
    edition: ProductEdition;
    requestId?: string | null;
}): Promise<OrgProductEditionResult> {
    const org = await prisma.organization.findUnique({
        where: { slug: input.organizationSlug },
        select: { id: true, slug: true, productEdition: true },
    });
    if (!org) throw notFound(`Organization not found: ${input.organizationSlug}`);

    const before = coerceEdition(org.productEdition);
    const workspaceCount = await prisma.tenant.count({ where: { organizationId: org.id, deletedAt: null } });
    if (before === input.edition) {
        return { organizationSlug: org.slug, edition: before, changed: false, workspaceCount };
    }
    if (input.edition === 'AUDIT') await assertClearForAuditEdition(org.id);

    await prisma.organization.update({ where: { id: org.id }, data: { productEdition: input.edition } });
    await appendOrgAuditEntry({
        organizationId: org.id,
        actorUserId: null,
        actorType: 'SYSTEM',
        action: 'ORG_PRODUCT_EDITION_CHANGED',
        detailsJson: { before, after: input.edition, by: 'platform-operator', workspaceCount },
        requestId: input.requestId ?? null,
    });
    logger.info('organization product edition changed', {
        component: 'org-product-edition',
        organizationId: org.id,
        before,
        after: input.edition,
    });
    return { organizationSlug: org.slug, edition: input.edition, changed: true, workspaceCount };
}
