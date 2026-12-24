'use client';

/**
 * Record that a person takes an approved return to the НАП portal (Inflect
 * Business P17). Nothing is sent from here: the filing register marks the
 * month as handed off under the authority the person files with, and only then
 * takes НАП's answer. The month's filing is added first where it is missing,
 * and kept across a retry, so a lost answer is sent again as it was.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TaxFormModal } from '../../TaxFormModal';
import { ChoiceField } from '../../fields';
import { useTaxSend } from '../../use-tax-send';

export interface HandOffFacts {
    /** The month's filing, or null when the register has none yet. */
    readonly filing: { readonly id: string; readonly version: number } | null;
    readonly obligation: { readonly bookId: string; readonly service: string; readonly periodLabel: string; readonly deadline: string };
    /** Authorities in force that cover this service for the book's taxpayer. */
    readonly authorities: ReadonlyArray<{ readonly id: string; readonly label: string }>;
}

export function HandOffModal({ facts, onClose, onStale, onDone }: { facts: HandOffFacts; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onStale);
    const [filing, setFiling] = useState(facts.filing);
    const [authorityId, setAuthorityId] = useState(facts.authorities.length === 1 ? facts.authorities[0].id : '');
    const none = facts.authorities.length === 0;

    async function submit() {
        if (!authorityId) {
            setError(t('erp.taxPackage.handoff.needAuthority'));
            return;
        }
        const kept = filing ?? (await send<{ id: string; version: number }>('/erp/filings', facts.obligation));
        if (!kept) return;
        setFiling(kept);
        const done = await send(`/erp/filings/${kept.id}/handoff`, { authorityId, expectedVersion: kept.version });
        if (done) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-handoff"
            title={t('erp.taxPackage.handoff.title')}
            description={t('erp.taxPackage.handoff.description')}
            confirmLabel={t('erp.taxPackage.handoff.confirm')}
            saving={saving}
            disabled={none}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {none ? (
                <InlineNotice variant="warning" id="erp-tax-handoff-none">
                    {t('erp.taxPackage.handoff.none')}
                </InlineNotice>
            ) : (
                <ChoiceField
                    id="erp-tax-handoff-authority"
                    label={t('erp.taxPackage.handoff.authority')}
                    description={t('erp.taxPackage.handoff.authorityHint')}
                    options={facts.authorities.map((a) => ({ value: a.id, label: a.label }))}
                    value={authorityId}
                    onChange={setAuthorityId}
                />
            )}
        </TaxFormModal>
    );
}
