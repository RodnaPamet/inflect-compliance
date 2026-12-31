import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE } from '../../_time/time-ui';
import { DocumentClient } from './DocumentClient';

export const dynamic = 'force-dynamic';

/** One sick note or benefit application, and its certificates for НОИ (Inflect Business P24.2). */
export default async function ErpBenefitDocumentPage({ params }: { params: Promise<{ tenantSlug: string; documentId: string }> }) {
    const { tenantSlug, documentId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.view || !access.medical) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.benefits.forbidden')} />;
    }
    return (
        <DocumentClient
            key={documentId}
            documentId={documentId}
            viewer={{ userId: ctx.userId, manage: access.manage, bank: access.bank }}
            today={localDateOf(new Date(), HR_TIME_ZONE)}
        />
    );
}
