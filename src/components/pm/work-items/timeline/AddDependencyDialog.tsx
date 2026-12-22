'use client';

/**
 * A link drawn between two bars asks "WEB-1 blocks WEB-2?" first (Islestone
 * module A15; in Islestone's `TimelineDependencies.tsx`, same licensor; its
 * decision 195): confirming calls the relation route, whose graph lock refuses
 * a cycle (409 `RELATION_WOULD_CYCLE`), and the refusal is shown here. The
 * link appears only after the server accepts.
 */
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import type { TimelineRow } from '@/lib/pm/work-items/timeline';

export const itemLabel = (r: Pick<TimelineRow, 'key' | 'title'>) => `${r.key} ${r.title}`;

export function AddDependencyDialog({
    from,
    to,
    onAdd,
    onClose,
}: {
    from: Pick<TimelineRow, 'id' | 'key' | 'title'>;
    to: Pick<TimelineRow, 'id' | 'key' | 'title'>;
    /** Resolves `null` when the server accepted, else the refusal to show. */
    onAdd: (fromId: string, toId: string) => Promise<string | null>;
    onClose: () => void;
}) {
    const tAdd = useTranslations('modules.pm.workItems.timeline.dependency');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const failure = await onAdd(from.id, to.id);
        setBusy(false);
        if (failure) setError(failure);
        else onClose();
    };
    return (
        <Modal
            showModal
            setShowModal={(v) => {
                const next = typeof v === 'function' ? v(true) : v;
                if (!next) onClose();
            }}
            title={tAdd('addTitle')}
            onClose={onClose}
        >
            <Modal.Header title={tAdd('addTitle')} />
            <Modal.Form onSubmit={submit}>
                <Modal.Body>
                    <p className="text-sm" data-testid="pm-add-dependency-question">
                        {tAdd('question', { from: from.key, to: to.key })}
                    </p>
                    <p className="mt-tight text-xs text-content-muted">{tAdd('explain', { from: itemLabel(from), to: itemLabel(to) })}</p>
                    {error && (
                        <p role="alert" className="mt-default text-sm text-content-error">
                            {error}
                        </p>
                    )}
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button type="button" variant="secondary" text={tAdd('cancel')} onClick={onClose} />
                        <Button id="pm-add-dependency-confirm" type="submit" variant="primary" text={tAdd('confirm')} disabled={busy} />
                    </Modal.Actions>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
