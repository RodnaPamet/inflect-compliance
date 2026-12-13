import { notFound } from 'next/navigation';
import { getTenantCtx } from '@/app-layer/context';
import { getCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { getCrmLead } from '@/app-layer/usecases/crm/leads';
import { getCrmPerson } from '@/app-layer/usecases/crm/people';
import { holdsCrmKey, mayWorkLead } from '@/app-layer/usecases/crm/policy';
import { listCrmTimeline } from '@/app-layer/usecases/crm/timeline';
import { NotFoundError } from '@/lib/errors/types';
import { leadRowOf, timelineRowOf } from '../../_shared/crm-ui';
import { LeadDetailClient } from './LeadDetailClient';

export const dynamic = 'force-dynamic';

const TIMELINE_CAP = 100;

/**
 * One CRM lead (Inflect Business P03.2b). Every read goes through the usecase
 * the API uses, so the page shows nothing the routes would not: a lead the
 * caller may not see is a 404 here as there. The account and person a
 * converted lead became are named only when the caller may see them; a
 * private record of somebody else stays a bare link.
 */
export default async function CrmLeadPage({ params }: { params: Promise<{ tenantSlug: string; leadId: string }> }) {
    const { tenantSlug, leadId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    let lead;
    try {
        lead = await getCrmLead(ctx, leadId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const hidden = (err: unknown) => {
        if (err instanceof NotFoundError) return null;
        throw err;
    };
    const [timeline, account, person] = await Promise.all([
        listCrmTimeline(ctx, { leadId }, { limit: TIMELINE_CAP }),
        lead.convertedAccountId ? getCrmAccount(ctx, lead.convertedAccountId).catch(hidden) : Promise.resolve(null),
        lead.convertedPersonId ? getCrmPerson(ctx, lead.convertedPersonId).catch(hidden) : Promise.resolve(null),
    ]);
    const works = holdsCrmKey(ctx, 'leads_manage') && mayWorkLead(ctx, lead);
    return (
        <LeadDetailClient
            lead={leadRowOf(lead)}
            timeline={timeline.items.map(timelineRowOf)}
            timelineCapped={timeline.nextCursor !== null}
            converted={
                lead.status === 'CONVERTED'
                    ? { accountName: account?.name ?? null, personName: person?.fullName ?? null }
                    : null
            }
            may={{
                work: works,
                convert: works && holdsCrmKey(ctx, 'accounts_manage'),
                assign: holdsCrmKey(ctx, 'team_manage'),
            }}
        />
    );
}
