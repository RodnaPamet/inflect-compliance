'use client';

/**
 * Record what was in a cash box (Inflect Business P21): how many of each note
 * and coin, never a total typed by hand. The total shown is worked out by the
 * same function the server uses, in whole cents, and the server works it out
 * again. What the books expect is not shown here, so the count is a count.
 */
import { useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { ERP_CASH_DENOMINATIONS_MAX } from '@/lib/erp/cash';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { blankCountLines, cashCommandId, countLines, type CashBoxWire, type CashCountLine, type CashCountRow } from '@/lib/erp/cash-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';

interface Form {
    cashBoxId: string;
    day: string;
    lines: CashCountLine[];
    empty: boolean;
    note: string;
}

export function RecordCountModal({
    bookId,
    today,
    boxes,
    preferredBoxId,
    open,
    onClose,
    onDone,
}: {
    bookId: string;
    /** The latest day the server takes. */
    today: string;
    /** The boxes this person may count now: never one they keep. */
    boxes: CashBoxWire[];
    preferredBoxId: string | null;
    open: boolean;
    onClose: () => void;
    onDone: (countId: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const blank = (): Form => {
        const box = boxes.find((b) => b.id === preferredBoxId) ?? (boxes.length === 1 ? boxes[0] : null);
        return { cashBoxId: box?.id ?? '', day: today, lines: blankCountLines(box?.currency ?? 'EUR'), empty: false, note: '' };
    };
    const [form, setForm] = useState(blank);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);
    const commands = useRef(new Map<string, string>());
    if (open && !wasOpen) {
        setWasOpen(true);
        setForm(blank());
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const box = boxes.find((b) => b.id === form.cashBoxId) ?? null;
    const currency = box?.currency ?? 'EUR';
    const euro = currency === 'EUR';
    const boxOptions: ComboboxOption[] = boxes.map((b) => ({ value: b.id, label: `${b.label} · ${b.currency}` }));
    const counted = countLines(form.lines, currency, form.empty);
    const change = (patch: Partial<Form>) => {
        setForm((f) => ({ ...f, ...patch }));
        setError(null);
    };
    const changeLine = (index: number, patch: Partial<CashCountLine>) => change({ lines: form.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) });
    function chooseBox(id: string) {
        const next = boxes.find((b) => b.id === id)?.currency ?? 'EUR';
        // Another currency has other notes and coins; the same one keeps what was typed.
        change({ cashBoxId: id, ...(next === currency ? {} : { lines: blankCountLines(next) }) });
    }

    async function submit() {
        if (!box || !form.day) {
            setError(t(box ? 'erp.cash.counts.need.day' : 'erp.cash.counts.need.cashBox'));
            return;
        }
        if (!counted.ok) {
            setError(t(`erp.cash.counts.problem.${counted.problem}`));
            return;
        }
        const note = form.note.trim();
        const body = { cashBoxId: box.id, countDay: form.day, denominations: counted.denominations, ...(note ? { note } : {}) };
        setSaving(true);
        setError(null);
        const result = await erpSend<{ count: CashCountRow }>(
            apiUrl(`/erp/books/${bookId}/cash-counts`),
            { commandId: cashCommandId(commands.current, 'cash-count', body), ...body },
            t('erp.cash.common.lostAnswer'),
        );
        setSaving(false);
        if (result.ok) onDone(result.body.count.id);
        else setError(result.message);
    }

    const title = t('erp.cash.counts.addTitle');
    const description = t('erp.cash.counts.addDesc');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={t('erp.cash.common.box')} required>
                            <Combobox
                                hideSearch
                                id="erp-cash-count-box"
                                options={boxOptions}
                                selected={boxOptions.find((o) => o.value === form.cashBoxId) ?? null}
                                setSelected={(o) => chooseBox(o?.value ?? '')}
                                placeholder={t('erp.cash.common.chooseBox')}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                        <FormField label={t('erp.cash.common.day')} required>
                            <DatePicker
                                id="erp-cash-count-day"
                                className="w-full"
                                align="start"
                                value={parseYMD(form.day)}
                                onChange={(next) => change({ day: toYMD(next) ?? '' })}
                                disabledDays={parseYMD(today) ? { after: parseYMD(today) as Date } : undefined}
                            />
                        </FormField>
                    </div>
                    <label className="flex cursor-pointer items-center gap-tight text-sm text-content-default">
                        <Checkbox id="erp-cash-count-empty" size="sm" checked={form.empty} onCheckedChange={(v) => change({ empty: v === true })} />
                        {t('erp.cash.counts.emptyBox')}
                    </label>
                    {!form.empty && (
                        <div className="space-y-compact">
                            <p className="text-sm font-medium text-content-default">{t(euro ? 'erp.cash.counts.pieces' : 'erp.cash.counts.piecesTyped')}</p>
                            <ul className={euro ? 'grid grid-cols-1 gap-x-section gap-y-tight md:grid-cols-2' : 'space-y-tight'} id="erp-cash-count-lines">
                                {form.lines.map((line, index) => {
                                    const name = euro ? bankAmountText(line.value, currency, locale) : t('erp.cash.counts.lineName', { number: index + 1 });
                                    return (
                                        <li key={index} className="flex items-center gap-compact">
                                            {euro ? (
                                                <span className="min-w-0 flex-1 text-right text-sm tabular-nums text-content-default">{name}</span>
                                            ) : (
                                                <Input
                                                    id={`erp-cash-count-value-${index}`}
                                                    className="min-w-0 flex-1"
                                                    value={line.value}
                                                    inputMode="decimal"
                                                    autoComplete="off"
                                                    maxLength={16}
                                                    placeholder={t('erp.cash.counts.value')}
                                                    aria-label={t('erp.cash.counts.valueOf', { name })}
                                                    onChange={(e) => changeLine(index, { value: e.target.value })}
                                                />
                                            )}
                                            <Input
                                                id={`erp-cash-count-pieces-${index}`}
                                                className="w-28 shrink-0"
                                                value={line.pieces}
                                                inputMode="numeric"
                                                autoComplete="off"
                                                maxLength={7}
                                                placeholder={euro ? '0' : t('erp.cash.counts.howMany')}
                                                aria-label={t('erp.cash.counts.piecesOf', { name })}
                                                onChange={(e) => changeLine(index, { pieces: e.target.value })}
                                            />
                                        </li>
                                    );
                                })}
                            </ul>
                            {!euro && form.lines.length < ERP_CASH_DENOMINATIONS_MAX && (
                                <Button variant="secondary" size="sm" onClick={() => change({ lines: [...form.lines, { value: '', pieces: '' }] })} id="erp-cash-count-line-more">
                                    {t('erp.cash.counts.moreLines')}
                                </Button>
                            )}
                        </div>
                    )}
                    <p className="text-sm text-content-default" aria-live="polite">
                        {t('erp.cash.counts.total')}{' '}
                        <span className="font-medium tabular-nums text-content-emphasis" id="erp-cash-count-total">
                            {counted.ok ? bankAmountText(counted.total, currency, locale) : '—'}
                        </span>
                    </p>
                    <FormField label={t('erp.cash.counts.note')}>
                        <Textarea id="erp-cash-count-note" value={form.note} rows={2} maxLength={1000} onChange={(e) => change({ note: e.target.value })} />
                    </FormField>
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-cash-count-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.cash.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-cash-count-save">
                        {t('erp.cash.counts.addConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
