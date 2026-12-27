'use client';

/**
 * One submission (Inflect Business P19): where it stands, who answers for it,
 * the steps offered now and every step recorded. A receipt says НАП has the
 * file; only its later decision says the file was accepted.
 */
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { attemptVariant, filingAttemptPath, type FilingAttemptDetailWire } from '@/lib/erp/filing/filing-ui';
import { attemptActions, type AttemptAction } from '@/lib/erp/filing/packet-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useFilingRefusal } from '../../use-filing-send';
import { AttemptAnswerModal } from './AttemptAnswerModal';
import { AttemptEvents } from './AttemptEvents';
import { AttemptOwnerModal } from './AttemptOwnerModal';
import { AttemptStepModal } from './AttemptStepModal';

export function AttemptCard({
    attemptId,
    version,
    nameOf,
    onDone,
    onStale,
}: {
    attemptId: string;
    /** The version the page read, so a newer one there is read here too. */
    version: number;
    nameOf: (id: string | null, form?: 'alone' | 'by') => string;
    onDone: (message: string) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const refusal = useFilingRefusal();
    const read = useTenantSWR<FilingAttemptDetailWire>(filingAttemptPath(attemptId));
    const [action, setAction] = useState<AttemptAction | null>(null);
    const { mutate } = read;
    const detail = read.data ?? null;
    const behind = detail !== null && detail.attempt.version < version;
    useEffect(() => {
        if (behind) void mutate();
    }, [behind, mutate]);

    if (!detail) {
        return (
            <Card>
                {read.error ? <InlineNotice variant="error">{t('erp.filings.loadFailed')}</InlineNotice> : <Skeleton className="h-24 w-full" />}
            </Card>
        );
    }
    const a = detail.attempt;
    const offered = attemptActions(detail.can);
    const modal = {
        detail,
        onClose: () => setAction(null),
        onStale: () => {
            setAction(null);
            void mutate();
            onStale();
        },
        onDone: () => {
            setAction(null);
            void mutate();
            onDone(t(`erp.filings.attempt.done.${action ?? 'owner'}`));
        },
    };
    const facts = [
        { label: t('erp.filings.calendar.colOwner'), value: nameOf(a.ownerUserId) },
        ...(a.incomingNumber ? [{ label: t('erp.filings.attempt.incomingNumber'), value: a.incomingNumber }] : []),
        ...(a.receivedAt ? [{ label: t('erp.filings.attempt.receivedAt'), value: formatDateTime(a.receivedAt) }] : []),
        ...(a.correctionDueDay ? [{ label: t('erp.filings.attempt.correctBy'), value: formatDate(a.correctionDueDay) }] : []),
    ];

    return (
        <Card className="space-y-default" data-testid={`attempt-${a.attemptNo}`}>
            <div className="flex flex-wrap items-center gap-compact">
                <Heading level={2}>{t('erp.filings.attempt.name', { no: a.attemptNo })}</Heading>
                <StatusBadge variant={attemptVariant(a.status)}>{t(`erp.filings.attemptStatus.${a.status}`)}</StatusBadge>
            </div>
            <p className="text-sm text-content-default">{t(`erp.filings.attempt.means.${a.status}`)}</p>
            {a.status === 'READY' && detail.handoffStopped && <InlineNotice variant="warning">{refusal(detail.handoffStopped)}</InlineNotice>}
            <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
                {facts.map((f) => (
                    <div key={f.label} className="min-w-0">
                        <dt className="text-content-muted">{f.label}</dt>
                        <dd className="break-words text-content-default">{f.value}</dd>
                    </div>
                ))}
            </dl>
            {offered.length > 0 && (
                <div className="flex flex-wrap gap-compact">
                    {offered.map((step, i) => (
                        <Button key={step} variant={i === 0 && step !== 'owner' ? 'secondary' : 'ghost'} size="sm" onClick={() => setAction(step)} id={`erp-attempt-${a.attemptNo}-${step}`}>
                            {t(`erp.filings.attempt.step.${step}`)}
                        </Button>
                    ))}
                </div>
            )}
            <AttemptEvents events={detail.events} nameOf={nameOf} />
            {(action === 'handOff' || action === 'uncertain' || action === 'signingRefused' || action === 'notSent' || action === 'receiptWithdrawn') && <AttemptStepModal {...modal} step={action} />}
            {(action === 'receipt' || action === 'decision') && <AttemptAnswerModal {...modal} answer={action} />}
            {action === 'owner' && <AttemptOwnerModal {...modal} />}
        </Card>
    );
}
