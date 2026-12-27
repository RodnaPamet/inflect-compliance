'use client';

/**
 * What a module's pages say while the workspace may only read it (Inflect
 * Business P12.1b; Islestone module 8.1b): its plan or trial has run out or is
 * suspended.
 *
 * The keys that write are off then, so every button that needs one is gone, and
 * an Owner would look for their own mistake. This says why, that nothing is lost,
 * and who can see to it. A guest of a project is told neither the module's name
 * nor anything of the organization's plan.
 *
 * It says; it is no gate: the API refuses each write whatever is drawn.
 */
import { useTranslations } from 'next-intl';

import { useIsGuest } from '@/components/guest/guest-view';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { useModuleIsReadOnly } from '@/lib/tenant-context-provider';

export function ModuleReadOnlyNotice({ module }: { module: GrantedModuleId }) {
    const t = useTranslations('modules');
    const isGuest = useIsGuest();
    if (!useModuleIsReadOnly(module)) return null;
    return (
        <InlineNotice variant="info" className="no-print mb-default shrink-0" data-testid="module-read-only">
            {isGuest ? t('guard.readOnlyGuest') : t('guard.readOnly', { module: t(`names.${module}`) })}
        </InlineNotice>
    );
}
