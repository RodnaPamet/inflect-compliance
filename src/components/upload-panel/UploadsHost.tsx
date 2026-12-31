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
import { useTranslations } from 'next-intl';
import { useEffect, useSyncExternalStore } from 'react';

import { panelWanted, rememberedUploads, setNotLoadedWords, setUploadDoors, subscribePanelWanted } from '@/lib/upload/any-size';

const TRY_AGAIN_MS = 5000;

/** Asked for until it loads: a line that dropped as a file started must not take the page with it. */
async function loadPanel() {
    for (;;) {
        try {
            return (await import('./UploadsPanel')).UploadsPanel;
        } catch {
            await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS));
        }
    }
}

const UploadsPanel = dynamic(loadPanel, { ssr: false });

const notOnTheServer = () => false;

export function UploadsHost({ uploadsPaths }: { uploadsPaths: readonly string[] }) {
    const wanted = useSyncExternalStore(subscribePanelWanted, panelWanted, notOnTheServer);
    // By their words, so a new list of the same doors asks nothing again.
    const key = uploadsPaths.join(' ');
    const notLoaded = useTranslations('uploads')('notLoaded');
    useEffect(() => setNotLoadedWords(notLoaded), [notLoaded]);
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
