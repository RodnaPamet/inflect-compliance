'use client';

/**
 * One change sent to the SAF-T API (Inflect Business P19), with every refusal
 * worded here. A record that moved on closes the form and is read again; any
 * other refusal stays in the form, and the same answers may be sent again,
 * because the server keeps an unchanged record as it is.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ApiClientError } from '@/lib/api-client';
import { erpSend } from '@/lib/erp/send-ui';
import type { FieldProblem } from '@/lib/erp/saft/profile-rules';
import { saftFieldKey, saftRefusalKey } from '@/lib/erp/saft/saft-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

type Details = Readonly<Record<string, unknown>> | null;
const PROBLEMS = ['REQUIRED', 'TOO_LONG', 'NOT_VALID'] as const;

/** What is wrong with one field, in words. */
export function useSaftProblem() {
    const t = useTranslations('modules.erp.saft');
    return useCallback(
        (problem: { code?: unknown; field?: unknown; max?: unknown }) => {
            const code = PROBLEMS.find((c) => c === problem.code) ?? 'NOT_VALID';
            const own = code === 'NOT_VALID' ? saftFieldKey(problem.field) : null;
            // A field with a rule of its own says the rule.
            if (own === 'ibans' || own === 'contactTelephone' || own === 'contactEmail' || own === 'parentsCompanyNumber' || own === 'identifierValue') return t(`problemOf.${own}`);
            return t(`problem.${code}`, { max: typeof problem.max === 'number' ? problem.max : 0 });
        },
        [t],
    );
}

export function useSaftRefusal() {
    const t = useTranslations('modules.erp.saft');
    const problem = useSaftProblem();
    return useCallback(
        (reason: string | null, details: Details = null): string => {
            if (reason === 'ERP_FIELD_INVALID') return t('fieldProblem', { field: t(`field.${saftFieldKey(details?.field)}`), problem: problem(details ?? {}) });
            const base = t(`refusal.${saftRefusalKey(reason)}`);
            return reason === 'ERP_SAFT_CODE_UNKNOWN' && typeof details?.sourceKey === 'string' ? `${details.sourceKey}: ${base}` : base;
        },
        [t, problem],
    );
}

/** The reason a read was refused with, if the server gave one. */
export function saftReadReason(error: unknown): string | null {
    const details = error instanceof ApiClientError ? error.details : null;
    const reason = details && typeof details === 'object' ? (details as { reason?: unknown }).reason : null;
    return typeof reason === 'string' ? reason : null;
}

export function useSaftSend(onStale: (details: Details) => void) {
    const apiUrl = useTenantApiUrl();
    const refusal = useSaftRefusal();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const send = useCallback(
        async <T,>(path: string, body: unknown): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '', 'PUT');
            setSaving(false);
            if (result.ok) return result.body;
            if (result.reason === 'ERP_STALE_VERSION') {
                onStale(result.details);
                return null;
            }
            const named = saftRefusalKey(result.reason) !== 'generic';
            setError(refusal(result.status === 0 ? 'NO_ANSWER' : !named && result.status === 403 ? 'FORBIDDEN' : result.reason, result.details));
            return null;
        },
        [apiUrl, onStale, refusal],
    );
    return { saving, error, setError, send };
}

/** The first field the shared rules refused, shown beside it until the form is sent again. */
export function useFieldProblem() {
    const words = useSaftProblem();
    const [problem, setProblem] = useState<FieldProblem | null>(null);
    const errorOf = useCallback(
        (field: string) => (problem && (problem.field === field || (field === 'ibans' && problem.field.startsWith('ibans.'))) ? words(problem) : undefined),
        [problem, words],
    );
    return { problem, setProblem, errorOf };
}
export type ErrorOf = (field: string) => string | undefined;
