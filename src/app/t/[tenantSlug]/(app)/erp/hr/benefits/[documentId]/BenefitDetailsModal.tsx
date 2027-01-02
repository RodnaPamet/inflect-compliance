'use client';

/**
 * What НОИ is told of a person beyond the contract: the address, the insured
 * code and the account the person declared for benefits. That account is never
 * taken from the one the salary goes to.
 */
import { useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { benefitPath, detailsBodyOf, detailsDraftOf, type DetailsDraft } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitDetailsView, BenefitPerson } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { DayField } from '../../DayField';
import { HrDialog } from '../../HrDialog';
import { Acknowledge } from '../../payroll/[runId]/Acknowledge';
import { useHrSend, useHrT } from '../../use-hr-ui';
import { Facts } from '../../Facts';
import { TextField } from '../fields';
import { formatDate } from '@inflect/ui/lib/format-date';

interface Props {
    person: BenefitPerson;
    mayReadBank: boolean;
    onClose: () => void;
    onSaved: () => void;
}

export function BenefitDetailsModal(props: Props) {
    const t = useHrT();
    // Not while it is typed in: another tab's save must not empty the form.
    const { data: view, error, mutate } = useTenantSWR<BenefitDetailsView>(benefitPath.details(props.person.employmentId), { revalidateOnFocus: false, revalidateOnReconnect: false });
    if (view?.canChange) return <DetailsForm {...props} view={view} onReread={() => void mutate()} />;
    const title = t('erp.benefits.details.title');
    return (
        <Modal showModal setShowModal={props.onClose} title={title} description={props.person.name}>
            <Modal.Header title={title} description={props.person.name} />
            <Modal.Body>
                {view ? <DetailsFacts view={view} /> : <p className="text-sm text-content-muted" role="status">{t(error ? 'erp.hr.common.loadFailed' : 'erp.hr.common.loading')}</p>}
            </Modal.Body>
        </Modal>
    );
}

function DetailsFacts({ view }: { view: BenefitDetailsView }) {
    const t = useHrT();
    const d = view.details;
    if (!d) return <p className="text-sm text-content-muted">{t('erp.benefits.details.unrecorded')}</p>;
    return (
        <Facts
            items={[
                { label: t('erp.benefits.details.address'), value: `${d.address}, ${d.postcode} ${[d.city, d.municipality, d.district].filter(Boolean).join(', ')}` },
                { label: t('erp.benefits.details.insuredCode'), value: d.insuredCode },
                { label: t('erp.benefits.details.account'), value: d.account ? `${d.account.iban}, ${d.account.bank}` : t('erp.benefits.details.accountMissing') },
                ...(d.account ? [{ label: t('erp.benefits.details.declaredOn'), value: formatDate(d.account.declaredOn) }] : []),
            ]}
        />
    );
}

function DetailsForm({ person, mayReadBank, view, onClose, onSaved, onReread }: Props & { view: BenefitDetailsView; onReread: () => void }) {
    const t = useHrT();
    const send = useHrSend();
    const [draft, setDraft] = useState<DetailsDraft>(() => detailsDraftOf(view));
    const set = (part: Partial<DetailsDraft>) => setDraft((d) => ({ ...d, ...part }));
    const account = view.details?.account ?? null;
    const field = (key: 'address' | 'city' | 'municipality' | 'district' | 'postcode' | 'insuredCode' | 'phone' | 'contactEmail', required: boolean, maxLength: number, extra: { hint?: boolean; inputMode?: 'numeric' | 'tel' | 'email' } = {}) => (
        <TextField
            id={`benefit-details-${key}`}
            label={t(`erp.benefits.details.${key}`)}
            required={required}
            value={draft[key]}
            onChange={(v) => set({ [key]: v })}
            maxLength={maxLength}
            inputMode={extra.inputMode}
            description={extra.hint ? t(`erp.benefits.details.${key}Hint`) : undefined}
        />
    );
    return (
        <HrDialog
            id="benefit-details"
            size="lg"
            title={t('erp.benefits.details.title')}
            description={t('erp.benefits.details.description', { name: person.name || t('erp.hr.common.nameUnknown'), number: person.employmentNumber })}
            submitLabel={t('erp.benefits.details.submit')}
            version={view.version}
            send={(expectedVersion) => {
                const worked = detailsBodyOf(draft);
                return 'need' in worked ? t(`erp.benefits.need.${worked.need}`) : send(benefitPath.details(person.employmentId), { expectedVersion, ...worked.value }, 'PUT');
            }}
            onDone={() => {
                onClose();
                onReread();
                onSaved();
            }}
            onReread={onReread}
            onClose={onClose}
        >
            {field('address', true, 100)}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {field('postcode', true, 4, { inputMode: 'numeric' })}
                {field('city', true, 50)}
                {field('municipality', true, 30)}
                {field('district', true, 30)}
                {field('insuredCode', true, 2, { hint: true, inputMode: 'numeric' })}
                {field('phone', false, 40, { inputMode: 'tel' })}
                {field('contactEmail', false, 50, { inputMode: 'email' })}
            </div>
            <section className="space-y-default border-t border-border-subtle pt-default" aria-labelledby="benefit-details-account-title">
                <div>
                    <p id="benefit-details-account-title" className="text-sm font-medium text-content-emphasis">
                        {t('erp.benefits.details.account')}
                    </p>
                    <p className="text-sm text-content-muted">{t('erp.benefits.details.accountHint')}</p>
                </div>
                <p className="break-words text-sm text-content-default" id="benefit-details-account-now">
                    {account ? t('erp.benefits.details.accountNow', { iban: account.iban, date: formatDate(account.declaredOn) }) : t('erp.benefits.details.accountMissing')}
                </p>
                {mayReadBank ? (
                    <Acknowledge id="benefit-details-declaring" checked={draft.declaring} onChange={(declaring) => set({ declaring })} label={t(account ? 'erp.benefits.details.declareAgain' : 'erp.benefits.details.declare')} />
                ) : (
                    <InlineNotice variant="info" id="benefit-details-no-bank">
                        {t('erp.benefits.details.bankHidden')}
                    </InlineNotice>
                )}
                {mayReadBank && draft.declaring && (
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <TextField id="benefit-details-iban" label={t('erp.benefits.details.iban')} required value={draft.iban} onChange={(iban) => set({ iban })} maxLength={42} />
                        <TextField id="benefit-details-bic" label={t('erp.benefits.details.bic')} required value={draft.bic} onChange={(bic) => set({ bic })} maxLength={11} />
                        <TextField id="benefit-details-bank" label={t('erp.benefits.details.bank')} required value={draft.bank} onChange={(bank) => set({ bank })} maxLength={100} />
                        <DayField id="benefit-details-declared" label={t('erp.benefits.details.declaredOn')} required value={draft.declaredOn} onChange={(declaredOn) => set({ declaredOn })} />
                        <DayField id="benefit-details-filed" label={t('erp.benefits.details.filedBeforeOn')} value={draft.filedBeforeOn} onChange={(filedBeforeOn) => set({ filedBeforeOn })} description={t('erp.benefits.details.filedBeforeHint')} />
                    </div>
                )}
            </section>
        </HrDialog>
    );
}
