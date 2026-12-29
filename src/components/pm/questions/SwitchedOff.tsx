'use client';

/**
 * What a page says in place of a button that asks an AI model, to whoever can
 * switch the feature on (Islestone module 7.2b, 7.4d): which setting of the
 * workspace is in the way, and where it is. Everybody else sees no button.
 */
import { useTranslations } from 'next-intl';

import { TextLink } from '@/components/ui/text-link';
import type { QuestionOffer } from '@/lib/pm/question-offer';
import { useTenantHref } from '@/lib/tenant-context-provider';

type SwitchedOffBy = Extract<NonNullable<QuestionOffer>, { ask: false }>['switchedOff'];

export function QuestionSwitchedOff({ by }: { by: SwitchedOffBy }) {
    const t = useTranslations('modules.pm.modelQuestion');
    const tenantHref = useTenantHref();
    return (
        <p className="text-sm text-content-muted" data-testid="pm-question-switched-off">
            {t(by === 'LOCAL_ONLY_RESIDENCY' ? 'localOnly' : 'workspaceOff')}{' '}
            <TextLink href={tenantHref('/admin/ai-features')} tone="underline">
                {t('openSettings')}
            </TextLink>
        </p>
    );
}
