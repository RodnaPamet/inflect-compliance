'use client';

/**
 * The pay of every contract version, and the person's identity record (Inflect
 * Business P22.1). Mounted only for somebody who may read pay, so nothing here
 * is even asked for otherwise. The identity record is read only when the
 * person asks to see it.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { EmploymentDetail, HrAccess, PayView, StatutoryView } from '@/lib/erp/hr/wire';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts } from '../Facts';
import { HrDialog } from '../HrDialog';
import { employmentPath } from '../hr-ui';
import { EMPTY_STATUTORY, statutoryOf } from '../statutory-draft';
import { StatutoryFields } from '../StatutoryFields';
import { useHrSend, useHrT } from '../use-hr-ui';
import { PayrollDetailsSection } from './PayrollDetailsSection';

export function PayPanel({ detail, access, onReread }: { detail: EmploymentDetail; access: HrAccess; onReread: () => void }) {
    return (
        <div className="space-y-section" id="erp-hr-pay">
            {/* Keyed by the version, so a changed contract's pay is read again. */}
            <PayVersions key={detail.version} employmentId={detail.id} />
            <PayrollDetailsSection employmentId={detail.id} />
            <StatutorySection detail={detail} access={access} onReread={onReread} />
        </div>
    );
}

function PayVersions({ employmentId }: { employmentId: string }) {
    const t = useHrT();
    const locale = useLocale();
    const pay = useTenantSWR<PayView>(`${employmentPath(employmentId)}/pay`);
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-hr-pay-heading">
            <Heading level={2} id="erp-hr-pay-heading">
                {t('erp.hr.pay.title')}
            </Heading>
            {pay.isLoading && !pay.data && <p className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>}
            {pay.error && !pay.data && <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>}
            {pay.data?.items.length === 0 && <p className="text-sm text-content-muted">{t('erp.hr.pay.none')}</p>}
            {pay.data && pay.data.items.length > 0 && (
                <ul className="divide-y divide-border-subtle" id="erp-hr-pay-versions">
                    {pay.data.items.map((p) => (
                        <li key={p.revision} className="flex flex-wrap items-center justify-between gap-tight py-3 text-sm">
                            <span className="flex flex-wrap items-center gap-tight">
                                {t('erp.hr.pay.from', { revision: p.revision, day: formatDate(p.effectiveFrom) })}
                                {p.inForce && (
                                    <StatusBadge variant="success" size="sm">
                                        {t('erp.hr.contract.inForce')}
                                    </StatusBadge>
                                )}
                            </span>
                            <span className="tabular-nums text-content-emphasis">{ledgerAmountText(p.baseSalary, p.currency, locale)}</span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

function StatutorySection({ detail, access, onReread }: { detail: EmploymentDetail; access: HrAccess; onReread: () => void }) {
    const t = useHrT();
    const [shown, setShown] = useState(false);
    const [editing, setEditing] = useState(false);
    const read = useTenantSWR<StatutoryView>(shown && detail.hasStatutoryRecord ? `${employmentPath(detail.id)}/statutory` : null, { revalidateOnFocus: false, revalidateOnReconnect: false });
    const record = shown ? read.data : undefined;
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-hr-statutory-heading" id="erp-hr-statutory">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id="erp-hr-statutory-heading">
                    {t('erp.hr.statutory.title')}
                </Heading>
                <span className="flex flex-wrap gap-tight">
                    {detail.hasStatutoryRecord && !shown && (
                        <Button variant="secondary" size="sm" onClick={() => setShown(true)} id="erp-hr-statutory-show">
                            {t('erp.hr.statutory.show')}
                        </Button>
                    )}
                    {access.manage && !detail.own && (record || !detail.hasStatutoryRecord) && (
                        <Button variant="secondary" size="sm" onClick={() => setEditing(true)} id="erp-hr-statutory-edit">
                            {t(record ? 'erp.hr.statutory.edit' : 'erp.hr.statutory.add')}
                        </Button>
                    )}
                </span>
            </div>
            {!detail.hasStatutoryRecord && <p className="text-sm text-content-muted">{t('erp.hr.statutory.missing')}</p>}
            {detail.hasStatutoryRecord && !shown && <p className="text-sm text-content-muted">{t('erp.hr.statutory.hidden')}</p>}
            {shown && read.isLoading && <p className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>}
            {shown && read.error && !read.data && <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>}
            {record && (
                <>
                    <Facts
                        items={[
                            { label: t('erp.hr.field.statutoryName'), value: record.statutoryName },
                            { label: t(`erp.hr.identifierKind.${record.identifierKind}`), value: record.personalIdentifier },
                            { label: t('erp.hr.field.bankIban'), value: record.bankIban ?? t('erp.hr.common.notSet'), id: 'erp-hr-statutory-iban' },
                        ]}
                    />
                    {record.bankIbanMasked && (
                        <p className="text-sm text-content-muted" id="erp-hr-iban-masked">
                            {t('erp.hr.statutory.ibanMasked')}
                        </p>
                    )}
                </>
            )}
            {editing && (
                <StatutoryModal
                    detail={detail}
                    record={record ?? null}
                    mayWriteBank={access.bank}
                    onDone={() => {
                        setEditing(false);
                        void read.mutate();
                        onReread();
                    }}
                    onReread={() => {
                        // Somebody may have recorded the first one meanwhile: read it, so its version is on hand.
                        setShown(true);
                        void read.mutate();
                        onReread();
                    }}
                    onClose={() => setEditing(false)}
                />
            )}
        </section>
    );
}

function StatutoryModal({
    detail,
    record,
    mayWriteBank,
    onDone,
    onReread,
    onClose,
}: {
    detail: EmploymentDetail;
    record: StatutoryView | null;
    mayWriteBank: boolean;
    onDone: () => void;
    onReread: () => void;
    onClose: () => void;
}) {
    const t = useHrT();
    const send = useHrSend();
    const [draft, setDraft] = useState(() =>
        record
            ? {
                  statutoryName: record.statutoryName,
                  identifierKind: record.identifierKind,
                  personalIdentifier: record.personalIdentifier,
                  bankIban: record.bankIbanMasked ? '' : (record.bankIban ?? ''),
              }
            : EMPTY_STATUTORY,
    );
    return (
        <HrDialog
            id="erp-hr-statutory-form"
            title={t(record ? 'erp.hr.statutory.editTitle' : 'erp.hr.statutory.addTitle')}
            description={t('erp.hr.statutory.description')}
            submitLabel={t('erp.hr.statutory.submit')}
            version={record?.version ?? null}
            send={(expectedVersion) => {
                const checked = statutoryOf(draft, mayWriteBank);
                if ('problem' in checked) return t(`erp.hr.problem.${checked.problem}`);
                return send(`${employmentPath(detail.id)}/statutory`, { ...checked.input, expectedVersion }, 'PUT');
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            <StatutoryFields draft={draft} onChange={setDraft} mayWriteBank={mayWriteBank} required idPrefix="erp-hr-statutory-form" />
            {!mayWriteBank && <p className="text-sm text-content-muted">{t('erp.hr.statutory.bankUntouched')}</p>}
        </HrDialog>
    );
}
