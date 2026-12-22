'use client';

/**
 * A project's time settings (Islestone module A20c; Islestone's
 * `components/time/ProjectTimeDialog.tsx`, sub-phase 3.4d, same licensor; its
 * owner decisions 271 to 273): whether its new time is billable, and its
 * hourly rates. Loaded when it opens, and offered only to a person the server
 * lets see rates.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Modal } from '@/components/ui/modal';
import { Switch } from '@/components/ui/switch';
import { Heading } from '@inflect/ui/components/ui/typography';

import { RateHistory } from './RateHistory';
import { useBillableRates, useProjectForTime, useTimesheetWrites } from './use-timesheets';

export function ProjectTimeDialog({ projectId, projectName, onClose }: { projectId: string; projectName: string; onClose: () => void }) {
    const t = useTranslations('modules.pm.time.projectTime');
    const project = useProjectForTime(projectId);
    const book = useBillableRates();
    const writes = useTimesheetWrites();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const toggle = async (next: boolean) => {
        if (!project.data) return;
        setSaving(true);
        setError(await writes.setBillableDefault(project.data, next));
        setSaving(false);
    };

    const title = t('title', { name: projectName });
    return (
        <Modal
            showModal
            setShowModal={(v) => {
                if (!(typeof v === 'function' ? v(true) : v)) onClose();
            }}
            title={title}
            onClose={onClose}
        >
            <Modal.Header title={title} description={t('description')} />
            <Modal.Body>
                <div className="space-y-default">
                    {(project.error || book.error) && (
                        <p role="alert" className="text-sm text-content-error">
                            {t('loadFailed')}
                        </p>
                    )}
                    {project.data && (
                        <div className="flex items-start justify-between gap-default">
                            <div>
                                <p className="text-sm font-medium text-content-emphasis">{t('billableByDefault')}</p>
                                <p className="text-xs text-content-muted">{t('billableByDefaultHint')}</p>
                            </div>
                            <Switch id="pm-project-billable-default" checked={project.data.timeBillableByDefault} disabled={saving} onCheckedChange={(v) => void toggle(v)} aria-label={t('billableByDefault')} />
                        </div>
                    )}
                    {error && (
                        <p role="alert" className="text-sm text-content-error">
                            {error}
                        </p>
                    )}
                    {book.data && (
                        <div className="space-y-tight">
                            <Heading level={3}>{t('rates')}</Heading>
                            <p className="text-xs text-content-muted">{t('ratesHint')}</p>
                            <RateHistory idPrefix="pm-project" scope={{ level: 'PROJECT', projectId }} rates={book.data.rates} currency={book.data.currency} today={book.data.today} label={projectName} />
                        </div>
                    )}
                </div>
            </Modal.Body>
        </Modal>
    );
}
