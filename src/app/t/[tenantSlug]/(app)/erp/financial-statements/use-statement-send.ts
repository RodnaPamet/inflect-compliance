'use client';

/**
 * One change sent to the financial-statement API (Inflect Business P18.3),
 * with every refusal worded here. A version that moved on closes the dialog
 * and reads the page again; a refusal that says the record itself changed
 * keeps its sentence and reads the page behind it.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { erpSend } from '@/lib/erp/send-ui';
import {
    COMPARATIVE_PROBLEMS,
    PROFILE_PROBLEMS,
    STATEMENT_CHECKS,
    STATEMENT_REFUSALS,
    STATEMENT_REREAD_REFUSALS,
    statementCodeKey,
} from '@/lib/erp/statements/statements-ui';
import { REPORTING_COMPONENTS, SIGNER_ROLES } from '@/lib/erp/statements/profile';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

type Details = Readonly<Record<string, unknown>> | null;

const textsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** A refusal's sentence, by its reason and details. `lineLabel` names a statement line. */
export function useStatementRefusal(lineLabel?: (line: string) => string | null) {
    const t = useTranslations('modules.erp.financialStatements');
    return useCallback(
        (reason: string | null, details: Details = null): string => {
            const component = (code: unknown) => t(`component.${statementCodeKey(REPORTING_COMPONENTS, code)}`);
            const base = t(`refusal.${statementCodeKey(STATEMENT_REFUSALS, reason)}`);
            switch (reason) {
                case 'ERP_REPORTING_PROFILE_INVALID': {
                    const problem = t(`profileProblem.${statementCodeKey(PROFILE_PROBLEMS, details?.problem)}`);
                    return details?.component ? `${component(details.component)}: ${problem}` : problem;
                }
                case 'ERP_STATEMENT_COMPARATIVE_INVALID': {
                    const problem = t(`comparativeProblem.${statementCodeKey(COMPARATIVE_PROBLEMS, details?.problem)}`);
                    const line = typeof details?.line === 'string' ? (lineLabel?.(details.line) ?? null) : null;
                    return line ? `${line}: ${problem}` : problem;
                }
                case 'ERP_STATEMENTS_BLOCKED': {
                    const checks = textsOf(details?.checks).map((c) => t(`check.${statementCodeKey(STATEMENT_CHECKS, c)}`));
                    return checks.length > 0 ? `${base} ${checks.join('; ')}.` : base;
                }
                case 'ERP_PUBLICATION_UNSIGNED': {
                    const roles = textsOf(details?.missing).map((r) => t(`signer.${statementCodeKey(SIGNER_ROLES, r)}`));
                    return roles.length > 0 ? `${base} ${t('missingList', { list: roles.join(', ') })}` : base;
                }
                case 'ERP_PUBLICATION_ATTACHMENTS': {
                    const missing = textsOf(details?.missing).map(component);
                    return missing.length > 0 ? `${base} ${t('missingList', { list: missing.join(', ') })}` : base;
                }
                default:
                    return base;
            }
        },
        [t, lineLabel],
    );
}

export function useStatementSend({
    onStale,
    onReread,
    lineLabel,
}: {
    /** The version on screen is an old one: close, read again and ask the person to act again. */
    onStale: () => void;
    /** The refusal says the record changed: read it again behind the sentence. */
    onReread?: () => void;
    lineLabel?: (line: string) => string | null;
}) {
    const apiUrl = useTenantApiUrl();
    const refusal = useStatementRefusal(lineLabel);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const send = useCallback(
        async <T,>(path: string, body: unknown, method: 'POST' | 'PATCH' = 'POST'): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '', method);
            setSaving(false);
            if (result.ok) return result.body;
            if (result.reason === 'ERP_STALE_VERSION') {
                onStale();
                return null;
            }
            // No answer at all: the same command may be sent again as it is.
            setError(refusal(result.status === 0 ? 'NO_ANSWER' : result.reason, result.details));
            if (result.reason && STATEMENT_REREAD_REFUSALS.has(result.reason)) onReread?.();
            return null;
        },
        [apiUrl, onStale, onReread, refusal],
    );
    return { saving, error, setError, send };
}
