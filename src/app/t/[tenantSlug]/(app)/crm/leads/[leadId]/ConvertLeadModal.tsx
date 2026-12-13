'use client';

/**
 * Convert a lead into a customer (Inflect Business P03.2b). The server does it
 * in one transaction and keeps the lead, linked to what it became, so the
 * original enquiry, its source and its history stay reachable.
 *
 * Matching, in the order the plan asks for:
 *   1. An account carrying the lead's company number VERIFIED is the same
 *      company; it is offered first and chosen by default.
 *   2. Accounts and people whose names look alike, or who share the lead's
 *      address or number, are SUGGESTIONS: listed with why, never chosen for
 *      the person converting.
 * With no verified match the default is a new account named after the lead.
 *
 * Sent with the version the page read, so a lead changed meanwhile is refused
 * rather than converted on what somebody else saw; a repeated conversion
 * returns the first result.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { StatusBadge } from '@/components/ui/status-badge';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend, type CrmLeadRow } from '../../_shared/crm-ui';
import { useCrmT } from '../../_shared/use-crm-ui';

export interface CrmMatch {
    id: string;
    name: string;
    basis: 'VERIFIED_COMPANY_NUMBER' | 'NAME_SIMILARITY' | 'SAME_EMAIL' | 'SAME_PHONE';
    score?: number;
}

export interface CrmConversionResult {
    leadId: string;
    accountId: string;
    personId: string | null;
    replayed: boolean;
}

const NEW = '__new__';
const NONE = '__none__';

/** The account chosen by default: the first verified company-number match, else a new one. */
export function defaultAccountChoice(accounts: readonly CrmMatch[]): string {
    return accounts.find((a) => a.basis === 'VERIFIED_COMPANY_NUMBER')?.id ?? NEW;
}

/** Verified matches first, then the suggestions in the server's order. */
export function orderedAccountMatches(accounts: readonly CrmMatch[]): CrmMatch[] {
    return [
        ...accounts.filter((a) => a.basis === 'VERIFIED_COMPANY_NUMBER'),
        ...accounts.filter((a) => a.basis !== 'VERIFIED_COMPANY_NUMBER'),
    ];
}

export function ConvertLeadModal({
    lead,
    open,
    onClose,
    onConverted,
}: {
    lead: CrmLeadRow;
    open: boolean;
    onClose: () => void;
    onConverted: (result: CrmConversionResult) => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    // Read each time the dialog opens; a closed dialog reads nothing.
    const read = useTenantSWR<{ accounts: CrmMatch[]; people: CrmMatch[] }>(open ? `/crm/leads/${lead.id}/matches` : null, {
        revalidateOnFocus: false,
        revalidateOnMount: true,
        dedupingInterval: 0,
    });
    const matchError = Boolean(read.error) && !read.data;
    const matches = read.data
        ? { accounts: orderedAccountMatches(read.data.accounts), people: read.data.people }
        : matchError
          ? { accounts: [], people: [] }
          : null;
    const hasPerson = Boolean(lead.personName?.trim());

    // A choice the person made, or null for the default: the verified match
    // (else a new account), a new person when the lead names one, and the
    // lead's company (else person) as the new account's name.
    const [accountPick, setAccountPick] = useState<string | null>(null);
    const [accountNameEdit, setAccountNameEdit] = useState<string | null>(null);
    const [personPick, setPersonPick] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(open);
    if (open !== wasOpen) {
        // Each opening starts from the defaults again.
        setWasOpen(open);
        setAccountPick(null);
        setAccountNameEdit(null);
        setPersonPick(null);
        setError(null);
    }
    const account = accountPick ?? (read.data ? defaultAccountChoice(read.data.accounts) : NEW);
    const accountName = accountNameEdit ?? (lead.companyName?.trim() || lead.personName?.trim() || '');
    const person = personPick ?? (hasPerson ? NEW : NONE);

    async function convert() {
        if (account === NEW && !accountName.trim()) {
            setError(t('crm.convert.needAccountName'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<CrmConversionResult>(
            apiUrl(`/crm/leads/${lead.id}/convert`),
            'POST',
            {
                version: lead.version,
                ...(account === NEW ? { accountName: accountName.trim() } : { accountId: account }),
                ...(person === NEW ? { createPerson: true } : person === NONE ? {} : { personId: person }),
            },
            t('crm.convert.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onConverted(result.body);
    }

    const title = t('crm.convert.title');
    const basisLabel = (m: CrmMatch) => t(`crm.convert.basis.${m.basis}`);
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={t('crm.convert.description')}
        >
            <Modal.Header title={title} description={t('crm.convert.description')} />
            <Modal.Body>
                {matches === null ? (
                    <p className="text-sm text-content-muted" role="status">
                        {t('crm.convert.loadingMatches')}
                    </p>
                ) : (
                    <div className="space-y-default">
                        {matchError && <p className="text-sm text-content-warning">{t('crm.convert.matchesFailed')}</p>}
                        <FormField label={t('crm.convert.accountLabel')}>
                            <RadioGroup value={account} onValueChange={setAccountPick} id="crm-convert-account" aria-label={t('crm.convert.accountLabel')}>
                                {matches.accounts.map((m) => (
                                    <label key={m.id} className="flex items-start gap-compact text-sm">
                                        <RadioGroupItem id={`crm-convert-account-${m.id}`} value={m.id} size="sm" className="mt-0.5" />
                                        <span className="min-w-0">
                                            <span className="block text-content-emphasis">{m.name}</span>
                                            <StatusBadge variant={m.basis === 'VERIFIED_COMPANY_NUMBER' ? 'success' : 'neutral'} size="sm">
                                                {basisLabel(m)}
                                            </StatusBadge>
                                        </span>
                                    </label>
                                ))}
                                <label className="flex items-start gap-compact text-sm">
                                    <RadioGroupItem id="crm-convert-account-new" value={NEW} size="sm" className="mt-0.5" />
                                    <span className="block text-content-emphasis">{t('crm.convert.newAccount')}</span>
                                </label>
                            </RadioGroup>
                        </FormField>
                        {account === NEW && (
                            <FormField label={t('crm.convert.accountName')}>
                                <Input id="crm-convert-account-name" value={accountName} onChange={(e) => setAccountNameEdit(e.target.value)} maxLength={300} />
                            </FormField>
                        )}
                        {matches.accounts.some((m) => m.basis !== 'VERIFIED_COMPANY_NUMBER') && (
                            <p className="text-xs text-content-muted">{t('crm.convert.suggestionNotice')}</p>
                        )}
                        {hasPerson && (
                            <FormField label={t('crm.convert.personLabel')}>
                                <RadioGroup value={person} onValueChange={setPersonPick} id="crm-convert-person" aria-label={t('crm.convert.personLabel')}>
                                    {matches.people.map((m) => (
                                        <label key={m.id} className="flex items-start gap-compact text-sm">
                                            <RadioGroupItem id={`crm-convert-person-${m.id}`} value={m.id} size="sm" className="mt-0.5" />
                                            <span className="min-w-0">
                                                <span className="block text-content-emphasis">{m.name}</span>
                                                <StatusBadge variant="neutral" size="sm">
                                                    {basisLabel(m)}
                                                </StatusBadge>
                                            </span>
                                        </label>
                                    ))}
                                    <label className="flex items-start gap-compact text-sm">
                                        <RadioGroupItem id="crm-convert-person-new" value={NEW} size="sm" className="mt-0.5" />
                                        <span className="block text-content-emphasis">{t('crm.convert.newPerson', { name: lead.personName ?? '' })}</span>
                                    </label>
                                    <label className="flex items-start gap-compact text-sm">
                                        <RadioGroupItem id="crm-convert-person-none" value={NONE} size="sm" className="mt-0.5" />
                                        <span className="block text-content-emphasis">{t('crm.convert.noPerson')}</span>
                                    </label>
                                </RadioGroup>
                            </FormField>
                        )}
                    </div>
                )}
                {error && (
                    <p className="mt-default text-sm text-content-error" role="alert">
                        {error}
                    </p>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        onClick={() => void convert()}
                        disabled={saving || matches === null}
                        loading={saving}
                        id="crm-convert-save"
                    >
                        {t('crm.convert.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
