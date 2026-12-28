'use client';

/**
 * One submission of one form (Inflect Business P24): where it stands in words,
 * what to do next, the number and the papers kept, and the steps the server
 * takes from here. A number says the agency has the file; only its later
 * decision says anything was accepted.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { DeclarationDetail } from '@/app-layer/usecases/erp/hr/declarations/views';
import { actsOf, ATTEMPT_VARIANT, attemptProtocolsPath, type AttemptAct } from '@/lib/erp/declarations/declarations-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { useDeclarationWords } from '../use-declarations';
import { AttemptOwnerModal } from './AttemptOwnerModal';
import { AttemptStepModal } from './AttemptStepModal';
import { DecisionModal } from './DecisionModal';
import { ProtocolModal } from './ProtocolModal';
import { ReceiptModal } from './ReceiptModal';

export type FilingAttempt = DeclarationDetail['attempts'][number];
/** Whose records a partly accepted answer is stated for. */
export type FiledRecords = DeclarationDetail['records'];
export interface AttemptDialogProps {
    attempt: FilingAttempt;
    /** The step stopped being offered after the filing was read again. */
    blocked: boolean;
    onDone: () => void;
    onReread: () => void;
    onClose: () => void;
}

export function AttemptCard({
    attempt: a, records, mayAct, onSaved, onReread,
}: { attempt: FilingAttempt; records: FiledRecords; mayAct: boolean; onSaved: (message: string) => void; onReread: () => void }) {
    const { t } = useDeclarationWords();
    const apiUrl = useTenantApiUrl();
    const [act, setAct] = useState<AttemptAct | 'protocol' | null>(null);
    const acts = mayAct ? actsOf(a.status) : [];
    const dialog = {
        attempt: a,
        onReread,
        onClose: () => setAct(null),
        onDone: () => {
            setAct(null);
            onSaved(t(act === 'protocol' ? 'erp.declarations.filing.protocol.done' : `erp.filings.attempt.done.${act ?? 'owner'}`));
        },
    };
    const id = `erp-attempt-${a.service}-${a.attemptNo}`;
    return (
        <Card className="space-y-default" data-testid={`attempt-${a.service}-${a.attemptNo}`}>
            <div className="flex flex-wrap items-center gap-compact">
                <Heading level={3}>{t('erp.filings.attempt.name', { no: a.attemptNo })}</Heading>
                <StatusBadge variant={ATTEMPT_VARIANT[a.status]}>{t(`erp.declarations.filing.status.${a.status}`)}</StatusBadge>
            </div>
            <p className="text-sm text-content-default">{t(`erp.declarations.filing.means.${a.status}`)}</p>
            <Facts
                items={[
                    { label: t('erp.filings.calendar.colOwner'), value: a.ownerName ?? t('erp.hr.common.nameUnknown') },
                    ...(a.dispatchedAt ? [{ label: t('erp.declarations.filing.handedOffAt'), value: formatDateTime(a.dispatchedAt) }] : []),
                    ...(a.incomingNumber ? [{ label: t('erp.filings.attempt.incomingNumber'), value: a.incomingNumber }] : []),
                    ...(a.receivedAt ? [{ label: t('erp.filings.attempt.receivedAt'), value: formatDateTime(a.receivedAt) }] : []),
                    ...(a.settledAt ? [{ label: t('erp.filings.attempt.decidedAt'), value: formatDateTime(a.settledAt) }] : []),
                    ...(a.refileDueOn ? [{ label: t('erp.declarations.filing.refileBy'), value: formatDate(a.refileDueOn) }] : []),
                ]}
            />
            {a.protocols.length > 0 && (
                <ul className="space-y-tight text-sm">
                    {a.protocols.map((p, i) => (
                        <li key={p.id}>
                            <a className="underline" href={apiUrl(`${attemptProtocolsPath(a.id)}/${p.id}`)} id={`${id}-protocol-${i + 1}`}>
                                {t('erp.declarations.filing.protocol.name', { no: i + 1, at: formatDateTime(p.recordedAt) })}
                            </a>
                        </li>
                    ))}
                </ul>
            )}
            {(acts.length > 0 || (mayAct && a.dispatchedAt)) && (
                <div className="flex flex-wrap gap-compact">
                    {acts.map((step, i) => (
                        <Button key={step} variant={i === 0 && step !== 'owner' ? 'secondary' : 'ghost'} size="sm" onClick={() => setAct(step)} id={`${id}-${step}`}>
                            {t(`erp.filings.attempt.step.${step}`)}
                        </Button>
                    ))}
                    {mayAct && a.dispatchedAt && (
                        <Button variant="ghost" size="sm" onClick={() => setAct('protocol')} id={`${id}-protocol`}>
                            {t('erp.declarations.filing.protocol.open')}
                        </Button>
                    )}
                </div>
            )}
            {(act === 'uncertain' || act === 'signingRefused' || act === 'notSent' || act === 'receiptWithdrawn') && <AttemptStepModal {...dialog} step={act} blocked={!acts.includes(act)} />}
            {act === 'receipt' && <ReceiptModal {...dialog} blocked={!acts.includes(act)} />}
            {act === 'decision' && <DecisionModal {...dialog} records={records} blocked={!acts.includes(act)} />}
            {act === 'owner' && <AttemptOwnerModal {...dialog} blocked={!acts.includes(act)} />}
            {act === 'protocol' && <ProtocolModal {...dialog} blocked={!mayAct} />}
        </Card>
    );
}
