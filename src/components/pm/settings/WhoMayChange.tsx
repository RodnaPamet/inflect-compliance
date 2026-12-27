'use client';

/**
 * The line that tells a person who may change what they only read ("Only an admin can
 * change this"), left out while the workspace may only read the module (module map,
 * 8.1b): nobody may change it then, whatever their role, so the line would send an Owner
 * to look for a role they have. The notice above every page says why
 * (`ModuleReadOnlyNotice`).
 *
 * `unseen` is for a page that shows nothing without the key that is off then: it says
 * that what is on it is kept.
 */
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { useModuleIsReadOnly } from '@/lib/tenant-context-provider';

export function WhoMayChange({ unseen = false, className = 'text-sm text-content-muted', children }: { unseen?: boolean; className?: string; children: ReactNode }) {
    const t = useTranslations('modules.pm.settings');
    const readOnly = useModuleIsReadOnly('PM');
    if (readOnly && !unseen) return null;
    return <p className={className}>{readOnly ? t('unseenWhileReadOnly') : children}</p>;
}
