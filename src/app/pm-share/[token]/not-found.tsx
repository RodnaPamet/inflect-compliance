/**
 * What a public link that shows nothing answers (Islestone module 8.4e): the same words
 * for one that ended, one that was replaced and one that never was, so that they tell
 * nobody which. In the reader's own language, because no workspace is known, and with no
 * way into the product, which is not where they were going.
 */
import { getTranslations } from 'next-intl/server';

import { Heading } from '@inflect/ui/components/ui/typography';

export default async function PublicLinkNotFound() {
    const t = await getTranslations('modules.pm.publicLinks.closed');
    return (
        <div className="space-y-default text-center">
            <Heading level={1}>{t('title')}</Heading>
            <p className="text-sm text-content-muted">{t('body')}</p>
        </div>
    );
}
