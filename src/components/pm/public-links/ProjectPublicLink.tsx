'use client';

/**
 * A project page's word about its roadmap's public link (Islestone module 8.4e), in the
 * page header's actions: "Public until 3 March" to everybody who reads the project while
 * there is one, and "Share with a link" to whoever may make one. What there is, and
 * whether the reader may, is asked on the server (`getPublicLinkState`).
 */
import dynamic from 'next/dynamic';
import { useState } from 'react';

import type { PublicLinkState } from '@/lib/pm/public-links/types';

import { PROJECT_LINK_CLASS } from '../projects/project-link';
import { usePublicLink } from './use-public-link';

const PublicLinkDialog = dynamic(() => import('./PublicLinkDialog'), { ssr: false });

export function ProjectPublicLink({ projectId, projectName, state }: { projectId: string; projectName: string; state: PublicLinkState }) {
    const control = usePublicLink({ projectId }, state);
    const [open, setOpen] = useState(false);
    if (!control.shown) return null;
    return (
        <>
            <button type="button" id="pm-project-public-link" aria-haspopup="dialog" className={PROJECT_LINK_CLASS} onClick={() => setOpen(true)}>
                {control.label}
            </button>
            {open && <PublicLinkDialog of="roadmap" name={projectName} control={control} onClose={() => setOpen(false)} />}
        </>
    );
}
