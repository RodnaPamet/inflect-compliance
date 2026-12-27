'use client';

/**
 * Why somebody stands here: the page they opened is of a module that is not open
 * to them, and its layout sent them home (`moduleClosedHome`).
 *
 * Said once. The address loses its `?notice=` as soon as it is drawn, or a reload,
 * the way back and a bookmark would say it again to a person who has a seat since.
 */
import { useEffect } from 'react';
import { useTranslations } from 'next-intl';

import { InlineNotice } from '@/components/ui/inline-notice';

export function ModuleClosedNotice() {
    const t = useTranslations('modules');
    useEffect(() => {
        const url = new URL(window.location.href);
        url.searchParams.delete('notice');
        window.history.replaceState(window.history.state, '', url);
    }, []);
    return (
        <InlineNotice variant="info" className="mb-default shrink-0" data-testid="module-closed">
            {t('guard.closedHome')}
        </InlineNotice>
    );
}
