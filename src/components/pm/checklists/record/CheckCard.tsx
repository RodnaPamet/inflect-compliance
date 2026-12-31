'use client';

/**
 * One check of a checklist record as a card (Islestone module A33c; Islestone's
 * `CheckCard.tsx`, same licensor; its owner decisions 469 and 476): the title, guidance
 * on demand, the three results as text buttons at least 44 pixels high, the remark, what
 * the result still needs, and the work item a Fail opened or linked. A result saves the
 * moment it is chosen; a remark a moment after typing stops. Another person's newer
 * result is shown beside one's own choice until the person picks.
 *
 * A result's files stand below the remark (A32e, `./EvidenceBlock.tsx`): open where the
 * check asks for evidence and has none yet, otherwise behind a button that counts them,
 * and loaded only then. Without attachments (`PM_FILES` closed) the card offers none.
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';

import Link from '@/components/pm/links';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@inflect/ui/components/ui/typography';
import { CHECK_REMARK_MAX, type CheckResultValueName, type ResultGap, type ChecklistRecordCheckData } from '@/lib/pm/checklists/record-types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import type { ResultBody, ResultConflict } from '../data/use-checklist-record';

const EvidenceBlock = dynamic(() => import('./EvidenceBlock').then((m) => m.EvidenceBlock), { ssr: false });

/** How long typing rests before a remark is saved. */
export const REMARK_PAUSE_MS = 1_500;

export interface CheckCardProps {
    recordId: string;
    /** Whether files can be attached at all (`ChecklistRecordData.files`). */
    files: boolean;
    check: ChecklistRecordCheckData;
    readOnly: boolean;
    saving: boolean;
    retrying: boolean;
    conflict: ResultConflict | null;
    nameOf: (userId: string | null) => string;
    onSave: (body: ResultBody) => void;
    /** Open the failure item's dialog for this check (a Fail that needs one, or "Open a work item"). */
    onFailureItem: (remark: string | null) => void;
    onKeepTheirs: () => void;
}

const GAP_KEY: Record<ResultGap, string> = {
    NEEDS_NEW_ANSWER: 'gap.NEEDS_NEW_ANSWER',
    WORK_ITEM_REQUIRED: 'gap.WORK_ITEM_REQUIRED',
    EVIDENCE_REQUIRED: 'gap.EVIDENCE_REQUIRED',
    EVIDENCE_CHECKING: 'gap.EVIDENCE_CHECKING',
    EVIDENCE_HELD: 'gap.EVIDENCE_HELD',
};

export function CheckCard({ recordId, files, check, readOnly, saving, retrying, conflict, nameOf, onSave, onFailureItem, onKeepTheirs }: CheckCardProps) {
    const t = useTranslations('modules.pm.checklists.record');
    const tenantHref = useTenantHref();
    const result = check.result;
    const [showGuidance, setShowGuidance] = useState(false);
    const [remarkOpen, setRemarkOpen] = useState(false);
    const [showEvidence, setShowEvidence] = useState(false);
    const [remark, setRemark] = useState(result?.remark ?? '');
    const dirty = useRef(false);
    const pause = useRef<ReturnType<typeof setTimeout> | null>(null);
    const stored = result?.remark ?? '';
    // Another person's remark replaces the box's text only while this person is not typing in it.
    useEffect(() => {
        if (!dirty.current) setRemark(stored);
    }, [stored]);
    useEffect(
        () => () => {
            if (pause.current) clearTimeout(pause.current);
        },
        [],
    );

    const remarkValue = (): string | null => (remark.trim() === '' ? null : remark);
    const saveRemark = () => {
        if (pause.current) clearTimeout(pause.current);
        pause.current = null;
        if (!result || !dirty.current) return;
        dirty.current = false;
        onSave({ value: result.value, remark: remarkValue() });
    };
    const choose = (value: CheckResultValueName) => {
        if (readOnly || value === result?.value) return;
        dirty.current = false;
        if (value === 'FAILED' && check.failNeedsWorkItem && !result?.workItem) onFailureItem(remarkValue());
        else onSave({ value, ...(result ? { remark: remarkValue() } : {}) });
    };

    const evidenceCount = result ? result.evidence.available + result.evidence.checking + result.evidence.held : 0;
    // Once open it stays: the first file attached must not close it.
    const evidenceAsked = files && !readOnly && result !== null && check.evidenceRequired && evidenceCount === 0;
    if (evidenceAsked && !showEvidence) setShowEvidence(true);

    const options = [
        { value: 'PASSED', label: t('value.PASSED'), id: `check-${check.id}-passed` },
        { value: 'FAILED', label: t('value.FAILED'), id: `check-${check.id}-failed` },
        ...(check.notApplicableAllowed || result?.value === 'NOT_APPLICABLE' ? [{ value: 'NOT_APPLICABLE', label: t('value.NOT_APPLICABLE'), id: `check-${check.id}-na`, disabled: !check.notApplicableAllowed }] : []),
    ].map((o) => ({ ...o, disabled: ('disabled' in o && o.disabled) || readOnly }));
    return (
        <ShadedRow as="li" id={`check-${check.id}`} className="scroll-mt-4 space-y-tight" data-testid="record-check" data-check-id={check.id} tabIndex={-1} aria-label={check.title}>
            <div className="flex items-start justify-between gap-tight">
                <Heading level={3} className="min-w-0 break-words">{check.title}</Heading>
                <span className="shrink-0 text-xs text-content-muted" role="status">
                    {retrying ? t('retrying') : saving ? t('saving') : ''}
                </span>
            </div>
            {(check.evidenceRequired || check.failNeedsWorkItem) && (
                <p className="text-xs text-content-muted">{[check.evidenceRequired ? t('rule.evidenceRequired') : null, check.failNeedsWorkItem ? t('rule.failNeedsWorkItem') : null].filter(Boolean).join(' · ')}</p>
            )}
            {check.guidance && (
                <div>
                    <Button variant="ghost" size="sm" text={showGuidance ? t('hideGuidance') : t('showGuidance')} aria-expanded={showGuidance} onClick={() => setShowGuidance((v) => !v)} />
                    {showGuidance && <p className="whitespace-pre-wrap text-sm text-content-default">{check.guidance}</p>}
                </div>
            )}
            <ToggleGroup
                ariaLabel={t('resultOf', { check: check.title })}
                options={options}
                selected={result?.value ?? null}
                selectAction={(v) => choose(v as CheckResultValueName)}
                className="w-full"
                optionClassName="min-h-11 flex-1 justify-center"
            />
            {result && (
                <p className="text-xs text-content-muted">{t('recordedBy', { name: nameOf(result.recordedByUserId), when: formatDateTime(result.recordedAt) })}</p>
            )}
            {conflict && result && (
                <div className="space-y-tight rounded-md border border-border-emphasis p-default" role="alert">
                    <p className="text-sm text-content-emphasis">
                        {t('conflict', { name: nameOf(result.recordedByUserId), theirs: t(`value.${result.value}`), mine: t(`value.${conflict.mine.value}`) })}
                    </p>
                    <div className="flex flex-wrap gap-tight">
                        <Button variant="secondary" className="min-h-11" text={t('keepTheirs')} onClick={onKeepTheirs} />
                        <Button variant="primary" className="min-h-11" text={t('useMine')} onClick={() => onSave(conflict.mine)} />
                    </div>
                </div>
            )}
            {result && result.gaps.length > 0 && (
                <ul className="space-y-tight text-sm text-content-error" aria-label={t('gapsOf', { check: check.title })}>
                    {result.gaps.map((g) => (
                        <li key={g}>{t(g === 'EVIDENCE_REQUIRED' && !files ? 'gap.EVIDENCE_CLOSED' : GAP_KEY[g])}</li>
                    ))}
                </ul>
            )}
            {result?.workItem && (
                <p className="text-sm text-content-default">
                    {result.workItemOpenedHere ? t('itemOpenedHere') : t('itemLinked')}{' '}
                    {result.workItem.key ? (
                        <Link className="text-content-emphasis underline" href={tenantHref(`/pm/work-items/${encodeURIComponent(result.workItem.key)}`)}>
                            {result.workItem.key} {result.workItem.title}
                        </Link>
                    ) : (
                        t('itemHidden')
                    )}
                </p>
            )}
            {result && !readOnly && result.value === 'FAILED' && !result.workItem && (
                <Button variant="secondary" className="min-h-11" text={t('openOrLinkItem')} aria-label={t('openOrLinkItemFor', { check: check.title })} onClick={() => onFailureItem(remarkValue())} />
            )}
            {result &&
                (remarkOpen || (readOnly && stored !== '') ? (
                    readOnly ? (
                        <p className="whitespace-pre-wrap text-sm text-content-default" data-testid="check-remark">
                            {stored}
                        </p>
                    ) : (
                        <Textarea
                            id={`remark-${check.id}`}
                            aria-label={t('remarkOf', { check: check.title })}
                            value={remark}
                            maxLength={CHECK_REMARK_MAX}
                            placeholder={t('remarkPlaceholder')}
                            onChange={(e) => {
                                dirty.current = true;
                                setRemark(e.target.value);
                                if (pause.current) clearTimeout(pause.current);
                                pause.current = setTimeout(saveRemark, REMARK_PAUSE_MS);
                            }}
                            onBlur={saveRemark}
                        />
                    )
                ) : (
                    !readOnly && <Button variant="ghost" size="sm" className="min-h-11" text={stored === '' ? t('addRemark') : t('editRemark')} aria-label={stored === '' ? t('addRemarkTo', { check: check.title }) : t('editRemarkTo', { check: check.title })} onClick={() => setRemarkOpen(true)} />
                ))}
            {files && result && !showEvidence && (evidenceCount > 0 || !readOnly) && (
                <Button
                    variant="ghost"
                    size="sm"
                    className="min-h-11"
                    text={evidenceCount > 0 ? t('evidence.show', { count: evidenceCount }) : t('evidence.add')}
                    aria-label={evidenceCount > 0 ? t('evidence.showOf', { count: evidenceCount, check: check.title }) : t('evidence.addTo', { check: check.title })}
                    onClick={() => setShowEvidence(true)}
                />
            )}
            {files && result && showEvidence && <EvidenceBlock recordId={recordId} checkId={check.id} checkTitle={check.title} />}
        </ShadedRow>
    );
}
