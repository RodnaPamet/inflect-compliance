'use client';

/**
 * What was frozen, each time (Inflect Business P18). A frozen set of figures
 * is never changed: freezing again adds another, and each opens with what
 * moved since the one before it.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { isWorkingClose, type CloseRunWire } from '@/lib/erp/close/close-ui';
import { SnapshotSheet } from './SnapshotSheet';
import type { ClosePersonName } from '../use-people';

export function RunSnapshots({ run, nameOf }: { run: CloseRunWire; nameOf: ClosePersonName }) {
    const t = useTranslations('modules');
    const [openNo, setOpenNo] = useState<number | null>(null);
    const rows = [...run.snapshots].sort((a, b) => b.snapshotNo - a.snapshotNo);
    return (
        <div className="space-y-default" id="erp-close-snapshots">
            <p className="text-sm text-content-muted">{t('erp.close.frozen.intro')}</p>
            {isWorkingClose(run.closeStatus) && rows.length > 0 && run.frozenIsCurrent !== true && (
                <InlineNotice variant="warning" id="erp-close-snapshots-moved">
                    {t('erp.close.wait.FREEZE_AGAIN')}
                </InlineNotice>
            )}
            {rows.length === 0 ? (
                <InlineEmptyState title={t('erp.close.frozen.noSnapshots')} description={t('erp.close.frozen.noSnapshotsDesc')} />
            ) : (
                <ul className="space-y-compact text-sm">
                    {rows.map((s) => (
                        <ShadedRow as="li" key={s.snapshotNo} className="flex flex-wrap items-center justify-between gap-compact">
                            <span className="flex min-w-0 flex-wrap items-center gap-compact">
                                <span className="font-medium text-content-emphasis">{t('erp.close.frozen.name', { no: s.snapshotNo })}</span>
                                {s.snapshotNo === run.snapshotNo && <StatusBadge variant="info">{t('erp.close.frozen.newest')}</StatusBadge>}
                                <span className="text-content-muted">{t('erp.close.frozen.by', { name: nameOf(s.frozenByUserId, 'by'), when: formatDateTime(s.createdAt) })}</span>
                            </span>
                            <Button variant="secondary" size="sm" onClick={() => setOpenNo(s.snapshotNo)} id={`erp-close-snapshot-${s.snapshotNo}`}>
                                {t('erp.close.frozen.open')}
                            </Button>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {openNo !== null && <SnapshotSheet key={openNo} run={run} snapshotNo={openNo} onClose={() => setOpenNo(null)} />}
        </div>
    );
}
