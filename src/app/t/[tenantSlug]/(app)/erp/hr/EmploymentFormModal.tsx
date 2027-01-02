'use client';

/**
 * Open an employment (Inflect Business P22.1): a person the HRIS keeps, the
 * employer's book, the first contract with its pay, and, if it is to hand,
 * the person's statutory record. Offered only to somebody who may read pay.
 *
 * The create key is kept while the same employment is sent again, so a lost
 * answer never opens two.
 */
import { useCallback, useState } from 'react';
import { AsyncCombobox, type AsyncOption } from '@/components/ui/async-combobox';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Label } from '@/components/ui/label';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { UserCombobox } from '@/components/ui/user-combobox';
import { apiGet } from '@/lib/api-client';
import type { EmploymentCreateInput, EmploymentDetail, HrAccess, HrEmployerChoices, HrPersonOption } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { ContractTermsFields } from './ContractTermsFields';
import { EMPTY_CONTRACT, termsOf } from './contract-draft';
import { HrDialog } from './HrDialog';
import { HR_EMPLOYERS_PATH } from './hr-ui';
import { RegisterTermsFields } from './RegisterTermsFields';
import { EMPTY_STATUTORY, isBlankStatutory, statutoryOf } from './statutory-draft';
import { StatutoryFields } from './StatutoryFields';
import { useCommandId, useHrSend, useHrT } from './use-hr-ui';

export function EmploymentFormModal({
    access,
    onClose,
    onCreated,
}: {
    access: HrAccess;
    onClose: () => void;
    onCreated: (employmentId: string) => void;
}) {
    const t = useHrT();
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const send = useHrSend();
    const createKeyFor = useCommandId();
    const books = useTenantSWR<HrEmployerChoices>(HR_EMPLOYERS_PATH);
    const [chosenBook, setChosenBook] = useState<string | null>(null);
    const [person, setPerson] = useState<{ id: string; employed: boolean } | null>(null);
    const [accountUserId, setAccountUserId] = useState<string | null>(null);
    const [contract, setContract] = useState(EMPTY_CONTRACT);
    const [statutory, setStatutory] = useState(EMPTY_STATUTORY);
    const [supported, setSupported] = useState(false);

    const bookOptions: ComboboxOption[] = (books.data?.books ?? []).map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` }));
    // One employer per workspace, so a single book is the answer.
    const bookId = chosenBook ?? (bookOptions.length === 1 ? bookOptions[0].value : null);

    const searchPeople = useCallback(
        async (query: string, signal: AbortSignal): Promise<AsyncOption<HrPersonOption>[]> => {
            try {
                const page = await apiGet<{ items: HrPersonOption[] }>(apiUrl(`/erp/hr/people?q=${encodeURIComponent(query.trim())}`), undefined, { signal });
                return page.items.map((p) => ({ value: p.employeeId, label: p.name, meta: p }));
            } catch {
                return [];
            }
        },
        [apiUrl],
    );

    function submit() {
        const terms = termsOf(contract, 'required');
        const record = isBlankStatutory(statutory) ? null : statutoryOf(statutory, access.bank);
        if (!bookId) return t('erp.hr.problem.book');
        if (!person) return t('erp.hr.problem.person');
        if ('problem' in terms) return t(`erp.hr.problem.${terms.problem}`);
        if (record && 'problem' in record) return t(`erp.hr.problem.${record.problem}`);
        if (!supported) return t('erp.hr.problem.profile');
        const draft: Omit<EmploymentCreateInput, 'createKey'> = {
            bookId,
            employeeId: person.id,
            ...(accountUserId ? { accountUserId } : {}),
            contract: terms.terms,
            ...(record ? { statutory: record.input } : {}),
            profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT',
        };
        return send('/erp/hr/employments', { ...draft, createKey: createKeyFor(draft) } satisfies EmploymentCreateInput);
    }

    return (
        <HrDialog
            id="erp-hr-new"
            title={t('erp.hr.create.title')}
            description={t('erp.hr.create.description')}
            submitLabel={t('erp.hr.create.submit')}
            size="lg"
            version={null}
            send={submit}
            onDone={(body) => onCreated((body as EmploymentDetail).id)}
            onReread={() => void books.mutate()}
            onClose={onClose}
        >
            {books.error && !books.data && (
                <InlineNotice variant="warning" id="erp-hr-new-no-books">
                    {t('erp.hr.create.booksUnreadable')}
                </InlineNotice>
            )}
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <FormField label={t('erp.hr.field.book')} required>
                    <Combobox
                        hideSearch
                        id="erp-hr-new-book"
                        options={bookOptions}
                        selected={bookOptions.find((o) => o.value === bookId) ?? null}
                        setSelected={(o) => setChosenBook(o?.value ?? null)}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
                <FormField label={t('erp.hr.field.person')} description={person?.employed ? t('erp.hr.create.alreadyEmployed') : undefined} required>
                    <AsyncCombobox<HrPersonOption>
                        id="erp-hr-new-person"
                        value={person?.id ?? null}
                        onChange={(o) => setPerson(o ? { id: o.value, employed: o.meta?.hasLiveEmployment === true } : null)}
                        onSearch={searchPeople}
                        placeholder={t('erp.hr.create.personPlaceholder')}
                        searchPlaceholder={t('erp.hr.create.personSearch')}
                        matchTriggerWidth
                    />
                </FormField>
                <FormField label={t('erp.hr.field.account')} description={t('erp.hr.account.hint')} className="sm:col-span-2">
                    <UserCombobox id="erp-hr-new-account" tenantSlug={tenantSlug} selectedId={accountUserId} onChange={setAccountUserId} placeholder={t('erp.hr.common.notLinked')} matchTriggerWidth />
                </FormField>
            </div>
            <Heading level={3}>{t('erp.hr.create.contractHeading')}</Heading>
            <ContractTermsFields draft={contract} onChange={setContract} pay="required" idPrefix="erp-hr-new" />
            <RegisterTermsFields draft={contract} onChange={setContract} first idPrefix="erp-hr-new" />
            <div className="space-y-tight">
                <Heading level={3}>{t('erp.hr.statutory.title')}</Heading>
                <p className="text-sm text-content-muted">{t('erp.hr.create.statutoryHint')}</p>
            </div>
            <StatutoryFields draft={statutory} onChange={setStatutory} mayWriteBank={access.bank} required={false} idPrefix="erp-hr-new-record" />
            <span className="flex items-start gap-tight">
                <Checkbox id="erp-hr-new-profile" checked={supported} onCheckedChange={(on) => setSupported(on === true)} />
                <Label htmlFor="erp-hr-new-profile" className="leading-normal">
                    {t('erp.hr.create.profile')}
                </Label>
            </span>
        </HrDialog>
    );
}
