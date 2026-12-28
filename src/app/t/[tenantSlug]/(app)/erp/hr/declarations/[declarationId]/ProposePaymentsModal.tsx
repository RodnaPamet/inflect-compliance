'use client';

/**
 * Ask for what a declared month owes and nothing carries yet (Inflect Business
 * P24). An amount somebody typed by hand that looks the same stops it: the
 * person sees each one and says that both are owed, or withdraws it first.
 */
import { useState } from 'react';
import Link from 'next/link';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { DeclarationPaymentsView } from '@/app-layer/usecases/erp/hr/declarations/payments';
import { declarationPaymentsPath, idsIn } from '@/lib/erp/declarations/declarations-ui';
import { accountTail, payeesPath, type ObligationWire, type PayeesPage } from '@/lib/erp/payment-master-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../../tax/fields';
import { HrDialog } from '../../HrDialog';
import { Acknowledge } from '../../payroll/[runId]/Acknowledge';
import { useCommandId } from '../../use-hr-ui';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';

export function ProposePaymentsModal({
    view, declarationId, ...dialog
}: { view: DeclarationPaymentsView; declarationId: string; onDone: (body: unknown) => void; onReread: () => void; onClose: () => void }) {
    const { t, amount } = useDeclarationWords();
    const tenantHref = useTenantHref();
    const send = useDeclarationSend();
    const commandIdFor = useCommandId();
    const { data: listed, error } = useTenantSWR<PayeesPage>(payeesPath(view.bookId, { kind: 'TAX_AUTHORITY' }), { keepPreviousData: false });
    const payees = listed?.items.filter((p) => p.status === 'PENDING' || p.status === 'VERIFIED');
    const only = payees?.length === 1 ? payees[0].id : null;
    const [chosen, setChosen] = useState<Readonly<Record<string, string>>>({});
    const [twins, setTwins] = useState<readonly string[]>([]);
    const [confirmed, setConfirmed] = useState<readonly string[]>([]);
    const due = view.liabilities.filter((l) => l.outcome === 'TO_PROPOSE');
    return (
        <HrDialog
            {...dialog}
            id="erp-propose-payments"
            title={t('erp.declarations.payments.propose.title')}
            description={t('erp.declarations.payments.propose.desc')}
            submitLabel={t('erp.declarations.payments.propose.submit')}
            blocked={!view.can.propose || payees?.length === 0}
            version={null}
            send={() => {
                const payeeOf = Object.fromEntries(due.map((l) => [l.liability, chosen[l.liability] ?? only ?? '']));
                if (Object.values(payeeOf).some((id) => !id)) return t('erp.declarations.payments.propose.payeeMissing');
                if (twins.some((id) => !confirmed.includes(id))) return t('erp.declarations.payments.propose.twinMissing');
                const draft = { payees: payeeOf, ...(twins.length > 0 ? { acknowledgedDuplicates: twins } : {}) };
                return send(declarationPaymentsPath(declarationId), { ...draft, commandId: commandIdFor(draft) }).then((result) => {
                    // Each refusal names the ones not confirmed yet: the ones already confirmed stay.
                    if (!result.ok && result.reason === 'ERP_DECLARATION_POSSIBLE_DUPLICATE') setTwins((now) => [...new Set([...now, ...idsIn(result.details, 'obligationIds')])]);
                    return result;
                });
            }}
        >
            {error && !listed && <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>}
            {payees?.length === 0 && (
                <InlineNotice variant="warning" id="erp-propose-payments-no-payee">
                    {t('erp.declarations.payments.propose.taxPayeeMissing')}{' '}
                    <Link className="underline" href={tenantHref(`/erp/payments/payees?book=${view.bookId}`)}>
                        {t('erp.declarations.payments.propose.seePayees')}
                    </Link>
                </InlineNotice>
            )}
            {due.map((l) => (
                <ChoiceField
                    key={l.liability}
                    id={`erp-propose-payee-${l.liability}`}
                    label={t('erp.declarations.payments.propose.payee', { liability: t(`erp.payroll.liability.${l.liability}`), amount: amount(l.toPropose) })}
                    options={(payees ?? []).map((p) => ({ value: p.id, label: `${p.legalName} ${accountTail(p.ibanTail)}` }))}
                    value={chosen[l.liability] ?? only ?? ''}
                    onChange={(id) => setChosen((now) => ({ ...now, [l.liability]: id }))}
                />
            ))}
            {twins.length > 0 && (
                <div className="space-y-compact" id="erp-propose-payments-twins">
                    <p className="text-sm text-content-default">{t('erp.declarations.payments.propose.twins')}</p>
                    {twins.map((id) => (
                        <Twin key={id} id={id} bookId={view.bookId} checked={confirmed.includes(id)} onChange={(on) => setConfirmed((now) => (on ? [...now, id] : now.filter((c) => c !== id)))} />
                    ))}
                </div>
            )}
        </HrDialog>
    );
}

/** An amount typed by hand, with the page where it can be withdrawn. */
function Twin({ id, bookId, checked, onChange }: { id: string; bookId: string; checked: boolean; onChange: (on: boolean) => void }) {
    const { t, amount } = useDeclarationWords();
    const tenantHref = useTenantHref();
    const { data } = useTenantSWR<ObligationWire>(`/erp/payment-obligations/${id}`, { keepPreviousData: false });
    const named = data && !data.redacted && data.amount !== null && data.dueDay !== null;
    return (
        <div className="space-y-tight">
            <Acknowledge
                id={`erp-propose-twin-${id}`}
                checked={checked}
                onChange={onChange}
                label={
                    named
                        ? t('erp.declarations.payments.propose.twin', { label: data.label ?? '', amount: amount(data.amount ?? ''), day: formatDate(data.dueDay ?? '') })
                        : t('erp.declarations.payments.propose.twinUnnamed')
                }
            />
            <Link className="text-sm underline" href={tenantHref(`/erp/payments/amounts?book=${bookId}&amount=${id}`)}>
                {t('erp.declarations.payments.propose.seeTwin')}
            </Link>
        </div>
    );
}
