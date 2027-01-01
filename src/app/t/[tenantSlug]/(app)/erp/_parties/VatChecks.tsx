'use client';

/**
 * The VIES checks of one customer's or supplier's VAT number: how it stands,
 * asking again, and writing down what VIES's own page said. Nothing here
 * changes the record or a document.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { serviceCodeKey, VAT_CHECKS_PATH, type VatChecksWire } from '@/lib/erp/checks/checks-ui';
import type { RegistrationRow } from '@/lib/erp/parties-ui';
import { VatStandingText } from '../_shared/VatCheckLine';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { VatCheckModal } from './VatCheckModal';

const REFUSALS = {
    ERP_VIES_LOOKUP_OFF: 'erp.checks.refusal.off',
    ERP_VAT_CHECK_NOT_EU: 'erp.checks.refusal.notEu',
    ERP_VAT_CHECK_RUNNING: 'erp.checks.refusal.running',
    ERP_VAT_CHECK_REHEARSAL: 'erp.checks.refusal.rehearsal',
} as const;

export function VatChecks({ registration, bookId, today, read, onChanged }: {
    registration: RegistrationRow;
    bookId: string;
    today: string;
    read: VatChecksWire | undefined;
    onChanged: () => void;
}) {
    const t = useErpT();
    const [asked, setAsked] = useState(0);
    const [typing, setTyping] = useState(false);
    const [listed, setListed] = useState(false);
    const toast = useToast();
    const id = `erp-vat-check-${registration.id}`;
    const standing = read?.standings.find((x) => x.registrationId === registration.id)?.standing;
    if (!read || !standing) return null;
    const checks = read.checks.filter((c) => c.registrationId === registration.id);
    const trader = checks.find((c) => c.id === standing.answer?.id)?.trader ?? null;
    return (
        <div className="basis-full space-y-tight" id={id}>
            <VatStandingText standing={standing} />
            {trader && (
                <p className="break-words text-xs text-content-muted">
                    {t('erp.checks.trader', { name: trader.name ?? '—', address: trader.address ?? '—' })}
                </p>
            )}
            <div className="flex flex-wrap gap-compact">
                {read.can.ask && <AskVies key={asked} id={id} registrationId={registration.id} bookId={bookId} onDone={() => { setAsked((n) => n + 1); onChanged(); }} />}
                {read.can.record && (
                    <Button variant="ghost" size="sm" id={`${id}-type`} onClick={() => setTyping(true)}>
                        {t('erp.checks.record.action')}
                    </Button>
                )}
                {checks.length > 1 && (
                    <Button variant="ghost" size="sm" id={`${id}-history`} aria-expanded={listed} onClick={() => setListed((on) => !on)}>
                        {t('erp.checks.history', { count: checks.length })}
                    </Button>
                )}
            </div>
            {listed && (
                <ul className="space-y-tight text-xs text-content-muted" id={`${id}-list`}>
                    {checks.map((c) => (
                        <li key={c.id}>
                            {formatDateTime(c.requestedAt)}: {t(c.outcome === null ? 'erp.checks.asking' : `erp.checks.outcome.${c.outcome}`)}
                            {c.outcome === 'UNKNOWN' ? `. ${t(serviceCodeKey(c.serviceCode))}` : ''}
                            {c.consultationNumber ? `. ${t('erp.checks.consultation', { number: c.consultationNumber })}` : ''}
                            {c.source === 'TYPED' ? `. ${t('erp.checks.typed')}` : ''}
                        </li>
                    ))}
                </ul>
            )}
            {typing && (
                <VatCheckModal
                    registration={registration}
                    bookId={bookId}
                    today={today}
                    onClose={() => setTyping(false)}
                    onDone={() => {
                        setTyping(false);
                        toast.success(t('erp.checks.record.done'));
                        onChanged();
                    }}
                />
            )}
        </div>
    );
}

/** Asks VIES about one number. Used wherever a decision rests on the answer. */
export function AskVies({ id, registrationId, bookId, onDone }: { id: string; registrationId: string; bookId: string; onDone: () => void }) {
    const t = useErpT();
    const act = useDocAct('vat-check', REFUSALS);
    const ask = async () => {
        if (await act.send(VAT_CHECKS_PATH, { registrationId, bookId, commandId: act.commandId })) onDone();
    };
    return (
        <>
            <Button variant="secondary" size="sm" id={`${id}-ask`} loading={act.saving} onClick={() => void ask()}>
                {t('erp.checks.ask')}
            </Button>
            {act.error && (
                <InlineNotice variant="error" id={`${id}-refused`}>
                    {act.error}
                </InlineNotice>
            )}
        </>
    );
}
