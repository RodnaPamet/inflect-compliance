'use client';

/** The amounts of a bill: one row per VAT rate or per line, and its total, compared as they are typed. */
import { Plus, Trash2 } from 'lucide-react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import type { BillDraft, BillDraftLine, BillTotals } from '@/lib/erp/bills-ui';
import { SelectField } from '../../_shared/SelectField';
import { useErpT } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';

const RATES = [2000, 900, 0].map((bp) => ({ value: String(bp), label: `${bp / 100} %` }));
/** As many rows as the server takes. */
const ROWS_MAX = 50;

export function BillAmounts({ draft, totals, linesError, totalError, onChange }: {
    draft: BillDraft;
    totals: BillTotals | null;
    linesError?: string;
    totalError?: string;
    onChange: (part: Partial<BillDraft>) => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const { lines, currency } = draft;
    const edit = (key: string, part: Partial<BillDraftLine>) => onChange({ lines: lines.map((l) => (l.key === key ? { ...l, ...part } : l)) });
    const money = (minor: number) => salesMoneyText(minor, currency, locale);
    const off = totals?.differenceMinor ?? 0;

    return (
        <div className="space-y-default" id="erp-bill-amounts">
            {lines.map((line, i) => (
                <div key={line.key} className="flex flex-wrap items-end gap-compact">
                    <div className="min-w-[7rem] flex-1">
                        <SelectField
                            id={`erp-bill-rate-${i}`}
                            label={t('erp.bills.field.vatRate')}
                            options={RATES}
                            value={String(line.vatRateBp)}
                            onChange={(bp) => bp && edit(line.key, { vatRateBp: Number(bp) })}
                            required
                        />
                    </div>
                    <div className="min-w-[9rem] flex-[2]">
                        <FormField label={t('erp.bills.field.net')} required>
                            <Input id={`erp-bill-net-${i}`} inputMode="decimal" value={line.net} onChange={(e) => edit(line.key, { net: e.target.value })} />
                        </FormField>
                    </div>
                    {lines.length > 1 && (
                        <Button
                            variant="ghost"
                            size="icon"
                            icon={<Trash2 />}
                            aria-label={t('erp.bills.review.removeRow', { row: i + 1 })}
                            onClick={() => onChange({ lines: lines.filter((l) => l.key !== line.key) })}
                            id={`erp-bill-row-remove-${i}`}
                        />
                    )}
                </div>
            ))}
            {linesError && <p className="text-sm text-content-error">{linesError}</p>}
            <div className="flex flex-wrap items-center gap-compact">
                <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus />}
                    disabled={lines.length >= ROWS_MAX}
                    onClick={() => onChange({ lines: [...lines, { key: crypto.randomUUID(), vatRateBp: lines.some((l) => l.vatRateBp === 900) ? 2000 : 900, net: '' }] })}
                    id="erp-bill-row-add"
                >
                    {t('erp.bills.review.addRow')}
                </Button>
                <p className="text-xs text-content-muted">{t('erp.bills.review.rowsHint')}</p>
            </div>
            <FormField label={t('erp.bills.field.total')} required error={totalError}>
                <Input id="erp-bill-gross" inputMode="decimal" value={draft.total} onChange={(e) => onChange({ total: e.target.value })} />
            </FormField>
            {totals && (
                <p className="text-sm tabular-nums text-content-muted" id="erp-bill-sum" aria-live="polite">
                    {t('erp.bills.review.sum', { net: money(totals.priced.netMinor), vat: money(totals.priced.vatMinor), gross: money(totals.priced.grossMinor) })}{' '}
                    {totals.differenceMinor !== null && (
                        <span className={off === 0 ? 'text-content-success' : 'text-content-error'}>
                            {off === 0 ? t('erp.bills.review.totalAgrees') : t('erp.bills.review.totalOff', { difference: money(Math.abs(off)) })}
                        </span>
                    )}
                </p>
            )}
        </div>
    );
}
