'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { CodeFileView } from '@/components/agentic/CodeFileView';
import {
    filesOfCodeStep,
    type CodeStepView,
    type RunCodeFileSummary,
} from '@/lib/agentic/code-execution/code-step-view';

import { AttachEvidenceDialog } from './AttachEvidenceDialog';

/** A byte count in the largest unit that keeps it above one. */
function sizeLabel(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** A block of program text or output, shown as TEXT: escaped by React, never parsed. */
function TextBlock({ testId, label, text, truncated }: { testId: string; label: string; text: string; truncated?: string | null }) {
    return (
        <div className="space-y-compact">
            <div className="text-xs font-medium text-content-subtle">{label}</div>
            <pre
                data-testid={testId}
                className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded border border-border-subtle bg-bg-subtle p-2 text-xs text-content-default"
            >
                {text}
            </pre>
            {truncated ? <p className="text-xs text-content-warning">{truncated}</p> : null}
        </div>
    );
}

/**
 * ONE `run_code` STEP on the run's timeline (agent code execution, Step 5):
 * the program, the inputs it named, what it printed, and the files it left,
 * a chart shown inline. Everything a program or a model wrote is rendered as
 * text. "Attach as evidence" queues a proposal (`AttachEvidenceDialog`) and is
 * offered only where the server says the kind can be proposed (`canAttach`).
 */
export function CodeStepPanel({
    runId,
    seq,
    step,
    runFiles,
    canAttach,
}: {
    runId: string;
    seq: number;
    step: CodeStepView;
    runFiles: readonly RunCodeFileSummary[];
    canAttach: boolean;
}) {
    const t = useTranslations('agents');
    const [attaching, setAttaching] = useState<RunCodeFileSummary | null>(null);
    const files = filesOfCodeStep(seq, step.output, runFiles);
    const out = step.output;

    return (
        <div data-testid={`code-step-${seq}`} className="space-y-default">
            {step.code !== null ? (
                <TextBlock
                    testId={`code-step-${seq}-program`}
                    label={t('runs.detail.code.program', { language: step.language ?? '?' })}
                    text={step.code}
                />
            ) : (
                <p className="text-xs text-content-muted">{t('runs.detail.code.programUnreadable')}</p>
            )}
            {step.inputs.length > 0 && (
                <p className="text-xs text-content-muted" data-testid={`code-step-${seq}-inputs`}>
                    {t('runs.detail.code.inputs', { names: step.inputs.map((i) => i.name).join(', ') })}
                </p>
            )}
            {out === null ? (
                <p className="text-xs text-content-muted" data-testid={`code-step-${seq}-no-output`}>
                    {t('runs.detail.code.outputNotKept')}
                </p>
            ) : (
                <>
                    <p className="text-xs text-content-default" data-testid={`code-step-${seq}-exit`}>
                        {out.runnerRefused
                            ? t('runs.detail.code.runnerRefused')
                            : out.signal
                              ? t('runs.detail.code.signal', { signal: out.signal })
                              : t('runs.detail.code.exit', { code: out.exitCode ?? '?' })}
                    </p>
                    {out.stdout.length > 0 && (
                        <TextBlock
                            testId={`code-step-${seq}-stdout`}
                            label={t('runs.detail.code.stdout')}
                            text={out.stdout}
                            truncated={out.stdoutTruncated ? t('runs.detail.code.truncated') : null}
                        />
                    )}
                    {out.stderr.length > 0 && (
                        <TextBlock
                            testId={`code-step-${seq}-stderr`}
                            label={t('runs.detail.code.stderr')}
                            text={out.stderr}
                            truncated={out.stderrTruncated ? t('runs.detail.code.truncated') : null}
                        />
                    )}
                    {out.filesTruncated && (
                        <p className="text-xs text-content-warning">{t('runs.detail.code.filesTruncated')}</p>
                    )}
                    {out.filesRefusedCount > 0 && (
                        <p className="text-xs text-content-warning">
                            {t('runs.detail.code.filesRefused', { count: out.filesRefusedCount })}
                        </p>
                    )}
                </>
            )}
            {files.length > 0 && (
                <div className="space-y-default" data-testid={`code-step-${seq}-files`}>
                    <div className="text-xs font-medium text-content-subtle">{t('runs.detail.code.files')}</div>
                    {files.map((f) => (
                        <CodeFileView
                            key={f.artefactId}
                            runId={runId}
                            artefactId={f.artefactId}
                            fileName={f.name}
                            display={f.display}
                            sizeLabel={sizeLabel(f.size)}
                            action={
                                canAttach ? (
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        data-testid={`code-file-attach-${f.artefactId}`}
                                        onClick={() => setAttaching(f)}
                                    >
                                        {t('runs.detail.code.attach.open')}
                                    </Button>
                                ) : null
                            }
                        />
                    ))}
                </div>
            )}
            {attaching && (
                <AttachEvidenceDialog
                    open
                    onClose={() => setAttaching(null)}
                    runId={runId}
                    artefactId={attaching.artefactId}
                    fileName={attaching.name}
                />
            )}
        </div>
    );
}
