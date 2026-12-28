import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { getMyAssistant } from '@/app-layer/usecases/assistant-profile';
import { ForbiddenPage } from '@/components/ForbiddenPage';

import { keepsSomething } from './my-copy';
import { MyAssistantClient } from './MyAssistantClient';

export const dynamic = 'force-dynamic';

/**
 * What the assistant has from me: one person's own page, opened from the
 * assistant's window. It asks for no permission key, because it shows nothing of
 * the workspace. Somebody who no longer has the assistant still opens it while
 * something of theirs is kept, so that they can take it away.
 */
export default async function MyAssistantPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const mine = await getMyAssistant(await getTenantCtx({ tenantSlug }));
    if (!mine.available && !keepsSomething(mine)) {
        const t = await getTranslations('assistant.mine');
        return <ForbiddenPage title={t('unavailableTitle')} message={t('unavailableMessage')} />;
    }
    return <MyAssistantClient initial={mine} />;
}
