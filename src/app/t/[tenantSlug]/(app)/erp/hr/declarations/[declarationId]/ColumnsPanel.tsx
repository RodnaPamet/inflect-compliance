'use client';

/** Form 6: what the employer owes for the month, a column at a time, as the server wrote the amounts (Inflect Business P24). */
import { EmptyState } from '@/components/ui/empty-state';
import { Card } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { DeclarationDetail } from '@/app-layer/usecases/erp/hr/declarations/views';
import { FILED_RESULT_VARIANT } from '@/lib/erp/declarations/declarations-ui';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { monthInText } from '../../payroll/payroll-ui';
import { useDeclarationWords } from '../use-declarations';

type Column = DeclarationDetail['columns'][number];

export function ColumnAmounts({ column }: { column: Column }) {
    const { t, amount } = useDeclarationWords();
    return (
        <div className="space-y-compact">
            <p className="text-sm text-content-default">{t(`erp.declarations.columns.what.${column.code}`, { payment: t(`erp.declarations.columns.payment.${column.paymentCode}`) })}</p>
            <Facts items={column.amounts.map((a) => ({ label: t(`erp.payroll.liability.${a.liability}`), value: <span className="tabular-nums">{amount(a.amount)}</span> }))} />
        </div>
    );
}

export function ColumnsPanel({ columns }: { columns: readonly Column[] }) {
    const { t } = useDeclarationWords();
    if (columns.length === 0) return <EmptyState size="sm" title={t('erp.declarations.columns.none')} description={t('erp.declarations.columns.unchanged')} />;
    return (
        <div className="space-y-default" id="erp-declaration-columns">
            {columns.map((c, i) => (
                <Card key={c.id} className="space-y-default" data-testid={`declaration-column-${i + 1}`}>
                    <div className="flex flex-wrap items-center gap-compact">
                        <Heading level={2}>{t(`erp.declarations.columns.code.${c.code}`)}</Heading>
                        <StatusBadge variant={FILED_RESULT_VARIANT[c.result]} size="sm">
                            {t(`erp.declarations.result.${c.result}`)}
                        </StatusBadge>
                    </div>
                    <ColumnAmounts column={c} />
                    <Facts
                        items={[
                            { label: t('erp.declarations.columns.month'), value: monthInText(c.month) },
                            { label: t('erp.declarations.columns.day'), value: formatDate(c.day) },
                            { label: t('erp.declarations.columns.paymentCode'), value: c.paymentCode },
                            ...(c.acceptedReference ? [{ label: t('erp.declarations.records.acceptedUnder'), value: c.acceptedReference }] : []),
                            ...(c.resultCodes.length > 0 ? [{ label: t('erp.filings.attempt.codes'), value: c.resultCodes.join(', ') }] : []),
                        ]}
                    />
                </Card>
            ))}
        </div>
    );
}
