'use client';

/**
 * Follow a PM page, or stop (Islestone module A26c; Islestone's watch button
 * in `PageView.tsx`, sub-phase 4.1c, same licensor; its owner decision 364):
 * whoever may read a page may watch it, and hears of its comments.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { PageWatchData } from '@/lib/pm/pages/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { PAGE_PATHS, pageRefusal } from './use-pages';

export function PageWatchButton({ pageId }: { pageId: string }) {
    const tWatch = useTranslations('modules.pm.pages.watch');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const { data, mutate } = useTenantSWR<PageWatchData>(PAGE_PATHS.watch(pageId));
    const [sending, setSending] = useState(false);
    if (!data) return null;
    const change = async () => {
        setSending(true);
        try {
            const next = await pmSend<PageWatchData>(data.watching ? 'DELETE' : 'PUT', apiUrl(PAGE_PATHS.watch(pageId)));
            await mutate(next, { revalidate: false });
            toast.success(next.watching ? tWatch('started') : tWatch('stopped'));
        } catch (err) {
            toast.error(pageRefusal(err, tWatch('failed')));
        } finally {
            setSending(false);
        }
    };
    return <Button variant="secondary" text={data.watching ? tWatch('stop') : tWatch('start')} disabled={sending} onClick={() => void change()} />;
}
