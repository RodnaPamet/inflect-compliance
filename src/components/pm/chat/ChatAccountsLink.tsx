'use client';

/**
 * The way to a person's linked accounts, on their notification preferences
 * (Islestone module A38d; Islestone's `ChatAccountsLink.tsx`, sub-phase 5.4a,
 * same licensor): shown only where the deployment opened Slack and the person may
 * link an account.
 */
import { useTranslations } from 'next-intl';

import { TextLink } from '@/components/ui/text-link';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

export function ChatAccountsLink() {
    const t = useTranslations('modules.pm.chat.accounts');
    const tenantHref = useTenantHref();
    return (
        <Card as="section" aria-labelledby="pm-chat-accounts-link" className="space-y-tight">
            <Heading level={2} id="pm-chat-accounts-link">
                {t('title')}
            </Heading>
            <p className="text-sm text-content-muted">{t('linkBody')}</p>
            <TextLink href={tenantHref('/pm/inbox/linked-accounts')} tone="underline" className="text-sm text-content-emphasis">
                {t('open')}
            </TextLink>
        </Card>
    );
}
