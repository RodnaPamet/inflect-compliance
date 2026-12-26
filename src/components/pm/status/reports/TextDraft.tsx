'use client';

/**
 * The drafted text on a status report's draft (Islestone module 7.4d): the button and
 * what it says, over the sections; and under a section's field, that its text is a
 * model's, or the text that waits there because the field held a person's words.
 */
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TextLink } from '@/components/ui/text-link';
import type { StatusReportSectionKey, StatusReportTextOffer } from '@/lib/pm/status/report-types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import type { TextMark } from './text-draft';
import type { Says } from './use-text-draft';

export function TextDraftBar({
    offer,
    asking,
    says,
    held,
    figuresOutOfDate,
    disabled,
    onDraft,
    onTakeBack,
}: {
    offer: StatusReportTextOffer['offer'];
    asking: boolean;
    says: Says;
    /** Whether there is a draft to take back. */
    held: boolean;
    figuresOutOfDate: boolean;
    disabled: boolean;
    onDraft: () => void;
    onTakeBack: () => void;
}) {
    const t = useTranslations('modules.pm.statusReports');
    const tenantHref = useTenantHref();
    if (offer === null) return null;
    if (offer === 'SWITCHED_OFF') {
        return (
            <p className="text-sm text-content-muted" data-testid="pm-report-text-switched-off">
                {t('draft.ai.switchedOff')} <TextLink href={tenantHref('/admin/ai-features')}>{t('draft.ai.switchOn')}</TextLink>
            </p>
        );
    }
    const status = () => {
        if (asking) return t('draft.ai.waiting');
        if (says?.tone === 'done') return [...(says.filled > 0 ? [t('draft.ai.filled', { count: says.filled })] : []), ...(says.waits > 0 ? [t('draft.ai.waits', { count: says.waits })] : [])].join(' ');
        if (says?.tone === 'gone') return says.kept.length > 0 ? t('draft.ai.tookBackOnly', { sections: says.kept.map((key) => t(`sections.${key as StatusReportSectionKey}`)).join(', ') }) : t('draft.ai.takenBack');
        return '';
    };
    return (
        <div className="space-y-tight" data-testid="pm-report-text-draft">
            <div className="flex flex-wrap items-center gap-tight">
                <Button variant="secondary" size="sm" text={t('draft.ai.action')} loading={asking} disabled={asking || disabled || figuresOutOfDate} onClick={onDraft} />
                {held && !asking && <Button variant="ghost" size="sm" text={t('draft.ai.takeBack')} onClick={onTakeBack} />}
            </div>
            <p className="text-xs text-content-muted">{figuresOutOfDate ? t('draft.ai.figuresFirst') : t('draft.ai.hint')}</p>
            <p role="status" className="text-sm text-content-default empty:hidden">
                {status()}
            </p>
            {!asking && says?.tone === 'refused' && <InlineNotice variant="warning">{says.text}</InlineNotice>}
        </div>
    );
}

/** What stands under one section's field. */
export function DraftedText({ title, mark, offered, hidesOwn, onUse, onPutBack }: { /** The section's. */ title: string; mark: TextMark | null; offered: string | null; hidesOwn: boolean; onUse: () => void; onPutBack: () => void }) {
    const t = useTranslations('modules.pm.statusReports');
    return (
        <>
            {mark && (
                <p className="text-xs text-content-muted">
                    {t(mark.changed ? 'report.aiChanged' : 'report.aiWritten')} {mark.olderFigures && t('draft.ai.olderFigures')}
                </p>
            )}
            {hidesOwn && <Button variant="ghost" size="sm" text={t('draft.ai.putBack')} aria-label={t('draft.ai.putBackNamed', { section: title })} onClick={onPutBack} />}
            {offered !== null && (
                <div className="space-y-tight rounded-lg border border-border-subtle bg-bg-subtle p-3">
                    <p className="text-xs font-medium text-content-muted">{t('draft.ai.offered')}</p>
                    <p className="whitespace-pre-wrap wrap-anywhere text-sm text-content-default">{offered}</p>
                    <Button variant="secondary" size="sm" text={t('draft.ai.use')} aria-label={t('draft.ai.useNamed', { section: title })} onClick={onUse} />
                </div>
            )}
        </>
    );
}
