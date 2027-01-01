'use client';

/**
 * Bring one kind over (Inflect Business P27.1). The server takes a portion at
 * a time and says whether more is left, so the dialog asks again until none
 * is. What is done stays done: closing the window or losing an answer leaves
 * the rest to be continued.
 */
import { useEffect, useRef, useState } from 'react';
import { ProgressBar } from '@/components/ui/progress-bar';
import { InlineNotice } from '@/components/ui/inline-notice';
import { isOpeningKind, type MigrationKind } from '@/lib/erp/cutover/migration';
import { migrationPackPath, type MigrationPackWire, type MigrationPartWire } from '@/lib/erp/cutover/migration-ui';
import { ActModal } from '../../_shared/ActModal';
import { useErpT } from '../../_shared/use-erp-ui';
import { useMigrationSend } from '../use-migration-send';
import type { PackActs } from './PackClient';

export function LoadModal({ pack, kind, acts, onClose }: { pack: MigrationPackWire; kind: MigrationKind; acts: PackActs; onClose: () => void }) {
    const t = useErpT();
    const act = useMigrationSend(acts.stale);
    const opening = isOpeningKind(kind);
    const [start] = useState(() => pack.parts.find((p) => p.rowKind === kind));
    const [part, setPart] = useState<MigrationPartWire | null>(null);
    const [running, setRunning] = useState(false);
    const open = useRef(true);
    useEffect(() => {
        open.current = true;
        return () => {
            open.current = false;
        };
    }, []);

    async function load() {
        setRunning(true);
        // Held records are tried again once, at the start: a person asked for that by pressing the button.
        let retryHeld = !opening && (start?.held ?? 0) > 0 && part === null;
        let left = Number.POSITIVE_INFINITY;
        for (;;) {
            const done = await act.send<{ part: MigrationPartWire | null; more: boolean }>(`${migrationPackPath(pack.id)}/parts/${kind}/load`, retryHeld ? { retryHeld: true } : {});
            if (!done.ok) break;
            retryHeld = false;
            const now = done.body.part;
            setPart(now);
            if (!open.current) {
                acts.reread();
                return;
            }
            // A portion that moved nothing is not asked for again.
            if (!done.body.more || !now || now.waiting >= left) {
                acts.done(t('erp.migration.pack.loadedDone', { loaded: now?.loaded ?? 0, held: now?.held ?? 0 }));
                return;
            }
            left = now.waiting;
        }
        setRunning(false);
        acts.reread();
    }
    const total = start?.rowCount ?? 0;
    const through = part ? part.rowCount - part.waiting : 0;
    return (
        <ActModal
            id="erp-migration-load" title={opening ? t('erp.migration.load.titleOpening') : t('erp.migration.load.title', { kind: t(`erp.migration.kind.${kind}`) })}
            description={t(opening ? 'erp.migration.load.descriptionOpening' : 'erp.migration.load.description')} confirm={t(part ? 'erp.migration.load.again' : 'erp.migration.load.confirm')}
            dismiss={t('erp.migration.action.close')} act={{ saving: running, error: act.error }} onConfirm={() => void load()} onClose={onClose}
        >
            {!opening && (start?.held ?? 0) > 0 && !part && <InlineNotice variant="info" id="erp-migration-load-held">{t('erp.migration.load.heldAgain', { count: start?.held })}</InlineNotice>}
            {(running || part) && !opening && (
                <div className="space-y-tight">
                    <ProgressBar value={through} max={Math.max(total, 1)} aria-label={t('erp.migration.load.progressAria')} />
                    <p className="text-sm text-content-muted" id="erp-migration-load-progress">{t('erp.migration.load.progress', { done: through, count: total })}</p>
                </div>
            )}
        </ActModal>
    );
}
