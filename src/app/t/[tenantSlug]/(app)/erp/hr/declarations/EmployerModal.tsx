'use client';

/**
 * What the official forms state about the employer (Inflect Business P24, P32):
 * the row in the table of minimum insurable incomes, and the address, office
 * and signatory НОИ's certificates carry. Only the row is needed to approve
 * form 1; the rest is asked for when a file needs it.
 */
import { useState } from 'react';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { DECLARATIONS_PATH } from '@/lib/erp/declarations/declarations-ui';
import { EMPLOYER_FIELD_MAX, EMPTY_EMPLOYER_FILING, NOI_OFFICES, wrongEmployerFields, type EmployerFilingDetails } from '@/lib/erp/official/employer';
import { HrDialog } from '../HrDialog';
import { useDeclarationSend } from './use-declarations';
import { useHrT } from '../use-hr-ui';

export interface EmployerDetail {
    readonly bookId: string;
    readonly activityRow: string | null;
    readonly filing: EmployerFilingDetails | null;
    readonly version: number | null;
}

const ADDRESS = ['region', 'municipality', 'city', 'postCode', 'street', 'phone', 'email'] as const;
const SIGNATORY = ['firstName', 'middleName', 'familyName', 'position'] as const;
const OFFICES = NOI_OFFICES.map((name, i) => ({ value: String(i + 1), label: name }));
const trimmed = (d: EmployerFilingDetails): EmployerFilingDetails => {
    const cut = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])) as T;
    return { ...cut(d), representative: cut(d.representative) };
};

export function EmployerModal({ detail, onDone, onReread, onClose }: { detail: EmployerDetail; onDone: () => void; onReread: () => void; onClose: () => void }) {
    const t = useHrT();
    const send = useDeclarationSend();
    const [row, setRow] = useState(detail.activityRow ?? '');
    const [filing, setFiling] = useState(detail.filing ?? EMPTY_EMPLOYER_FILING);
    return (
        <HrDialog
            id="erp-declaration-employer"
            title={t('erp.declarations.employer.title')}
            description={t('erp.declarations.employer.desc')}
            submitLabel={t('erp.declarations.employer.submit')}
            size="lg"
            version={detail.version}
            send={(expectedVersion) => {
                const activityRow = row.trim();
                if (!/^[1-9]\d{0,2}$/.test(activityRow)) return t('erp.declarations.employer.wrong');
                const asked = trimmed(filing);
                const wrong = wrongEmployerFields(asked);
                if (wrong.length > 0) return t('erp.official.employer.wrong', { field: t(`erp.official.field.${wrong[0]}`) });
                return send(`${DECLARATIONS_PATH}/employer`, { bookId: detail.bookId, activityRow, filing: asked, expectedVersion }, 'PUT');
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            <FormField label={t('erp.declarations.employer.row')} description={t('erp.declarations.employer.rowHint')} required>
                <Input id="erp-declaration-employer-row" inputMode="numeric" maxLength={3} autoComplete="off" value={row} onChange={(e) => setRow(e.target.value)} />
            </FormField>
            <p className="text-sm text-content-muted">{t('erp.official.employer.filingHint')}</p>
            <div className="grid gap-default md:grid-cols-2">
                <FormField label={t('erp.official.field.noiOffice')}>
                    <Combobox
                        id="erp-declaration-employer-noi"
                        options={OFFICES}
                        selected={OFFICES.find((o) => o.value === String(filing.noiOffice)) ?? null}
                        setSelected={(o) => setFiling((f) => ({ ...f, noiOffice: o ? Number(o.value) : null }))}
                        placeholder={t('erp.official.employer.choose')}
                        matchTriggerWidth
                    />
                </FormField>
                {ADDRESS.map((k) => (
                    <FormField key={k} label={t(`erp.official.field.${k}`)}>
                        <Input id={`erp-declaration-employer-${k}`} maxLength={EMPLOYER_FIELD_MAX[k]} autoComplete="off" value={filing[k]} onChange={(e) => setFiling((f) => ({ ...f, [k]: e.target.value }))} />
                    </FormField>
                ))}
            </div>
            <p className="text-sm text-content-muted">{t('erp.official.employer.signatoryHint')}</p>
            <div className="grid gap-default md:grid-cols-2">
                {SIGNATORY.map((k) => (
                    <FormField key={k} label={t(`erp.official.field.${k}`)}>
                        <Input
                            id={`erp-declaration-employer-${k}`} maxLength={EMPLOYER_FIELD_MAX[k]} autoComplete="off" value={filing.representative[k]}
                            onChange={(e) => setFiling((f) => ({ ...f, representative: { ...f.representative, [k]: e.target.value } }))}
                        />
                    </FormField>
                ))}
            </div>
        </HrDialog>
    );
}
