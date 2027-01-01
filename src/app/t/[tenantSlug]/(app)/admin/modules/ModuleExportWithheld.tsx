'use client';

/**
 * The records an owner cannot take away yet (#6956): the kinds that hold payroll, bank,
 * treasury or medical data, which no role shows, an owner's included, and the access each
 * needs. An owner changes their own access here, in the dialog of the Members page, because
 * that page offers it only while the workspace holds ERP and the export outlives it. So the
 * button stays once nothing is withheld, and after the window closed while the owner holds
 * such access: what was given for an export is taken back here.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { OwnRestrictedAccess, WithheldExportKind } from '@/app-layer/usecases/module-owner-export';

import { RestrictedAccessDialog } from '../members/RestrictedAccessCell';

interface ModuleExportWithheldProps {
    readonly tenantSlug: string;
    readonly withheld: readonly WithheldExportKind[];
    readonly ownAccess: OwnRestrictedAccess | null;
    readonly kindLabel: (kind: string) => string;
    readonly accessLabel: (needs: WithheldExportKind['needs']) => string;
    /** The access changed: what the export holds has to be read again. */
    readonly onChanged: () => void;
}

export function ModuleExportWithheld({ tenantSlug, withheld, ownAccess, kindLabel, accessLabel, onChanged }: ModuleExportWithheldProps) {
    const t = useTranslations('admin.modules.records');
    const [changing, setChanging] = useState(false);
    if (withheld.length === 0 && ownAccess === null) return null;

    const change = ownAccess && (
        <Button variant="secondary" size="sm" onClick={() => setChanging(true)} data-testid="module-export-own-access">
            {t('withheldChange')}
        </Button>
    );
    return (
        <>
            {withheld.length > 0 ? (
                <InlineNotice variant="info" title={t('withheldTitle')}>
                    <div className="space-y-tight" data-testid="module-export-withheld">
                        <p>{t(ownAccess ? 'withheldOwn' : 'withheldAsk')}</p>
                        <ul className="list-disc pl-5">
                            {withheld.map(({ kind, needs }) => (
                                <li key={kind}>{t('withheldKind', { kind: kindLabel(kind), access: accessLabel(needs) })}</li>
                            ))}
                        </ul>
                        {change}
                    </div>
                </InlineNotice>
            ) : (
                change
            )}
            {ownAccess && (
                <RestrictedAccessDialog
                    member={changing ? { id: ownAccess.membershipId, user: { email: ownAccess.email }, restrictedAccess: ownAccess.held } : null}
                    apiUrl={(path) => `/api/t/${tenantSlug}${path}`}
                    onClose={() => setChanging(false)}
                    onSaved={() => {
                        setChanging(false);
                        onChanged();
                    }}
                />
            )}
        </>
    );
}
