'use client';

/**
 * What this workspace is (Inflect Business P27.2): a rehearsal, the company's
 * own, or one that is still empty and may be made a rehearsal. Making it one
 * is asked twice, because it can never be undone.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useToast } from '@/components/ui/hooks';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { REHEARSAL_PATH, type RehearsalWire } from '@/lib/erp/cutover/parallel-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { useParallelSend } from './use-parallel-send';

export function RehearsalCard({ state, hasBooks, refresh }: { state: RehearsalWire; hasBooks: boolean; refresh: () => void }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const [asking, setAsking] = useState(false);
    const { saving, error, setError, send } = useParallelSend(refresh);
    const standing = state.rehearsal ? 'marked' : hasBooks ? 'real' : 'empty';

    async function mark() {
        if (!(await send(REHEARSAL_PATH, {}))) return;
        setAsking(false);
        toast.success(t('erp.parallel.rehearsal.done'));
        refresh();
    }

    return (
        <Card density="compact" id="erp-rehearsal">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <div className="min-w-0 flex-1 basis-64 space-y-tight text-sm">
                    <div className="flex flex-wrap items-center gap-compact">
                        <Heading level={3}>{t(`erp.parallel.rehearsal.${standing}.name`)}</Heading>
                        {state.markedAt && <StatusBadge variant="info">{t('erp.parallel.rehearsal.since', { day: formatDate(state.markedAt) })}</StatusBadge>}
                    </div>
                    <p className="text-content-muted">{t(`erp.parallel.rehearsal.${standing}.about`)}</p>
                    {standing === 'empty' && <p className="text-content-default">{t(state.can.mark ? 'erp.parallel.rehearsal.empty.forever' : 'erp.parallel.rehearsal.empty.ownerOnly')}</p>}
                </div>
                {state.can.mark && (
                    <Button variant="secondary" onClick={() => setAsking(true)} id="erp-rehearsal-mark">
                        {t('erp.parallel.rehearsal.mark')}
                    </Button>
                )}
            </div>
            {asking && (
                <CloseFormModal
                    id="erp-rehearsal-ask"
                    title={t('erp.parallel.rehearsal.askTitle')}
                    description={t('erp.parallel.rehearsal.askDescription')}
                    confirmLabel={t('erp.parallel.rehearsal.mark')}
                    destructive
                    saving={saving}
                    error={error}
                    onClose={() => {
                        setAsking(false);
                        setError(null);
                    }}
                    onConfirm={() => void mark()}
                >
                    <ul className="list-disc space-y-tight pl-5 text-sm text-content-default">
                        {(['never', 'test', 'nothingLeaves', 'realElsewhere'] as const).map((point) => (
                            <li key={point}>{t(`erp.parallel.rehearsal.point.${point}`)}</li>
                        ))}
                    </ul>
                </CloseFormModal>
            )}
        </Card>
    );
}
