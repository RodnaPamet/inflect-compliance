'use client';

/**
 * The project page's "Time" action (Islestone module A20c; Islestone's
 * `components/time/ProjectTimeButton.tsx`, sub-phase 3.4d, same licensor): the
 * project's billable default and rates. The page renders it only for a person
 * who may see rates (`mayManageRates`, asked on the server).
 */
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';

const ProjectTimeDialog = dynamic(() => import('./ProjectTimeDialog').then((m) => m.ProjectTimeDialog), { ssr: false });

export function ProjectTimeButton({ projectId, projectName }: { projectId: string; projectName: string }) {
    const tOpen = useTranslations('modules.pm.time.projectTime');
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button id="pm-project-time" variant="secondary" size="sm" text={tOpen('open')} aria-label={tOpen('openNamed', { name: projectName })} onClick={() => setOpen(true)} />
            {open && <ProjectTimeDialog projectId={projectId} projectName={projectName} onClose={() => setOpen(false)} />}
        </>
    );
}
