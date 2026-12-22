import { notFound } from 'next/navigation';
import { getTenantCtx } from '@/app-layer/context';
import { getCrmAccount, readCrmAccountVisibilityLock } from '@/app-layer/usecases/crm/accounts';
import { listCrmAccountDeals } from '@/app-layer/usecases/crm/deals';
import { holdsCrmKey } from '@/app-layer/usecases/crm/policy';
import { nextCrmAccountTask } from '@/app-layer/usecases/crm/tasks';
import { listCrmTimeline } from '@/app-layer/usecases/crm/timeline';
import { NotFoundError } from '@/lib/errors/types';
import { accountRowOf, timelineRowOf } from '../../_shared/crm-ui';
import { dealRowOf } from '../../deals/deal-ui';
import { taskRowOf } from '../../tasks/task-ui';
import { AccountProfileClient } from './AccountProfileClient';

export const dynamic = 'force-dynamic';

const TIMELINE_CAP = 100;
const DEALS_CAP = 100;

/**
 * One CRM account's profile (Inflect Business P03.2b). Read through the
 * usecase the API uses, so a private account of somebody else is a 404 here
 * as there. Changes are offered only to a caller the server would let make
 * them: `crm.accounts_manage`, and for a private account its owner.
 */
export default async function CrmAccountPage({ params }: { params: Promise<{ tenantSlug: string; accountId: string }> }) {
    const { tenantSlug, accountId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    let account;
    try {
        account = await getCrmAccount(ctx, accountId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const timeline = await listCrmTimeline(ctx, { accountId }, { limit: TIMELINE_CAP });
    const deals = await listCrmAccountDeals(ctx, account.id, { limit: DEALS_CAP });
    const nextTask = await nextCrmAccountTask(ctx, account.id);
    const mayEdit =
        holdsCrmKey(ctx, 'accounts_manage') && (account.visibility === 'TEAM' || account.ownerUserId === ctx.userId);
    return (
        <AccountProfileClient
            account={accountRowOf(account)}
            identifiers={account.identifiers.map((i) => ({
                id: i.id,
                kind: i.kind,
                jurisdiction: i.jurisdiction,
                value: i.value,
                verified: i.verified,
                verifiedAt: i.verifiedAt ? i.verifiedAt.toISOString() : null,
            }))}
            people={account.people}
            convertedFromLeadIds={account.convertedFromLeadIds}
            timeline={timeline.items.map(timelineRowOf)}
            timelineCapped={timeline.nextCursor !== null}
            mayEdit={mayEdit}
            visibilityLock={mayEdit ? await readCrmAccountVisibilityLock(ctx, account) : 'NOT_YOURS'}
            deals={deals.items.map(dealRowOf)}
            dealsTruncated={deals.truncated}
            mayCreateDeal={holdsCrmKey(ctx, 'deals_manage')}
            mayAssignDeal={holdsCrmKey(ctx, 'team_manage')}
            nextTask={nextTask ? taskRowOf(nextTask) : null}
            mayAssignTask={holdsCrmKey(ctx, 'team_manage') && account.visibility === 'TEAM'}
        />
    );
}
