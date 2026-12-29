'use client';

/**
 * The bench every job works on (Inflect Business P25.2c): the scanner's
 * field, what the last scan did, the list so far, one button that sends it
 * whole, and under them what the document still asks for. The list sits
 * right under the field, newest first, so a phone shows a scan and its
 * effect together.
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { compareQuantities } from '@/lib/erp/quantity';
import { countedOf, entryMissing, isReceipt, type HeldStock, type WorkEntry, type WorkLine, type WorkMode } from '@/lib/erp/warehouse-work-ui';
import { SelectField } from '../_shared/SelectField';
import type { BinRow, ItemRow } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { EntryCard } from './EntryCard';
import { ScanField } from './ScanField';
import type { WorkSession } from './use-work-session';
import type { WorkSubmit } from './use-work-submit';

export function WorkBench({
    id, mode, warehouseId, bins, session, submit, lines, held = [], names, submitLabel, referenceLabel, disabled = false,
    before, after, onSubmit, onResend, onStartOver,
}: {
    id: string;
    mode: WorkMode;
    warehouseId: string;
    bins: readonly BinRow[];
    session: WorkSession;
    submit: WorkSubmit;
    lines: readonly WorkLine[] | null;
    held?: readonly HeldStock[];
    names: ReadonlyMap<string, ItemRow>;
    submitLabel: string;
    referenceLabel: string;
    disabled?: boolean;
    before?: ReactNode;
    after?: ReactNode;
    /** Every entry is complete when this is called. */
    onSubmit: (entries: readonly WorkEntry[], documentRef: string | null) => void;
    onResend: () => void;
    onStartOver: () => void;
}) {
    const t = useErpT();
    const [reference, setReference] = useState('');
    const [tried, setTried] = useState(false);
    const { entries, note } = session;
    const locked = submit.sending || submit.unanswered;
    const receipt = isReceipt(mode);
    const binOptions = [
        ...(receipt ? [] : [{ value: '', label: t('erp.warehouseWork.anyBin') }]),
        ...bins.filter((b) => b.active).map((b) => ({ value: b.id, label: b.binUse === 'QUARANTINE' ? t('erp.inventory.binQuarantine', { bin: b.binCode }) : b.binCode })),
    ];

    function send() {
        setTried(true);
        const lacking = entries.filter((e) => entryMissing(e, mode) !== null).length;
        if (lacking > 0) {
            submit.setError(t('erp.warehouseWork.incomplete', { count: lacking }));
            return;
        }
        onSubmit(entries, reference.trim() || null);
    }

    return (
        <div className="space-y-section" id={id}>
            <section className="space-y-default" aria-label={t('erp.warehouseWork.scanSection')}>
                {before}
                <ScanField id={`${id}-scan`} label={t('erp.warehouseWork.scan')} hint={t('erp.warehouseWork.scanHint')} button={t('erp.warehouseWork.enter')} onScan={session.scan} disabled={locked || disabled} />
                <SelectField id={`${id}-bin`} label={receipt ? t('erp.warehouseWork.nextBinInto') : t('erp.warehouseWork.nextBinFrom')} options={binOptions} value={session.binId} onChange={session.setBinId} search disabled={locked || disabled} />
                <p
                    role="status"
                    className={note?.tone === 'problem' ? 'min-h-5 text-sm text-content-error' : 'min-h-5 text-sm text-content-default'}
                    id={`${id}-note`}
                >
                    {note?.text}
                </p>
            </section>

            {entries.length > 0 && (
                <section className="space-y-default" aria-labelledby={`${id}-entries-title`} id={`${id}-entries`}>
                    <Heading level={2} id={`${id}-entries-title`}>{t('erp.warehouseWork.list')}</Heading>
                    <ul className="space-y-compact">
                        {entries.map((entry) => (
                            <EntryCard
                                key={entry.key}
                                id={`${id}-${entry.key}`}
                                entry={entry}
                                mode={mode}
                                line={lines?.find((l) => l.id === entry.lineId) ?? null}
                                session={session}
                                warehouseId={warehouseId}
                                bins={bins}
                                locked={locked}
                                tried={tried}
                            />
                        ))}
                    </ul>
                    <FormField label={referenceLabel}>
                        <Input id={`${id}-reference`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} autoComplete="off" disabled={locked} />
                    </FormField>
                    {submit.error && (
                        <InlineNotice variant={submit.unanswered ? 'warning' : 'error'} id={`${id}-error`}>
                            <span role="alert">{submit.error}</span>
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-compact">
                        <Button variant="primary" className="w-full sm:w-auto" loading={submit.sending} disabled={submit.sending || disabled} onClick={submit.unanswered ? onResend : send} id={`${id}-submit`}>
                            {submit.unanswered ? t('erp.warehouseWork.sendAgain') : submitLabel}
                        </Button>
                        {submit.unanswered && (
                            <Button variant="ghost" className="w-full sm:w-auto" disabled={submit.sending} onClick={onStartOver} id={`${id}-start-over`}>
                                {t('erp.warehouseWork.startOver')}
                            </Button>
                        )}
                    </div>
                </section>
            )}

            {lines && (
                <section className="space-y-default" aria-labelledby={`${id}-lines-title`} id={`${id}-lines`}>
                    <Heading level={2} id={`${id}-lines-title`}>{t(receipt ? 'erp.warehouseWork.stillToArrive' : 'erp.warehouseWork.stillToSend')}</Heading>
                    {lines.length === 0 && <p className="text-sm text-content-muted">{t(receipt ? 'erp.warehouseWork.allArrived' : 'erp.warehouseWork.allSent')}</p>}
                    <ul className="space-y-compact">
                        {lines.map((line) => {
                            const item = names.get(line.itemId);
                            const unit = item?.unit.unitCode ?? '';
                            const counted = countedOf(entries, line.id);
                            const heldHere = held.some((h) => h.lineId === line.id);
                            return (
                                <ShadedRow as="li" key={line.id} padding="none" className="flex flex-wrap items-center justify-between gap-compact p-default" data-testid="erp-work-line">
                                    <div className="min-w-0 flex-1 basis-40">
                                        <p className="break-words">
                                            <span className="font-mono text-content-emphasis">{item?.sku ?? '…'}</span>
                                            {item && <span className="block text-sm text-content-muted">{item.itemLabel}</span>}
                                            {line.lotCode && <span className="block text-sm text-content-default">{t('erp.inventory.lotNamed', { lot: line.lotCode })}</span>}
                                            {line.serialCode && <span className="block text-sm text-content-default">{t('erp.inventory.serialNamed', { serial: line.serialCode })}</span>}
                                        </p>
                                        <p className={compareQuantities(counted, line.open) === 0 ? 'text-sm text-content-success' : 'text-sm text-content-default'}>
                                            {t('erp.warehouseWork.countedOf', { counted, open: line.open, unit })}
                                        </p>
                                    </div>
                                    {!heldHere && (
                                        <Button variant="secondary" size="sm" disabled={locked || disabled} onClick={() => void session.addLine(line)} aria-label={t('erp.warehouseWork.addNamed', { item: item?.sku ?? String(line.lineNo) })}>
                                            {t('erp.warehouseWork.add')}
                                        </Button>
                                    )}
                                </ShadedRow>
                            );
                        })}
                    </ul>
                </section>
            )}
            {after}
        </div>
    );
}
