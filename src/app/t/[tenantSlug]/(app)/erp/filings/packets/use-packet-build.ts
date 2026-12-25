'use client';

/**
 * Preparing a filing packet, one short step at a time (Inflect Business P19).
 * A large file takes many requests, each naming the version the last one
 * returned. Nothing is lost when a step gets no answer or the page is closed:
 * the packet keeps what was built and is continued from there.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { filingPacketPath, type FilingPacketWire } from '@/lib/erp/filing/filing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useFilingRefusal } from '../use-filing-send';

type Built = Pick<FilingPacketWire, 'id' | 'version' | 'packetStatus'>;

export function usePacketBuild(onSettled: (packet: Built | null) => void) {
    const apiUrl = useTenantApiUrl();
    const refusal = useFilingRefusal();
    const [building, setBuilding] = useState(false);
    const [steps, setSteps] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const mounted = useRef(true);
    const running = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    /** Send `first`, then continue the packet it answers with until it is no longer being built. */
    const run = useCallback(
        async (path: string, body: Record<string, unknown>) => {
            if (running.current) return;
            running.current = true;
            setBuilding(true);
            setSteps(0);
            setError(null);
            let [to, send]: [string, Record<string, unknown>] = [path, body];
            let last: Built | null = null;
            while (mounted.current) {
                const answer = await erpSend<Built>(apiUrl(to), send, '');
                if (!mounted.current) break;
                if (!answer.ok) {
                    // Another window took a step: the list is read again and the packet goes on from there.
                    setError(refusal(answer.status === 0 ? 'NO_ANSWER' : answer.reason));
                    last = null;
                    break;
                }
                last = answer.body;
                setSteps((n) => n + 1);
                if (last.packetStatus !== 'BUILDING') break;
                [to, send] = [`${filingPacketPath(last.id)}/continue`, { expectedVersion: last.version }];
            }
            running.current = false;
            if (!mounted.current) return;
            setBuilding(false);
            onSettled(last);
        },
        [apiUrl, onSettled, refusal],
    );
    const resume = useCallback((packet: Built) => run(`${filingPacketPath(packet.id)}/continue`, { expectedVersion: packet.version }), [run]);
    return { building, steps, error, run, resume };
}
