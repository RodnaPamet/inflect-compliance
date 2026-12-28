'use client';

/**
 * A record's move onto the checklist's newer version (Islestone module A33c;
 * Islestone's `MoveDialog.tsx`, its owner decision 468, same licensor): the preview
 * first (what is carried, what is new, what the version dropped, which results need a
 * new answer, and every sign-off the move would withdraw, named), then the
 * confirmation, sent at once: it is not a delete. A section that newly asks for a
 * sign-off, or whose signer is gone, needs one named here.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Modal } from '@/components/ui/modal';
import { Heading } from '@inflect/ui/components/ui/typography';
import { memberLabel, useMembersOf } from '@/components/pm/work-items/data/use-work-config';
import type { MovePreviewData, ChecklistRecordData } from '@/lib/pm/checklists/record-types';

import { useChecklistRecordWrites, recordRefusal } from '../data/use-checklist-record';

export function MoveDialog({ record, open, onOpenChange }: { record: ChecklistRecordData; open: boolean; onOpenChange: (open: boolean) => void }) {
    const t = useTranslations('modules.pm.checklists.record.move');
    const tValue = useTranslations('modules.pm.checklists.record');
    const toast = useToast();
    const writes = useChecklistRecordWrites();
    const to = record.newerVersionNumber;
    const [preview, setPreview] = useState<MovePreviewData | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [signers, setSigners] = useState<Record<string, string>>({});
    const [moving, setMoving] = useState(false);
    const { previewMove } = writes;
    const needsSigner = (preview?.signOffs.signerRequired.length ?? 0) > 0;
    const { members } = useMembersOf(record.projectId, open && needsSigner);
    const memberOptions = useMemo<ComboboxOption[]>(() => members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id })), [members]);

    useEffect(() => {
        if (!open || to === null) return;
        let live = true;
        previewMove(record.id, to).then(
            (p) => live && setPreview(p),
            (err) => live && setFailed(recordRefusal(err, t('previewFailed'))),
        );
        return () => {
            live = false;
        };
    }, [open, to, record.id, previewMove, t]);

    if (to === null) return null;
    const nameOf = (id: string | null) => (id ? (preview?.people[id] ?? t('formerMember')) : t('nobody'));
    const missingSigner = preview ? preview.signOffs.signerRequired.some((s) => !signers[s.sectionKey]) : true;

    async function confirm() {
        if (!preview || to === null) return;
        setMoving(true);
        try {
            await writes.move(record, { toVersionNumber: to, withdrawSignOffs: preview.signOffs.withdrawn.length > 0, ...(needsSigner ? { signers } : {}) });
            toast.success(t('moved', { number: to }));
            onOpenChange(false);
        } catch (err) {
            setFailed(recordRefusal(err, t('failed')));
        } finally {
            setMoving(false);
        }
    }

    return (
        <Modal showModal={open} setShowModal={(v) => onOpenChange(typeof v === 'function' ? v(open) : v)} title={t('title', { number: to })} description={t('description', { from: record.versionNumber, to })}>
            <Modal.Header title={t('title', { number: to })} description={t('description', { from: record.versionNumber, to })} />
            <Modal.Body>
                <div className="space-y-default" data-testid="move-preview">
                    {failed && (
                        <p className="text-sm text-content-error" role="alert">
                            {failed}
                        </p>
                    )}
                    {!preview && !failed && <p className="text-sm text-content-muted">{t('loading')}</p>}
                    {preview && (
                        <>
                            <p className="text-sm text-content-default">{t('carried', { count: preview.carried })}</p>
                            {preview.newChecks.length > 0 && (
                                <section className="space-y-tight">
                                    <Heading level={3}>{t('newChecks', { count: preview.newChecks.length })}</Heading>
                                    <ul className="list-disc pl-5 text-sm text-content-default">
                                        {preview.newChecks.map((c) => (
                                            <li key={c.checkId}>{c.title}</li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                            {preview.needsNewAnswer.length > 0 && (
                                <section className="space-y-tight">
                                    <Heading level={3}>{t('needsNewAnswer', { count: preview.needsNewAnswer.length })}</Heading>
                                    <ul className="list-disc pl-5 text-sm text-content-default">
                                        {preview.needsNewAnswer.map((c) => (
                                            <li key={c.checkId}>{c.title}</li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                            {preview.removed.length > 0 && (
                                <section className="space-y-tight">
                                    <Heading level={3}>{t('removed', { count: preview.removed.length })}</Heading>
                                    <p className="text-sm text-content-muted">{t('removedHint')}</p>
                                    <ul className="list-disc pl-5 text-sm text-content-default">
                                        {preview.removed.map((r) => (
                                            <li key={r.resultId}>
                                                {r.title} ({tValue(`value.${r.value}`)})
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                            {preview.signOffs.carried.length > 0 && (
                                <section className="space-y-tight">
                                    <Heading level={3}>{t('signOffsCarried', { count: preview.signOffs.carried.length })}</Heading>
                                    <ul className="list-disc pl-5 text-sm text-content-default">
                                        {preview.signOffs.carried.map((s) => (
                                            <li key={s.sectionKey}>{s.title}</li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                            {preview.signOffs.withdrawn.length > 0 && (
                                <section className="space-y-tight rounded-md border border-border-emphasis p-default" role="alert">
                                    <Heading level={3}>{t('signOffsWithdrawn', { count: preview.signOffs.withdrawn.length })}</Heading>
                                    <p className="text-sm text-content-default">{t('signOffsWithdrawnHint')}</p>
                                    <ul className="list-disc pl-5 text-sm text-content-default">
                                        {preview.signOffs.withdrawn.map((s) => (
                                            <li key={s.sectionKey}>{t('withdrawnLine', { section: s.title, name: nameOf(s.signerUserId) })}</li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                            {preview.signOffs.signerRequired.map((s) => (
                                <FormField key={s.sectionKey} label={t('signerFor', { section: s.title })} required>
                                    <Combobox
                                        id={`move-signer-${s.sectionKey}`}
                                        selected={memberOptions.find((o) => o.value === signers[s.sectionKey]) ?? null}
                                        setSelected={(o) => setSigners((cur) => (o ? { ...cur, [s.sectionKey]: o.value } : Object.fromEntries(Object.entries(cur).filter(([k]) => k !== s.sectionKey))))}
                                        options={memberOptions}
                                        placeholder={t('pickSigner')}
                                    />
                                </FormField>
                            ))}
                        </>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="secondary" className="min-h-11" text={t('cancel')} onClick={() => onOpenChange(false)} />
                    <Button
                        variant="primary"
                        className="min-h-11"
                        text={preview && preview.signOffs.withdrawn.length > 0 ? t('confirmWithdraw', { number: to, count: preview.signOffs.withdrawn.length }) : t('confirm', { number: to })}
                        disabled={!preview || missingSigner}
                        loading={moving}
                        onClick={() => void confirm()}
                    />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
