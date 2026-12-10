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
 */
import prisma from '@/lib/prisma';
import { notFound } from '@/lib/errors/types';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { logger } from '@/lib/observability/logger';
import { coerceEdition, type ProductEdition } from '@/lib/edition/edition';

export interface OrgProductEditionResult {
    readonly organizationSlug: string;
    readonly edition: ProductEdition;
    readonly changed: boolean;
    readonly workspaceCount: number;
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
