'use client';

/**
 * Preparing the files of an export, one short step at a time (Inflect
 * Business P26). Large files take many requests, and each says how far the
 * export has come. Nothing is lost when a step gets no answer or the page is
 * closed: the export keeps what was written and is continued from there.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { stockExportPath, type StockExportBuilt } from '@/lib/erp/costing/check-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useStockCheckRefusal } from './use-check-send';

export interface ExportBuildState {
    /** The export being prepared from this page; null while none is. */
    runningId: string | null;
    /** How far the last answer said it is. */
    rows: number;
    files: number;
    /** The export whose last step was refused or not answered, and why. */
    failure: { id: string; message: string } | null;
    run: (exportId: string) => Promise<void>;
}

export function useExportBuild(onSettled: (built: StockExportBuilt | null) => void): ExportBuildState {
    const apiUrl = useTenantApiUrl();
    const refusal = useStockCheckRefusal();
    const [runningId, setRunningId] = useState<string | null>(null);
    const [progress, setProgress] = useState({ rows: 0, files: 0 });
    const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);
    const mounted = useRef(true);
    const running = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    const run = useCallback(
        async (exportId: string) => {
            if (running.current) return;
            running.current = true;
            setRunningId(exportId);
            setProgress({ rows: 0, files: 0 });
            setFailure(null);
            let last: StockExportBuilt | null = null;
            while (mounted.current) {
                const answer = await erpSend<StockExportBuilt>(apiUrl(`${stockExportPath(exportId)}/parts`), {}, '');
                if (!mounted.current) break;
                if (!answer.ok) {
                    setFailure({ id: exportId, message: refusal(answer.status === 0 ? 'NO_ANSWER' : answer.reason) });
                    last = null;
                    break;
                }
                last = answer.body;
                setProgress({ rows: last.build.rows, files: last.build.filesRead });
                if (last.done || last.exportStatus !== 'BUILDING') break;
            }
            running.current = false;
            if (!mounted.current) return;
            setRunningId(null);
            onSettled(last);
        },
        [apiUrl, onSettled, refusal],
    );
    return { runningId, ...progress, failure, run };
}
