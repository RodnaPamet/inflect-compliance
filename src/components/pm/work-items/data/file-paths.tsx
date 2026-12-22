'use client';

/**
 * Where a file's routes are (Islestone module A32c; Islestone's
 * `file-paths.tsx`, sub-phase 4.4c, same licensor): an item's file, or its
 * comment's, is read, allowed and checked again under `/pm/files/<id>`; a
 * page's under `/pm/pages/<pageId>/files/<id>`, and a check result's under
 * `/pm/checklist-records/<recordId>/files/<id>` (A32e), so that each route carries
 * its place's own key. The list and the preview read their paths from here, and a
 * page's panel and a check's evidence provide their own.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { fileReadPath, ITEM_FILES_PATH, pageFilesPath, recordFilesPath, type FileReadAs } from '@/lib/pm/files/attachments';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const FilesPath = createContext<string>(ITEM_FILES_PATH);

export function PageFilePaths({ pageId, children }: { pageId: string; children: ReactNode }) {
    return <FilesPath.Provider value={pageFilesPath(pageId)}>{children}</FilesPath.Provider>;
}

export function RecordFilePaths({ recordId, children }: { recordId: string; children: ReactNode }) {
    return <FilesPath.Provider value={recordFilesPath(recordId)}>{children}</FilesPath.Provider>;
}

export interface FileUrls {
    /** The bytes: a download, a preview or a thumbnail. */
    read: (attachmentId: string, as: FileReadAs) => string;
    /** A held file's two acts. */
    act: (attachmentId: string, act: 'allow' | 'recheck') => string;
}

export function useFileUrls(): FileUrls {
    const files = useContext(FilesPath);
    const apiUrl = useTenantApiUrl();
    return useMemo(
        () => ({
            read: (id, as) => apiUrl(fileReadPath(id, as, files)),
            act: (id, act) => apiUrl(`${files}/${encodeURIComponent(id)}/${act}`),
        }),
        [apiUrl, files],
    );
}
