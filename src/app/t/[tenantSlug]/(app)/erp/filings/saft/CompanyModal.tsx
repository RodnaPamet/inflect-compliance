'use client';

/**
 * The company's own details for the file (Inflect Business P19). Checked here
 * by the rules the server saves by, so the field that is not right is marked
 * before anything is sent.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Textarea } from '@/components/ui/textarea';
import { checkSaftProfile, SAFT_ACCOUNTING_BASES } from '@/lib/erp/saft/contract';
import { SAFT_SEND, type SaftProfileWire } from '@/lib/erp/saft/saft-ui';
import { AddressFields, addressDraftOf, addressOfDraft } from './AddressFields';
import { CompanyGroupFields, parentDraftsOf, parentsOfDrafts } from './CompanyGroupFields';
import { ChoiceField, FieldGroup, TextField } from './fields';
import { SaftFormModal } from './SaftFormModal';
import { useFieldProblem, useSaftSend } from './use-saft-send';

const ID = 'erp-saft-company-form';

export function CompanyModal({ read, onClose, onDone, onStale }: { read: SaftProfileWire; onClose: () => void; onDone: (message: string) => void; onStale: () => void }) {
    const t = useTranslations('modules.erp.saft');
    const stored = read.details?.profile ?? null;
    const [companyName, setCompanyName] = useState(stored?.companyName ?? read.book.entityLabel.slice(0, 70));
    const [address, setAddress] = useState(() => addressDraftOf(stored?.address ?? null, 'BG'));
    const [contact, setContact] = useState(stored?.contact ?? { firstName: '', lastName: '', telephone: '', email: '' });
    const [ibans, setIbans] = useState(stored?.ibans.join('\n') ?? '');
    const [groupPosition, setGroupPosition] = useState(stored?.groupPosition ?? 5);
    const [parents, setParents] = useState(() => parentDraftsOf(stored?.parents ?? []));
    const [accountingBasis, setAccountingBasis] = useState<string>(stored?.accountingBasis ?? 'A');
    const { setProblem, errorOf } = useFieldProblem();
    const { saving, error, setError, send } = useSaftSend(onStale);

    const save = async () => {
        const checked = checkSaftProfile({
            companyName,
            address: addressOfDraft(address),
            contact,
            ibans: ibans.split(/[\n,;]+/).filter((line) => line.trim() !== ''),
            groupPosition,
            parents: parentsOfDrafts(groupPosition, parents),
            accountingBasis,
        });
        setProblem(checked.ok ? null : checked.problem);
        if (!checked.ok) {
            setError(t('checkFields'));
            return;
        }
        const saved = await send(SAFT_SEND.profile, { bookId: read.book.id, expectedRevision: read.details?.revision ?? 0, profile: checked.value });
        if (saved) onDone(t('company.saved'));
    };
    const person = (key: keyof typeof contact, label: Parameters<typeof t>[0], max: number, type: 'text' | 'tel' | 'email' = 'text') => (
        <TextField
            id={`${ID}-${key}`}
            label={t(label)}
            type={type}
            value={contact[key]}
            max={max}
            error={errorOf(`contact.${key}`)}
            onChange={(value) => setContact({ ...contact, [key]: value })}
        />
    );
    return (
        <SaftFormModal
            id={ID}
            title={t('company.title')}
            description={t('company.formDesc')}
            confirmLabel={t('company.save')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            {read.details && !stored && <InlineNotice variant="warning">{t('readAgain.company')}</InlineNotice>}
            <TextField
                id={`${ID}-name`}
                label={t('field.companyName')}
                description={t('company.nameHint')}
                value={companyName}
                max={70}
                error={errorOf('companyName')}
                onChange={setCompanyName}
            />
            <AddressFields id={`${ID}-address`} value={address} onChange={setAddress} errorOf={errorOf} />
            <FieldGroup id={`${ID}-contact`} title={t('company.contact')}>
                <p className="text-sm text-content-muted">{t('company.contactHint')}</p>
                <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                    {person('firstName', 'field.contactFirstName', 35)}
                    {person('lastName', 'field.contactLastName', 70)}
                    {person('telephone', 'field.contactTelephone', 18, 'tel')}
                    {person('email', 'field.contactEmail', 70, 'email')}
                </div>
            </FieldGroup>
            <FormField label={t('field.ibans')} description={t('company.ibansHint')} error={errorOf('ibans')} required>
                <Textarea id={`${ID}-ibans`} className="font-mono" rows={3} value={ibans} onChange={(e) => setIbans(e.target.value)} />
            </FormField>
            <CompanyGroupFields id={`${ID}-group`} position={groupPosition} parents={parents} onPosition={setGroupPosition} onParents={setParents} errorOf={errorOf} />
            <ChoiceField
                id={`${ID}-basis`}
                label={t('field.accountingBasis')}
                description={t('company.basisHint')}
                options={SAFT_ACCOUNTING_BASES.map((b) => ({ value: b, label: t(`basis.${b}`) }))}
                value={accountingBasis}
                error={errorOf('accountingBasis')}
                onChange={setAccountingBasis}
            />
        </SaftFormModal>
    );
}
