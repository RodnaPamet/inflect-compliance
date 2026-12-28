'use client';

/**
 * Hear when a file sent in pieces has become its record, so a page that shows
 * such records reads them again. The person may have started it on another page.
 */
import { useEffect, useRef } from 'react';

import { onUploadSaved, type SavedUpload } from '@/lib/upload/any-size';

export function useUploadSaved(listener: (upload: SavedUpload) => void): void {
    const latest = useRef(listener);
    useEffect(() => {
        latest.current = listener;
    });
    useEffect(() => onUploadSaved((upload) => latest.current(upload)), []);
}
