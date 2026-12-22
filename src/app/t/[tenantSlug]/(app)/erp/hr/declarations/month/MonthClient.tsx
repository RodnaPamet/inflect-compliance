'use client';

/**
 * A month as payroll has it beside what the revenue agency accepted (Inflect
 * Business P24): each liability, each person, the month's declarations, and
 * whether the month is in doubt. The month is called reconciled only when the
 * server says so. The employer, the kind and the month live in the URL.
 */
import { useState } from 'react';
import Link from 'next/link';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { MonthReconciliation } from '@/app-layer/usecases/erp/hr/declarations/views';
import type { PayrollBook } from '@/app-layer/usecases/erp/hr/payroll/setup';
import { DECLARATION_KINDS, type DeclarationKind } from '@/lib/erp/declarations/contract';
import {
    DECLARATION_OUTCOME_VARIANT, DECLARATION_STATUS_VARIANT, declarationPath, DECLARATIONS_PATH, isZeroText, monthApiPath, type MonthKey,
} from '@/lib/erp/declarations/declarations-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../../tax/fields';
import { Facts } from '../../Facts';
import { PayrollNav } from '../../payroll/PayrollNav';
import { monthInText, recentMonths } from '../../payroll/payroll-ui';
import { BookChoice, writeUrl } from '../BookChoice';
import { useDeclarationWords } from '../use-declarations';
import { DisputePanel } from './DisputePanel';
import { MonthPeople } from './MonthPeople';

interface Props {
    books: readonly PayrollBook[];
    initialBookId: string | null;
    initialKind: DeclarationKind;
    initialMonth: string;
    thisMonth: string;
}

export function MonthClient({ books, initialBookId, initialKind, initialMonth, thisMonth }: Props) {
    const { t } = useDeclarationWords();
    const tenantHref = useTenantHref();
    const [bookId, setBookId] = useState(initialBookId);
    const [kind, setKind] = useState(initialKind);
    const [month, setMonth] = useState(initialMonth);
    const offered = recentMonths(thisMonth);
    const months = offered.includes(month) ? offered : [month, ...offered];
    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.declarations.title'), href: tenantHref(DECLARATIONS_PATH) }, { label: t('erp.declarations.monthView.title') }]}
            title={t('erp.declarations.monthView.title')}
        >
            <div className="space-y-default">
                <PayrollNav current="month" bookId={bookId} />
                {bookId === null ? (
                    <EmptyState title={t('erp.payroll.book.missingTitle')} description={t('erp.payroll.book.missingDesc')} />
                ) : (
                    <>
                        <BookChoice books={books} bookId={bookId} onChange={setBookId} />
                        <div className="flex flex-wrap items-end gap-default">
                            <div className="w-full sm:w-64">
                                <ChoiceField
                                    id="erp-declaration-month"
                                    label={t('erp.declarations.col.month')}
                                    options={months.map((m) => ({ value: m, label: formatMonthYear(`${m}-01`) }))}
                                    value={month}
                                    onChange={(next) => {
                                        if (!next) return;
                                        setMonth(next);
                                        writeUrl({ month: next });
                                    }}
                                />
                            </div>
                            <ToggleGroup
                                ariaLabel={t('erp.declarations.col.kind')}
                                options={DECLARATION_KINDS.map((k) => ({ value: k, label: t(`erp.declarations.kind.${k}`) }))}
                                selected={kind}
                                selectAction={(next) => {
                                    setKind(next as DeclarationKind);
                                    writeUrl({ kind: next });
                                }}
                            />
                        </div>
                        <MonthCompared key={`${bookId}:${kind}:${month}`} of={{ bookId, kind, month }} />
                    </>
                )}
            </div>
        </EntityDetailLayout>
    );
}

function MonthCompared({ of }: { of: MonthKey }) {
    const { t, amount } = useDeclarationWords();
    const tenantHref = useTenantHref();
    // Each reading is on record, so the figures are not read again for coming back to the window.
    const { data: m, error, mutate } = useTenantSWR<MonthReconciliation>(monthApiPath(of), { keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false });
    if (!m) {
        return error ? (
            <InlineNotice variant="error" id="erp-month-error">
                {t('erp.hr.common.loadFailed')}
            </InlineNotice>
        ) : (
            <p role="status" className="text-sm text-content-muted">
                {t('erp.hr.common.loading')}
            </p>
        );
    }
    const nothing = m.declarations.length === 0 && m.people.length === 0 && m.liabilities.every((l) => isZeroText(l.payroll) && isZeroText(l.acceptedColumns));
    if (nothing) return <EmptyState title={t('erp.declarations.monthView.none')} description={t(`erp.declarations.monthView.noneDesc.${m.declarationKind}`)} />;
    return (
        <div className="space-y-section" id="erp-month">
            <div className="space-y-default">
                <div className="flex flex-wrap items-center gap-compact">
                    <Heading level={2}>{t('erp.declarations.monthView.compared', { month: monthInText(m.periodLabel) })}</Heading>
                    <StatusBadge variant={m.reconciled ? 'success' : 'warning'}>{t(m.reconciled ? 'erp.declarations.monthView.reconciled' : 'erp.declarations.monthView.notReconciled')}</StatusBadge>
                    {m.disputed && <StatusBadge variant="warning">{t('erp.declarations.dispute.badge')}</StatusBadge>}
                </div>
                <p className="text-sm text-content-muted">{t(m.reconciled ? 'erp.declarations.monthView.reconciledDesc' : `erp.declarations.monthView.how.${m.declarationKind}`)}</p>
                {m.liabilities.map((l) => (
                    <Card key={l.liability} className="space-y-default" data-testid={`compared-${l.liability}`}>
                        <Heading level={3}>{t(`erp.payroll.liability.${l.liability}`)}</Heading>
                        <Facts
                            items={[
                                { label: t('erp.declarations.monthView.payroll'), value: amount(l.payroll) },
                                ...(l.acceptedRecords === null ? [] : [{ label: t('erp.declarations.monthView.acceptedRecords'), value: amount(l.acceptedRecords) }]),
                                { label: t('erp.declarations.monthView.acceptedColumns'), value: amount(l.acceptedColumns) },
                                {
                                    label: t('erp.declarations.monthView.difference'),
                                    value: <span className={isZeroText(l.difference) ? undefined : 'font-medium text-content-warning'}>{amount(l.difference)}</span>,
                                },
                            ]}
                        />
                    </Card>
                ))}
            </div>
            <DisputePanel of={of} declared={m.declarations.some((d) => d.status !== 'DISCARDED')} onChanged={() => void mutate()} />
            {m.declarationKind === 'CONTRIBUTIONS' && (
                <section className="space-y-default" aria-label={t('erp.declarations.monthView.people')}>
                    <Heading level={2}>{t('erp.declarations.monthView.people')}</Heading>
                    <MonthPeople people={m.people} />
                </section>
            )}
            <section className="space-y-default" aria-label={t('erp.declarations.title')}>
                <Heading level={2}>{t('erp.declarations.title')}</Heading>
                {m.declarations.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('erp.declarations.monthView.noDeclarations')}</p>
                ) : (
                    <ul className="space-y-compact" id="erp-month-declarations">
                        {m.declarations.map((d) => (
                            <li key={d.id} className="flex flex-wrap items-center gap-tight text-sm">
                                <Link className="underline" href={tenantHref(declarationPath(d.id))}>
                                    {t('erp.declarations.monthView.declaration', { no: d.sequence })}
                                </Link>
                                <StatusBadge variant={DECLARATION_STATUS_VARIANT[d.status]} size="sm">
                                    {t(`erp.declarations.status.${d.status}`)}
                                </StatusBadge>
                                {d.outcome ? (
                                    <StatusBadge variant={DECLARATION_OUTCOME_VARIANT[d.outcome]} size="sm">
                                        {t(`erp.declarations.outcome.${d.outcome}`)}
                                    </StatusBadge>
                                ) : d.numbered ? (
                                    <StatusBadge variant="info" size="sm">
                                        {t('erp.declarations.numbered')}
                                    </StatusBadge>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
}
