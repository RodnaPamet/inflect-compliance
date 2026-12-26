'use client';

/**
 * Where the uploads panel lives: once, in the shell, so a large file stays in
 * sight while the person works on other pages.
 *
 * It ships with every page, so it holds nothing but the question whether there
 * is an upload to show. The panel and the sender load when there is one. Opened
 * on a page that was closed while files were on their way, it brings them back.
 *
 * `uploadsPath` is the door of this frame (`UploadDoor`): the staff's
 * `/api/t/<slug>/uploads`, or another frame's own.
 */
import dynamic from 'next/dynamic';
import { useEffect, useSyncExternalStore } from 'react';

import { panelWanted, rememberedUploads, subscribePanelWanted } from '@/lib/upload/any-size';

const UploadsPanel = dynamic(() => import('./UploadsPanel').then((m) => m.UploadsPanel), { ssr: false });

const notOnTheServer = () => false;

export function UploadsHost({ uploadsPath }: { uploadsPath: string }) {
    const wanted = useSyncExternalStore(subscribePanelWanted, panelWanted, notOnTheServer);
    useEffect(() => {
        if (rememberedUploads(uploadsPath).length === 0) return;
        import('@/lib/upload/upload-queue')
            .then((queue) => queue.offerUnfinished(uploadsPath))
            // Offered again on the next page: the server still has them.
            .catch(() => undefined);
    }, [uploadsPath]);
    return wanted ? <UploadsPanel /> : null;
}
