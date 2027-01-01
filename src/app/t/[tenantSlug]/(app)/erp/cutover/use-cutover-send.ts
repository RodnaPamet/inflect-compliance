'use client';

/**
 * The words every dialog of the move to ERP shares (Inflect Business P27): a
 * checklist line's name, a refusal's sentence with what it names, and how a
 * change is sent. One request at a time; a record that changed meanwhile goes
 * back to the page, which reads it again and lets the person act again.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
    CUTOVER_CAPACITIES, CUTOVER_DRILL_CODES, CUTOVER_ITEM_CODES, CUTOVER_SERVICES, cutoverRefusalKey, cutoverRefusalNames, FIGURE_SECTIONS, knownOr, LIVE_EFFECTS,
    openLine, type RefusalNames,
} from '@/lib/erp/cutover/cutover-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** A checklist line's name: "Service tested and signed off: SAF-T". */
export function useLineName(): (code: string, subject: string) => string {
    const t = useTranslations('modules');
    return useCallback(
        (code: string, subject: string) => {
            const line = t(`erp.cutover.item.${knownOr(CUTOVER_ITEM_CODES, code)}`);
            if (subject === '') return line;
            const about = code === 'DRILL' ? t(`erp.cutover.drill.${knownOr(CUTOVER_DRILL_CODES, subject)}`) : t(`erp.cutover.service.${knownOr(CUTOVER_SERVICES, subject)}`);
            return `${line}: ${about}`;
        },
        [t],
    );
}

/** A refusal's sentence, with the lines, figures, people or month it names. */
export function useCutoverRefusal() {
    const t = useTranslations('modules');
    const lineName = useLineName();
    return useCallback(
        (reason: string | null, details: Readonly<Record<string, unknown>> | null = null): string => {
            const said = t(`erp.cutover.refusal.${cutoverRefusalKey(reason)}`);
            const named: RefusalNames = cutoverRefusalNames(details);
            if (!named) return said;
            const word = (code: string): string => {
                switch (named.of) {
                    case 'items': {
                        const line = openLine(code);
                        return lineName(line.code, line.subject);
                    }
                    case 'sections':
                        return t(`erp.cutover.section.${knownOr(FIGURE_SECTIONS, code)}`);
                    case 'services':
                        return t(`erp.cutover.service.${knownOr(CUTOVER_SERVICES, code)}`);
                    case 'missing':
                        return t(`erp.cutover.capacity.${knownOr(CUTOVER_CAPACITIES, code)}`);
                    case 'effect':
                        return t(`erp.cutover.live.${knownOr(LIVE_EFFECTS, code)}`);
                    default:
                        return code;
                }
            };
            return `${said} ${t('erp.cutover.refusalNames', { names: named.codes.map(word).join(', ') })}`;
        },
        [t, lineName],
    );
}

export interface CutoverSend {
    saving: boolean;
    error: string | null;
    setError: (message: string | null) => void;
    /** The answer, or null when it was refused: the sentence is then in `error`. */
    send: <T>(path: string, body: unknown) => Promise<T | null>;
}

/** `onRefused` hears every other refusal too, for a page that reads again what the refused act recorded. */
export function useCutoverSend(onStale: () => void, onRefused?: (reason: string | null) => void): CutoverSend {
    const apiUrl = useTenantApiUrl();
    const refusal = useCutoverRefusal();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const send = useCallback(
        async <T,>(path: string, body: unknown): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '', 'POST');
            setSaving(false);
            if (result.ok) return result.body;
            if (result.reason === 'ERP_STALE_VERSION') onStale();
            else {
                // No answer at all: the same command may be sent again as it is.
                setError(refusal(result.status === 0 ? 'NO_ANSWER' : result.reason, result.details));
                onRefused?.(result.reason);
            }
            return null;
        },
        [apiUrl, onStale, onRefused, refusal],
    );
    return { saving, error, setError, send };
}
