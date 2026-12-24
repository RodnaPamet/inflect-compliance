import { notFound } from 'next/navigation';
import { getTenantCtx } from '@/app-layer/context';
import { getCrmPerson } from '@/app-layer/usecases/crm/people';
import { holdsCrmKey, maySwitchRecordVisibility } from '@/app-layer/usecases/crm/policy';
import { listCrmTimeline } from '@/app-layer/usecases/crm/timeline';
import { NotFoundError } from '@/lib/errors/types';
import { personRowOf, timelineRowOf } from '../../_shared/crm-ui';
import { PersonProfileClient } from './PersonProfileClient';

export const dynamic = 'force-dynamic';

const TIMELINE_CAP = 100;

/**
 * One CRM person (Inflect Business P03.2b). Read through the usecase the API
 * uses, so a private person of somebody else is a 404 here as there, and the
 * accounts listed are only the ones the caller may see.
 */
export default async function CrmPersonPage({ params }: { params: Promise<{ tenantSlug: string; personId: string }> }) {
    const { tenantSlug, personId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    let person;
    try {
        person = await getCrmPerson(ctx, personId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const timeline = await listCrmTimeline(ctx, { personId }, { limit: TIMELINE_CAP });
    const mayEdit =
        holdsCrmKey(ctx, 'accounts_manage') && (person.visibility === 'TEAM' || person.ownerUserId === ctx.userId);
    return (
        <PersonProfileClient
            person={personRowOf(person)}
            accounts={person.accounts}
            timeline={timeline.items.map(timelineRowOf)}
            timelineCapped={timeline.nextCursor !== null}
            mayEdit={mayEdit}
            visibilityLock={maySwitchRecordVisibility(ctx, person) ? null : 'NOT_YOURS'}
        />
    );
}
