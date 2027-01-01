'use client';

/**
 * Issue the protocol under чл. 117 for a bill of a supplier abroad. Its base
 * in euro and the 20 % on it are shown before it takes a number. A tax point
 * before 2026 is reported in leva, so its figures are left to the protocol.
 */
import { useCallback, useState } from 'react';
import { useLocale } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { addDays, PROTOCOLS_PATH, protocolFigures, type BillWire } from '@/lib/erp/bills-ui';
import { protocolDayAllowed, protocolGroundsFor } from '@/lib/erp/protocols';
import { ActModal } from '../../_shared/ActModal';
import { Facts } from '../../_shared/RecordSheet';
import { SelectField } from '../../_shared/SelectField';
import { useDocAct, type DocRefusal } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';
import { DayField } from '../../tax/fields';
import { fieldOf, PROTOCOL_REFUSALS } from '../refusals';

const FIRST_EURO_DAY = '2026-01-01';
const NAMED_FIELDS = ['supplyLabel', 'taxPointDay', 'protocolDay'];

/** Today, while the fifteen days allow it; else the nearest day they do. */
function protocolDayFor(taxPointDay: string, today: string): string {
    if (!taxPointDay || protocolDayAllowed(taxPointDay, today)) return today;
    return today < taxPointDay ? taxPointDay : addDays(taxPointDay, 15);
}

export function IssueProtocolModal({ bill, today, onClose, onDone }: { bill: BillWire; today: string; onClose: () => void; onDone: () => void }) {
    const t = useErpT();
    const locale = useLocale();
    const grounds = protocolGroundsFor(bill.supplier?.countryCode ?? 'BG');
    const [ground, setGround] = useState<string>(grounds[0] ?? '');
    const [supply, setSupply] = useState('');
    const [taxPointDay, setTaxPointDay] = useState(bill.documentDay ?? today);
    const [protocolDay, setProtocolDay] = useState(() => protocolDayFor(bill.documentDay ?? today, today));

    const explain = useCallback(
        (refusal: DocRefusal): string | null => {
            const field = refusal.reason === 'ERP_FIELD_INVALID' ? fieldOf(refusal) : null;
            return field && NAMED_FIELDS.includes(field) ? t(`erp.bills.protocol.fix.${field}`) : null;
        },
        [t],
    );
    const act = useDocAct('protocol', PROTOCOL_REFUSALS, { explain });
    const figures = taxPointDay >= FIRST_EURO_DAY ? protocolFigures(bill) : null;

    const submit = async () => {
        if (!supply.trim()) return act.setError(t('erp.bills.protocol.fix.supplyLabel'));
        if (!taxPointDay) return act.setError(t('erp.bills.protocol.fix.taxPointDay'));
        if (!protocolDay || !protocolDayAllowed(taxPointDay, protocolDay)) return act.setError(t('erp.bills.refusal.ERP_PROTOCOL_DAY'));
        const body = { commandId: act.commandId, billId: bill.id, groundCode: ground, supplyLabel: supply.trim(), taxPointDay, protocolDay };
        if (await act.send(PROTOCOLS_PATH, body)) onDone();
    };

    return (
        <ActModal
            id="erp-protocol-form"
            title={t('erp.bills.protocol.issueTitle')}
            description={t('erp.bills.protocol.why')}
            confirm={t('erp.bills.protocol.issueConfirm')}
            act={act}
            onConfirm={() => void submit()}
            onClose={onClose}
        >
            <SelectField
                id="erp-protocol-ground"
                label={t('erp.bills.protocol.ground')}
                options={grounds.map((g) => ({ value: g, label: t(`erp.bills.protocol.groundName.${g}`) }))}
                value={ground}
                onChange={(g) => g && setGround(g)}
                required
            />
            <FormField label={t('erp.bills.protocol.supply')} hint={t('erp.bills.protocol.supplyHint')} required>
                <Input
                    id="erp-protocol-supply"
                    value={supply}
                    maxLength={200}
                    onChange={(e) => {
                        act.setError(null);
                        setSupply(e.target.value);
                    }}
                />
            </FormField>
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <DayField
                    id="erp-protocol-tax-point"
                    label={t('erp.bills.protocol.taxPointDay')}
                    description={t('erp.bills.protocol.taxPointHint')}
                    value={taxPointDay}
                    onChange={(day) => {
                        act.setError(null);
                        setTaxPointDay(day);
                        setProtocolDay(protocolDayFor(day, today));
                    }}
                />
                <DayField
                    id="erp-protocol-day"
                    label={t('erp.bills.protocol.day')}
                    description={t('erp.bills.protocol.dayHint')}
                    value={protocolDay}
                    before={taxPointDay || undefined}
                    onChange={(day) => {
                        act.setError(null);
                        setProtocolDay(day);
                    }}
                />
            </div>
            {figures ? (
                <Facts
                    id="erp-protocol-figures"
                    rows={[
                        [t('erp.bills.protocol.base'), salesMoneyText(figures.baseMinor, 'EUR', locale)],
                        [t('erp.bills.protocol.tax'), salesMoneyText(figures.vatMinor, 'EUR', locale)],
                    ]}
                />
            ) : (
                <p className="text-sm text-content-muted" id="erp-protocol-leva">
                    {t('erp.bills.protocol.beforeEuro')}
                </p>
            )}
        </ActModal>
    );
}
