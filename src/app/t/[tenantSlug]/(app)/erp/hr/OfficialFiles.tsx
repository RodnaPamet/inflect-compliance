'use client';

/**
 * The official files of one record (Inflect Business P32): what can be written
 * now, what was written before, and why a file was refused. A file is saved on
 * the person's computer; loading it into the authority's own program, signing
 * and uploading it are theirs.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { missingIn, officialFilePath, problemsIn, type OfficialFileChoice, type OfficialFileView } from '@/lib/erp/official/official-ui';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { HrSendResult } from './send';
import { useHrSend, useHrT } from './use-hr-ui';

const SHOWN_PROBLEMS = 20;

export function OfficialFiles({ files, choices, program, onWritten, fieldName = (field) => field, settled = false, id = 'erp-official', level = 2 }: {
    files: readonly OfficialFileView[];
    /** Empty for somebody who may not write one: they still see the kept files. */
    choices: readonly OfficialFileChoice[];
    /** Whose program a file is loaded into first. */
    program: 'NAP' | 'NOI';
    onWritten: () => void;
    /** What a field of this file is called on the screens; its own name when left out. */
    fieldName?: (field: string) => string;
    /** The authority has answered this record: its files are kept, and how to try one is no longer the question. */
    settled?: boolean;
    /** One of its own where a page shows several. */
    id?: string;
    level?: 2 | 3;
}) {
    const t = useHrT();
    const send = useHrSend();
    const apiUrl = useTenantApiUrl();
    const [busy, setBusy] = useState<string | null>(null);
    const [refusal, setRefusal] = useState<Extract<HrSendResult, { ok: false }> | null>(null);

    async function download(file: OfficialFileView) {
        const failed = (status: number) => setRefusal({ ok: false, message: t('erp.official.downloadFailed'), status, reason: null, details: null });
        try {
            const res = await fetch(apiUrl(officialFilePath(file.id)));
            if (res.ok) saveBlob(await res.blob(), file.name);
            else failed(res.status);
        } catch {
            failed(0);
        }
    }
    async function write(choice: OfficialFileChoice) {
        setBusy(choice.key);
        setRefusal(null);
        const result = await send<OfficialFileView>(choice.path, choice.body);
        if (result.ok) {
            await download(result.body);
            onWritten();
        } else {
            setRefusal(result);
        }
        setBusy(null);
    }
    async function again(file: OfficialFileView) {
        setBusy(file.id);
        setRefusal(null);
        await download(file);
        setBusy(null);
    }

    if (files.length === 0 && choices.length === 0) return null;
    const problems = problemsIn(refusal?.details ?? null);
    const missing = missingIn(refusal?.details ?? null);
    const unproven = !settled && (files.length === 0 || files.some((f) => !f.layoutAccepted));
    return (
        <section className="space-y-compact" aria-label={t('erp.official.title')} id={`${id}-files`}>
            <Heading level={level}>{t('erp.official.title')}</Heading>
            {!settled && <p className="text-sm text-content-muted">{t(`erp.official.how.${program}`)}</p>}
            {unproven && (
                <InlineNotice variant="warning" id={`${id}-unproven`} title={t('erp.official.unprovenTitle')}>
                    {t(`erp.official.unproven.${program}`)}
                </InlineNotice>
            )}
            {choices.length > 0 && (
                <div className="flex flex-wrap gap-compact">
                    {choices.map((c) => (
                        <Button key={c.key} variant="secondary" size="sm" onClick={() => void write(c)} loading={busy === c.key} disabled={busy !== null} id={`erp-official-write-${c.key}`}>
                            {c.label}
                        </Button>
                    ))}
                </div>
            )}
            {refusal && (
                <div className="space-y-tight text-sm text-content-error" role="alert" id={`${id}-refused`}>
                    <p>{refusal.message}</p>
                    {missing.length > 0 && (
                        <ul className="list-disc pl-5">
                            {missing.map((f) => <li key={f}>{t(`erp.official.field.${f}`)}</li>)}
                        </ul>
                    )}
                    {problems.length > 0 && (
                        <ul className="list-disc pl-5">
                            {problems.slice(0, SHOWN_PROBLEMS).map((p, i) => (
                                <li key={`${p.field}-${p.about ?? ''}-${i}`} className="break-words">
                                    {t(p.about ? 'erp.official.problemAbout' : 'erp.official.problem', { field: fieldName(p.field), about: p.about ?? '', what: t(`erp.official.code.${p.code}`) })}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
            {files.length > 0 && (
                <ul className="divide-y divide-border-subtle" id={`${id}-kept`}>
                    {files.map((f) => (
                        <li key={f.id} className="flex flex-wrap items-center justify-between gap-compact py-compact">
                            <div className="min-w-0">
                                <p className="text-sm font-medium text-content-emphasis break-all">{f.name}</p>
                                <p className="text-xs text-content-muted break-all">
                                    {t('erp.official.written', { when: formatDateTime(f.producedAt), who: f.producedByName ?? t('erp.official.somebody') })}
                                </p>
                                <p className="text-xs text-content-subtle break-all">{t('erp.official.hash', { hash: f.sha256 })}</p>
                            </div>
                            <Button variant="ghost" size="sm" onClick={() => void again(f)} loading={busy === f.id} disabled={busy !== null} aria-label={t('erp.official.downloadNamed', { name: f.name })}>
                                {t('erp.official.download')}
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
