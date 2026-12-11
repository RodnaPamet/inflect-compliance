'use client';

/**
 * An audit firm's name for an organization role, on a page that otherwise
 * keeps its own words (Infleqt Audit 1c). `null` outside an audit firm, so the
 * page falls back to the wording it always had.
 *
 * Its own module, so a page with its own catalogue keeps one namespace.
 */
import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useOrgEdition } from '@/lib/org-context-provider';
import { orgRoleLabel } from './roles';

export function useFirmOrgRoleLabel(): (role: string) => string | null {
    const tOrgRoles = useTranslations('orgRoles');
    const edition = useOrgEdition();
    return useCallback(
        (role: string) => (edition === 'AUDIT' ? orgRoleLabel(tOrgRoles, edition, role) : null),
        [edition, tOrgRoles],
    );
}
