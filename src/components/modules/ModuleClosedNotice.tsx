'use client';

/**
 * Why somebody stands here: the page they opened is of a module that is not open
 * to them, and its layout sent them home (`moduleClosedHome`). Nothing at all for
 * everybody else.
 *
 * Said once. The address loses its `?notice=` as soon as it is drawn, or a reload,
 * the way back and a bookmark would say it again to a person who has a seat since.
 * What was said stays until the page is left.
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { InlineNotice } from '@/components/ui/inline-notice';
import { MODULE_CLOSED } from '@/lib/modules/closed-home';

export function ModuleClosedNotice() {
    const t = useTranslations('modules');
    const sentHere = useSearchParams().get('notice') === MODULE_CLOSED;
    const [says, setSays] = useState(sentHere);
    // Also where the page they were sent to is the one they stood on.
    if (sentHere && !says) setSays(true);
    useEffect(() => {
        if (!sentHere) return;
        const url = new URL(window.location.href);
        url.searchParams.delete('notice');
        // `null`, not the state that is there: the router carries that state's mark, passes over a call that has it,
        // and writes the old address again at the next refresh.
        window.history.replaceState(null, '', url);
    }, [sentHere]);
    if (!says) return null;
    return (
        <InlineNotice variant="info" className="mb-default shrink-0" data-testid="module-closed">
            {t('guard.closedHome')}
        </InlineNotice>
    );
}
