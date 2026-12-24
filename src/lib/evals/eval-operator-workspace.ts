/**
 * Does this workspace belong to one of the operator's own organizations
 * (`EVALS_SWITCH_ORG_SLUGS`)? The server half of `isEvalOperatorOrg`.
 *
 * The organization is read by the workspace's OWN id, so a request never names
 * the organization whose standing applies to it. An unset or empty list names
 * nobody and costs no query.
 */
import prisma from '@/lib/prisma';
import { env } from '@/env';

import { isEvalOperatorOrg, parseEvalsSwitchOrgSlugs } from './eval-switch-access';

export async function workspaceIsEvalOperator(tenantId: string): Promise<boolean> {
    if (parseEvalsSwitchOrgSlugs(env.EVALS_SWITCH_ORG_SLUGS).size === 0) return false;
    const row = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { organization: { select: { slug: true } } },
    });
    return isEvalOperatorOrg(row?.organization?.slug, env.EVALS_SWITCH_ORG_SLUGS);
}
