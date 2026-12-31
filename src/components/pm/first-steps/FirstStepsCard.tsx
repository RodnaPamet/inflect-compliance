'use client';

/**
 * A workspace's first steps on My Work (Islestone module 8.2): a project, an
 * item, people, an import, a view, each ticked off once the thing exists. The
 * server page decides which steps this person sees and hands them over; without
 * any, the card is not there (`usecases/pm/first-steps.ts`).
 *
 * It is the product's one way of showing first steps, `ChecklistCard`. A step
 * leads to where the thing is made anyway: the project and item dialogs open
 * here, the others are links.
 *
 * Under the steps, for whoever may both make and delete it, stands the sample
 * project: made only by this button, in the language the person reads.
 */
import { FolderPlus } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';

import Link from '@/components/pm/links';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { ChecklistCard, type ChecklistStep } from '@/components/ui/checklist-card';
import { useToast } from '@/components/ui/hooks';
import type { FirstStepId, FirstStepsData } from '@/lib/pm/first-steps/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PM_SETTINGS_PAGES, refusalText, useSettingsApi } from '../settings/settings-data';

const ProjectCreateDialog = dynamic(() => import('../settings/ProjectCreateDialog').then((m) => m.ProjectCreateDialog), { ssr: false });

/** The steps taken on another page. */
const STEP_PAGES: Partial<Record<FirstStepId, string>> = {
    people: '/admin/members',
    import: PM_SETTINGS_PAGES.import,
    view: '/pm/work-items',
};

export interface FirstStepsCardProps {
    data: FirstStepsData;
    /** There is a project an item can go into; without one, the item step says that it comes second. */
    hasProject: boolean;
    /** Opens My Work's own "new work item" dialog. */
    onNewItem: () => void;
    /** The module's Teams settings, for a holder of `pm_admin.view`. */
    teamsHref?: string;
    /** This person may read goals, so the project dialog offers an initiative. */
    offerInitiative?: boolean;
}

export function FirstStepsCard({ data, hasProject, onNewItem, teamsHref, offerInitiative }: FirstStepsCardProps) {
    const t = useTranslations('modules.pm.firstSteps');
    const locale = useLocale();
    const router = useRouter();
    const tenantHref = useTenantHref();
    const toast = useToast();
    const { send } = useSettingsApi();
    const [closed, setClosed] = useState(false);
    const [creatingProject, setCreatingProject] = useState(false);
    const [busy, setBusy] = useState<'close' | 'sample' | null>(null);

    if (closed) return null;

    const close = async () => {
        setBusy('close');
        try {
            await send('POST', '/pm/first-steps/close');
            setClosed(true);
        } catch (err) {
            toast.error(refusalText(err, t('failed')));
        }
        setBusy(null);
    };
    const addSample = async () => {
        setBusy('sample');
        try {
            const made = await send<{ keyPrefix: string; name: string }>('POST', '/pm/sample-project', { language: locale === 'bg' ? 'bg' : 'en' });
            toast.success(t('sample.made', { name: made.name }));
            router.push(tenantHref(`/pm/projects/${made.keyPrefix}`));
        } catch (err) {
            toast.error(refusalText(err, t('failed')));
            setBusy(null);
        }
    };

    const actionOf = (id: FirstStepId): ChecklistStep['action'] => {
        const label = t(`steps.${id}.action`);
        const page = STEP_PAGES[id];
        if (page) return { label, href: tenantHref(page) };
        if (id === 'project') return { label, onClick: () => setCreatingProject(true) };
        return hasProject ? { label, onClick: onNewItem } : undefined;
    };
    const steps = data.steps.map(({ id, done }): ChecklistStep => ({
        id,
        done,
        label: t(`steps.${id}.label`),
        description: id === 'item' && !done && !hasProject ? t('steps.item.projectFirst') : t(`steps.${id}.description`),
        action: actionOf(id),
    }));

    return (
        <>
            <ChecklistCard
                title={t('title')}
                description={t('description')}
                headingAs="h2"
                steps={steps}
                progressLabel={t('progress', { done: steps.filter((s) => s.done).length, total: steps.length })}
                doneLabel={t('done')}
                headerAction={<Button variant="ghost" size="sm" text={t('close')} aria-label={t('closeLabel')} loading={busy === 'close'} disabled={busy !== null} onClick={() => void close()} />}
                footer={
                    data.offerSample ? (
                        <div className="mt-4 flex flex-col items-start gap-tight border-t border-border-subtle pt-4 sm:flex-row sm:items-center sm:justify-between">
                            <p className="min-w-0 text-sm text-content-muted sm:flex-1">{data.sampleKeyPrefix ? t('sample.there') : t('sample.offer')}</p>
                            {data.sampleKeyPrefix ? (
                                <Link href={tenantHref(`/pm/projects/${data.sampleKeyPrefix}`)} className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                                    {t('sample.open')}
                                </Link>
                            ) : (
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    icon={<FolderPlus className="size-4" aria-hidden />}
                                    text={t('sample.create')}
                                    loading={busy === 'sample'}
                                    disabled={busy !== null}
                                    onClick={() => void addSample()}
                                />
                            )}
                        </div>
                    ) : undefined
                }
                data-testid="pm-first-steps"
            />
            {creatingProject && (
                <ProjectCreateDialog open onOpenChange={setCreatingProject} teamsHref={teamsHref} offerInitiative={offerInitiative} onCreated={() => router.refresh()} />
            )}
        </>
    );
}
