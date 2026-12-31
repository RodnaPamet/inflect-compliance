'use client';

/** One valuation as its page reads it (Infleqt Audit 7c): its listed items fifty at a time, and one thing done to it, sent once however often it is pressed. */
import { useCallback, useMemo, useRef, useState } from 'react';

import type { ResultRow, ResultsPageView, RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { apiGet, apiPost } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { refusedBecause } from '../../../datasets/_components/dataset-ui';
import { ANSWER_MS } from '../../counts/_components/count-ui';
import { itemsOfPath, runPath, useValuationWords, type Which } from '../_components/valuation-ui';

export interface RunAt {
    run: RunView;
    /** The run as an act left it. */
    onRun: (next: RunView) => void;
    /** Everything on the page. */
    readAgain: () => void;
}

/** What a page of listed rows is, of any calculation. */
interface PageOf<Row> {
    rows: Row[];
    nextAfter: string | null;
}
type Listed = { outcome: string; rank: number };

const withRow = <Row extends Listed, Page extends PageOf<Row>>(page: Page, row: Row): Page => ({ ...page, rows: page.rows.map((one) => (one.outcome === row.outcome && one.rank === row.rank ? row : one)) });

/** The listed rows of one outcome of a run, of a valuation unless said. */
export function useResults<Row extends Listed = ResultRow, Page extends PageOf<Row> = PageOf<Row> & Omit<ResultsPageView, 'rows'>>(runId: string, outcome: string, which: Which) {
    const apiUrl = useTenantApiUrl();
    const path = itemsOfPath(runId, outcome, which);
    const first = useTenantSWR<Page>(path, { keepPreviousData: false });
    const { mutate } = first;
    const [further, setFurther] = useState<{ path: string; pages: Page[] } | null>(null);
    const [state, setState] = useState<{ path: string; now: 'loading' | 'failed' } | null>(null);
    const pages = useMemo(() => (first.data ? [first.data, ...(further?.path === path ? further.pages : [])] : []), [first.data, further, path]);
    const rows = useMemo(() => pages.flatMap((page) => page.rows), [pages]);
    const next = pages.at(-1)?.nextAfter ?? null;
    const now = state?.path === path ? state.now : undefined;

    const more = useCallback(async () => {
        if (next === null || now === 'loading') return;
        setState({ path, now: 'loading' });
        try {
            const page = await apiGet<Page>(apiUrl(itemsOfPath(runId, outcome, which, next)));
            setFurther((known) => ({ path, pages: [...(known?.path === path ? known.pages : []), page] }));
            setState(null);
        } catch {
            setState({ path, now: 'failed' });
        }
    }, [apiUrl, runId, outcome, which, path, next, now]);
    /** A row as a decision left it. */
    const replace = useCallback(
        (row: Row) => {
            void mutate((page) => page && withRow<Row, Page>(page, row), { revalidate: false });
            setFurther((known) => known && { ...known, pages: known.pages.map((page) => withRow<Row, Page>(page, row)) });
        },
        [mutate],
    );
    const readAgain = useCallback(() => {
        setFurther(null);
        void mutate();
    }, [mutate]);
    return { rows, error: first.data ? undefined : first.error, loading: !first.data && !first.error, hasMore: next !== null, more, loadingMore: now === 'loading', moreFailed: now === 'failed', replace, readAgain };
}

/** What the page shows is no longer so. It is read again, and the person decides on what it says then. */
const STALE: ReadonlySet<string> = new Set(['DECISION_CHANGED', 'RESULTS_CHANGED', 'NOT_CONCLUDED', 'CONCLUSION_CHANGED', 'CONCLUSION_OUT_OF_DATE', 'ALREADY_REVIEWED', 'RUN_SET_ASIDE', 'AUDIT_CLOSED', 'CHECK_CHANGED', 'CUTOFF_SET_ASIDE']);

/** One act on a run, or on what `path` names (a cut-off test); its refusal is said in the words given, a valuation's unless said. */
export function useRunAct({ run, readAgain, refusal, path }: { run: { id: string }; readAgain: () => void; refusal?: (err: unknown) => string; path?: string }) {
    const words = useValuationWords();
    const say = refusal ?? words.refusal;
    const apiUrl = useTenantApiUrl();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<{ reason: string | null; text: string } | null>(null);
    const sent = useRef<{ body: string; key: string } | null>(null);
    const at = path ?? runPath(run.id);

    /** What was answered. Null: it was not done, and `error` says why. */
    const act = useCallback(
        async <T>(what: 'decisions' | 'conclusion' | 'review' | 'checks', body: object): Promise<T | null> => {
            // An answer that was lost on the way is asked for again with the same key.
            const said = JSON.stringify([what, body]);
            if (sent.current?.body !== said) sent.current = { body: said, key: crypto.randomUUID() };
            setBusy(true);
            setError(null);
            try {
                const answer = await apiPost<T>(apiUrl(`${at}/${what}`), { ...body, commandKey: sent.current.key }, undefined, { signal: AbortSignal.timeout(ANSWER_MS) });
                sent.current = null;
                return answer;
            } catch (err) {
                const reason = refusedBecause(err)?.reason ?? null;
                setError({ reason, text: say(err) });
                if (reason !== null && STALE.has(reason)) readAgain();
                return null;
            } finally {
                setBusy(false);
            }
        },
        [apiUrl, at, readAgain, say],
    );
    return { act, busy, error, clear: useCallback(() => setError(null), []) };
}
