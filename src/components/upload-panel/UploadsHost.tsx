'use client';

/**
 * Where the uploads panel lives: once, in the shell, so a large file stays in
 * sight while the person works on other pages.
 *
 * It ships with every page, so it holds nothing but the question whether there
 * is an upload to show. The panel and the sender load when there is one. Opened
 * on a page that was closed while files were on their way, it brings them back.
 *
 * `uploadsPaths` are the doors of this frame (`UploadDoor`): the staff's
 * `/api/t/<slug>/uploads` and, for an audit firm, its template files'; or the
 * client's own.
 */
import dynamic from 'next/dynamic';
import { useEffect, useSyncExternalStore } from 'react';

import { panelWanted, rememberedUploads, setUploadDoors, subscribePanelWanted } from '@/lib/upload/any-size';

const UploadsPanel = dynamic(() => import('./UploadsPanel').then((m) => m.UploadsPanel), { ssr: false });

const notOnTheServer = () => false;

export function UploadsHost({ uploadsPaths }: { uploadsPaths: readonly string[] }) {
    const wanted = useSyncExternalStore(subscribePanelWanted, panelWanted, notOnTheServer);
    // By their words, so a new list of the same doors asks nothing again.
    const key = uploadsPaths.join(' ');
    useEffect(() => {
        const paths = key.split(' ');
        setUploadDoors(paths);
        const begunHere = paths.filter((path) => rememberedUploads(path).length > 0);
        if (begunHere.length === 0) return;
        import('@/lib/upload/upload-queue')
            .then((queue) => Promise.all(begunHere.map((path) => queue.offerUnfinished(path))))
            // Offered again on the next page: the server still has them.
            .catch(() => undefined);
    }, [key]);
    return wanted ? <UploadsPanel /> : null;
}
