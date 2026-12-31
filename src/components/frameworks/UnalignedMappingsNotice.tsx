'use client';

import { useTranslations } from 'next-intl';

import { InlineNotice } from '@/components/ui/inline-notice';
import { useContentText } from '@/lib/content-i18n/use-content-text';

/** `UnalignedMappings` as the two coverage-side panels receive it (`services/unaligned-mappings.ts`). */
export interface UnalignedMappingsView {
    thisFramework: boolean;
    sources: readonly string[];
}

/**
 * The mappings a coverage-side panel does not follow, because they are written
 * against other requirement codes: into this framework, or out of one the
 * workspace holds controls on. Nothing when there are none.
 */
export function UnalignedMappingsNotice({ unaligned }: { unaligned?: UnalignedMappingsView }) {
    const t = useTranslations('frameworks.detail.unalignedMappings');
    const tc = useContentText();
    if (!unaligned || (!unaligned.thisFramework && unaligned.sources.length === 0)) return null;
    return (
        <InlineNotice variant="info" data-testid="unaligned-mappings">
            {unaligned.thisFramework && <p>{t('thisFramework')}</p>}
            {unaligned.sources.length > 0 && <p>{t('sources', { frameworks: unaligned.sources.map(tc).join(', ') })}</p>}
        </InlineNotice>
    );
}
