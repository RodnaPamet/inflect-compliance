'use client';

/**
 * One year's financial statements (Inflect Business P18.3).
 *
 *   Statements   the four statements beside the year before, each line
 *                opening the accounts and entries behind it.
 *   Checks       what holds them back and what to do about it.
 *   Year before  where last year's figures come from, and their conversion.
 *   Changes      what this revision changed against the one before.
 *   Signing      who signed, and the packages made to publish them.
 *
 * The steps offered are the server's own `can`. Each names the version on
 * screen, so statements changed meanwhile are refused and read again.
 */
import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CheckCircle2, Download, PackageCheck, PenLine, Send, Undo2, XCircle } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { AttachedComponent } from '@/lib/erp/statements/profile';
import {
    PUBLICATION_WITHDRAW_CODES_UI,
    STATEMENT_RETURN_CODES_UI,
    STATEMENT_SET_VARIANT,
    statementSetPath,
    statementsRoot,
    type PublicationRow,
    type PublicationsWire,
    type SignersWire,
    type StatementSetWire,
    statementStatusVariant,
    statementStatusKey,
} from '@/lib/erp/statements/statements-ui';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { StepModal, type StatementStep } from '../StepModal';
import { useStatementDialog } from '../use-statement-dialog';
import { BridgePanel } from './BridgePanel';
import { ChecksPanel } from './ChecksPanel';
import { DifferencesPanel } from './DifferencesPanel';
import { FiledModal } from './FiledModal';
import { LineSheet } from './LineSheet';
import { PublicationModal } from './PublicationModal';
import { SetNotices } from './SetNotices';
import { SignatureModal } from './SignatureModal';
import { SigningPanel } from './SigningPanel';
import { StatementsPanel } from './StatementsPanel';

type TabKey = 'statements' | 'checks' | 'prior' | 'changes' | 'publication';
type SetStep = 'submit' | 'approve' | 'return' | 'withdraw';
type Dialog = { kind: SetStep | 'sign' | 'publish' } | { kind: 'filed' | 'withdrawPackage'; made: PublicationRow };

const FILES = [
    { format: 'csv', lang: 'bg' },
    { format: 'csv', lang: 'en' },
    { format: 'json', lang: 'bg' },
    { format: 'json', lang: 'en' },
] as const;

export function SetClient({
    entityLabel,
    set,
    signers,
    publications,
    attached,
    today,
}: {
    entityLabel: string;
    set: StatementSetWire;
    signers: SignersWire;
    publications: PublicationsWire;
    attached: readonly AttachedComponent[];
    today: string;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const router = useRouter();
    const apiUrl = useTenantApiUrl();
    const { tenantSlug, userId } = useTenantContext();
    const [tab, setTab] = useState<TabKey>('statements');
    const [line, setLine] = useState<string | null>(null);
    const refresh = useCallback(() => router.refresh(), [router]);
    const { dialog, open, close, done, stale } = useStatementDialog<Dialog>(refresh);
    const { can } = set;
    const path = statementSetPath(set.bookId, set.id);
    const title = t('set.title', { year: String(set.fiscalYear) });
    const canSign = can.recordSignature && signers.signers.some((s) => !s.signature);
    // One package at a time: a live one is filed or withdrawn first.
    const packaged = publications.items.some((p) => p.setId === set.id && p.packageStatus !== 'WITHDRAWN');
    const failing = set.checks.filter((c) => !c.passes).length;

    const meta: MetaItem[] = [
        { kind: 'status', label: t('sets.colStatus'), value: t(`setStatus.${statementStatusKey(STATEMENT_SET_VARIANT, set.setStatus)}`), variant: statementStatusVariant(STATEMENT_SET_VARIANT, set.setStatus), id: 'erp-statement-status' },
        { label: t('sets.colBasis'), value: t(`basis.${set.statementBasis}`) },
        { label: t('set.revision'), value: String(set.revision), id: 'erp-statement-revision' },
        { label: t('set.company'), value: entityLabel },
        { label: t('set.currency'), value: set.currency },
        { label: t('sets.colPrepared'), value: formatDate(set.createdAt) },
        ...(set.approvedAt ? [{ label: t('sets.colApproved'), value: set.approvedAlone ? t('set.approvedAlone', { day: formatDate(set.approvedAt) }) : formatDate(set.approvedAt), id: 'erp-statement-approved' }] : []),
    ];

    const setStep = (kind: SetStep): StatementStep => {
        const words = { title: t(`steps.${kind}.title`), description: t(`steps.${kind}.description`), confirmLabel: t(`steps.${kind}.confirm`), done: t(`steps.${kind}.done`) };
        const version = { expectedVersion: set.version };
        switch (kind) {
            case 'submit':
                return { id: 'erp-statement-submit', path: `${path}/submit`, body: version, ...words };
            case 'withdraw':
                return { id: 'erp-statement-withdraw', path: `${path}/withdraw`, body: version, destructive: true, ...words };
            case 'approve':
                return { id: 'erp-statement-approve', path: `${path}/decision`, body: { ...version, decision: 'APPROVE' }, alone: set.preparedByUserId === userId || set.submittedByUserId === userId, ...words };
            case 'return':
                return {
                    id: 'erp-statement-return',
                    path: `${path}/decision`,
                    body: { ...version, decision: 'RETURN' },
                    reasons: STATEMENT_RETURN_CODES_UI.map((value) => ({ value, label: t(`closed.${value}`) })),
                    ...words,
                };
        }
    };
    const packageStep = (made: PublicationRow): StatementStep => ({
        id: 'erp-statement-package-withdraw',
        path: `${statementsRoot(set.bookId)}/publications/${made.id}/withdraw`,
        body: { expectedVersion: made.version },
        reasons: PUBLICATION_WITHDRAW_CODES_UI.map((value) => ({ value, label: t(`closed.${value}`) })),
        destructive: true,
        title: t('steps.package.title', { number: made.packageNo }),
        description: t('steps.package.description'),
        confirmLabel: t('steps.package.confirm'),
        done: t('steps.package.done'),
    });

    // One primary: the step the statements wait for.
    const steps = [
        { kind: 'submit', offered: can.submit, icon: <Send /> },
        { kind: 'approve', offered: can.approve, icon: <CheckCircle2 /> },
        { kind: 'sign', offered: canSign, icon: <PenLine /> },
        { kind: 'publish', offered: can.preparePublication && signers.complete && !packaged && publications.active, icon: <PackageCheck /> },
    ] as const;
    const main = steps.find((s) => s.offered);
    const modal = { onClose: close, onDone: done, onStale: stale, onReread: refresh };

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('title'), href: `/t/${tenantSlug}/erp/financial-statements?book=${encodeURIComponent(set.bookId)}&year=${set.fiscalYear}` }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={
                <>
                    {FILES.map(({ format, lang }) => {
                        const label = t(`files.${format}.${lang}`);
                        const href = apiUrl(`${path}/files/${format}?lang=${lang}`);
                        return (
                            <OverflowAction key={`${format}-${lang}`} label={label} onSelect={() => window.location.assign(href)}>
                                <a href={href} className="inline-flex items-center gap-tight text-sm font-medium text-content-info hover:underline" id={`erp-statement-file-${format}-${lang}`}>
                                    <Download className="size-4" aria-hidden="true" />
                                    {label}
                                </a>
                            </OverflowAction>
                        );
                    })}
                    {can.return && (
                        <OverflowAction label={t('steps.return.action')} onSelect={() => open({ kind: 'return' })}>
                            <Button variant="secondary" icon={<Undo2 />} id="erp-statement-return-open" onClick={() => open({ kind: 'return' })}>
                                {t('steps.return.action')}
                            </Button>
                        </OverflowAction>
                    )}
                    {can.withdraw && (
                        <Button variant="secondary" icon={<XCircle />} id="erp-statement-withdraw-open" onClick={() => open({ kind: 'withdraw' })}>
                            {t('steps.withdraw.action')}
                        </Button>
                    )}
                    {main && (
                        <PrimaryAction>
                            <Button variant="primary" icon={main.icon} id={`erp-statement-${main.kind}-open`} onClick={() => open({ kind: main.kind })}>
                                {t(`steps.${main.kind}.action`)}
                            </Button>
                        </PrimaryAction>
                    )}
                </>
            }
            tabs={[
                { key: 'statements', label: t('tab.statements') },
                { key: 'checks', label: t('tab.checks'), count: failing },
                { key: 'prior', label: t('tab.prior') },
                { key: 'changes', label: t('tab.changes'), count: set.differences.length },
                { key: 'publication', label: t('tab.publication') },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-section">
                <SetNotices set={set} signed={signers.complete} packaged={packaged} onChecks={tab === 'checks' ? null : () => setTab('checks')} />
                {tab === 'statements' && <StatementsPanel set={set} onLine={setLine} />}
                {tab === 'checks' && <ChecksPanel set={set} />}
                {tab === 'prior' && <BridgePanel set={set} />}
                {tab === 'changes' && <DifferencesPanel set={set} onLine={setLine} />}
                {tab === 'publication' && (
                    <SigningPanel
                        set={set}
                        signers={signers}
                        publications={publications}
                        canSign={canSign && main?.kind !== 'sign'}
                        onSign={() => open({ kind: 'sign' })}
                        onFiled={(made) => open({ kind: 'filed', made })}
                        onWithdraw={(made) => open({ kind: 'withdrawPackage', made })}
                    />
                )}
            </div>
            {line && <LineSheet key={line} set={set} line={line} onLine={setLine} onClose={() => setLine(null)} />}
            {dialog && (dialog.kind === 'submit' || dialog.kind === 'approve' || dialog.kind === 'return' || dialog.kind === 'withdraw') && <StepModal step={setStep(dialog.kind)} {...modal} />}
            {dialog?.kind === 'sign' && <SignatureModal set={set} signers={signers} today={today} {...modal} />}
            {dialog?.kind === 'publish' && <PublicationModal set={set} attached={attached} publications={publications} today={today} {...modal} />}
            {dialog?.kind === 'filed' && <FiledModal bookId={set.bookId} made={dialog.made} today={today} {...modal} />}
            {dialog?.kind === 'withdrawPackage' && <StepModal step={packageStep(dialog.made)} {...modal} />}
        </EntityDetailLayout>
    );
}
