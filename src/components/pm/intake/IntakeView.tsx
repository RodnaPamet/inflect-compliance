'use client';

/**
 * The PM module's Intake page (Islestone module A8; Islestone's
 * `IntakeView.tsx`, same licensor, without the files, which come with A31),
 * workspace-wide or one project's: the requests of a view (New, Snoozed, Spam, Decided) on
 * the left and the selected request on the right, with the triage actions the
 * server offers (`IntakeAffordances`). The selection is in the URL
 * (`?request=<id>`) and moves to the next request after a decision. On a phone
 * the request stands below the whole list, so choosing one goes there. "Intake"
 * is not the notification inbox.
 */
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { useIsBelowMd, useToast } from '@/components/ui/hooks';
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextLink } from '@/components/ui/text-link';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { memberLabel, useMembers, useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { intakeFormsPath } from '@/lib/pm/intake/paths';
import { INTAKE_VIEWS, type IntakeAffordances, type IntakeRequestDetail, type IntakeRequestRow, type IntakeView as View, type SimilarToRequest } from '@/lib/pm/intake/types';
import type { QuestionOffer } from '@/lib/pm/question-offer';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { INTAKE_PATHS, intakeRefusal, useIntakeApi, useIntakeRequest, useIntakeRequests } from './data/intake-data';
import { IntakeDialog, type IntakeDialogKind } from './IntakeDialogs';
import { SuggestAccept, useFilledSuggestion } from './SuggestAccept';

/** Read after the request, and shown only when something looks like it (7.2a). */
const SimilarRequests = dynamic(() => import('./SimilarRequests').then((m) => m.SimilarRequests), { ssr: false });

const workItemHref = (key: string) => `/pm/work-items/${encodeURIComponent(key)}`;

function RequestDetail({
    request,
    affordances,
    suggestionOffer,
    openRequests,
    onDecided,
    onOpen,
}: {
    request: IntakeRequestDetail;
    affordances: IntakeAffordances;
    suggestionOffer: QuestionOffer;
    openRequests: IntakeRequestRow[];
    onDecided: (next: IntakeRequestDetail) => void;
    /** Show another request. */
    onOpen: (id: string) => void;
}) {
    const t = useTranslations('modules.pm.intake');
    const config = useWorkConfig();
    const { byId } = useMembers();
    const tenantHref = useTenantHref();
    const toast = useToast();
    const { send } = useIntakeApi();
    const [dialog, setDialog] = useState<IntakeDialogKind | null>(null);
    const [mergeInto, setMergeInto] = useState<SimilarToRequest | null>(null);
    const openMerge = (into: SimilarToRequest | null) => {
        setMergeInto(into);
        setDialog('merge');
    };
    const { filled, fill, leave } = useFilledSuggestion(request.id);
    const project = config.projectById.get(request.projectId);
    const open = request.status === 'PENDING' || request.status === 'SNOOZED';
    const reopenable = request.status === 'SNOOZED' || request.status === 'DECLINED' || request.status === 'MERGED';
    // A request from outside (A9b2, A9c) names its requester as they gave themselves, if they did.
    const requester = request.requesterUserId
        ? (memberLabel(byId.get(request.requesterUserId)) ?? t('detail.unknownMember'))
        : (request.requesterName ?? request.requesterEmail ?? (request.channel === 'INTERNAL_FORM' ? t('detail.noRequester') : t('detail.outsider')));

    const reopen = async () => {
        try {
            onDecided(await send<IntakeRequestDetail>('POST', `${INTAKE_PATHS.request(request.id)}/reopen`, undefined, request.version));
            toast.success(t('toast.reopened'));
        } catch (err) {
            toast.error(intakeRefusal(err, t('toast.failed')));
        }
    };

    return (
        <article aria-labelledby="pm-intake-request-title" className="space-y-default" data-testid="pm-intake-request-detail">
            <div className="space-y-tight">
                {/* Focused when it was chosen on a phone; below the top bar, which stays. */}
                <Heading level={2} id="pm-intake-request-title" tabIndex={-1} className="scroll-mt-20 outline-none">
                    {request.title}
                </Heading>
                <dl className="grid grid-cols-2 gap-x-default gap-y-tight text-sm sm:grid-cols-4">
                    <div>
                        <dt className="text-xs text-content-muted">{t('detail.status')}</dt>
                        <dd className="text-content-emphasis">{t(`status.${request.status}`)}</dd>
                    </div>
                    <div>
                        <dt className="text-xs text-content-muted">{t('detail.project')}</dt>
                        <dd className="text-content-emphasis">{project ? <ProjectName isPrivate={project.isPrivate}>{`${project.name} (${project.keyPrefix})`}</ProjectName> : '—'}</dd>
                    </div>
                    <div>
                        <dt className="text-xs text-content-muted">{t('detail.from')}</dt>
                        <dd className="text-content-emphasis">{requester}</dd>
                    </div>
                    <div>
                        <dt className="text-xs text-content-muted">{t('detail.channel')}</dt>
                        <dd className="text-content-emphasis">
                            {t(`channel.${request.channel}`)}
                            {request.formName ? ` · ${request.formName}` : ''}
                        </dd>
                    </div>
                    {request.requesterEmail && (
                        <div className="col-span-2">
                            <dt className="text-xs text-content-muted">{t('detail.email')}</dt>
                            <dd className="break-all text-content-emphasis">{request.requesterEmail}</dd>
                        </div>
                    )}
                    {request.channel === 'PUBLIC_FORM' && (
                        <div className="col-span-2">
                            <dt className="text-xs text-content-muted">{t('detail.updates')}</dt>
                            <dd className="text-content-emphasis">{t(`updates.${request.requesterUpdates}`)}</dd>
                        </div>
                    )}
                    {request.senderCheck && (
                        <div className="col-span-2">
                            <dt className="text-xs text-content-muted">{t('detail.senderCheck')}</dt>
                            <dd className="text-content-emphasis">{t(`senderCheck.${request.senderCheck}`)}</dd>
                        </div>
                    )}
                </dl>
            </div>
            {request.body && <p className="whitespace-pre-wrap text-sm text-content-default">{request.body}</p>}
            {request.attachmentsDropped > 0 && <p className="text-sm text-content-muted">{t('detail.attachmentsDropped', { count: request.attachmentsDropped })}</p>}
            {request.followUps.length > 0 && (
                <section aria-labelledby="pm-intake-follow-ups" className="space-y-tight">
                    <Heading level={3} id="pm-intake-follow-ups">
                        {t('detail.followUps', { count: request.followUps.length })}
                    </Heading>
                    <ol className="space-y-tight">
                        {request.followUps.map((f) => (
                            <ShadedRow as="li" key={f.id} className="text-sm">
                                <p className="text-xs text-content-muted">
                                    <time dateTime={f.createdAt}>{formatDateTime(f.createdAt)}</time>
                                    {f.attachmentsDropped > 0 ? ` · ${t('detail.attachmentsDropped', { count: f.attachmentsDropped })}` : ''}
                                </p>
                                <p className="whitespace-pre-wrap text-content-default">{f.body}</p>
                            </ShadedRow>
                        ))}
                    </ol>
                </section>
            )}
            {request.answers.length > 0 && (
                <dl className="space-y-tight text-sm" aria-label={t('detail.answers')}>
                    {request.answers.map((a) => (
                        <div key={a.fieldId}>
                            <dt className="text-xs text-content-muted">{a.label}</dt>
                            <dd className="whitespace-pre-wrap text-content-default">
                                {Array.isArray(a.value) ? a.value.join(', ') : typeof a.value === 'boolean' ? (a.value ? t('detail.yes') : t('detail.no')) : String(a.value)}
                            </dd>
                        </div>
                    ))}
                </dl>
            )}
            {request.status === 'SNOOZED' && request.snoozedUntil && <p className="text-sm text-content-muted">{t('detail.snoozedUntil', { date: formatDate(request.snoozedUntil) })}</p>}
            {request.status === 'ACCEPTED' && request.workItemKey && (
                <p className="text-sm">
                    {t('detail.acceptedAs')}{' '}
                    <Link className="text-content-emphasis underline" href={tenantHref(workItemHref(request.workItemKey))}>
                        {request.workItemKey}
                    </Link>
                </p>
            )}
            {request.status === 'DECLINED' && request.declineReason && (
                <div className="space-y-tight text-sm">
                    <p>{t('detail.declinedFor', { reason: t(`reason.${request.declineReason}`) })}</p>
                    {request.declineExplanation && <p className="whitespace-pre-wrap text-content-default">{request.declineExplanation}</p>}
                </div>
            )}
            {request.status === 'MERGED' && (
                <p className="text-sm">
                    {request.mergedIntoWorkItemKey ? (
                        <>
                            {t('detail.mergedIntoItem')}{' '}
                            <Link className="text-content-emphasis underline" href={tenantHref(workItemHref(request.mergedIntoWorkItemKey))}>
                                {request.mergedIntoWorkItemKey}
                            </Link>
                        </>
                    ) : (
                        t('detail.mergedIntoRequest')
                    )}
                </p>
            )}
            {request.mergedRequestCount > 0 && <p className="text-sm text-content-muted">{t('detail.mergedCount', { count: request.mergedRequestCount })}</p>}
            {request.internalRemark && (
                <p className="text-sm text-content-muted">
                    {t('detail.remark')}: {request.internalRemark}
                </p>
            )}
            {affordances.triage && (
                <div className="flex flex-wrap gap-tight" role="group" aria-label={t('detail.actions')}>
                    {open && affordances.createItems && <Button variant="primary" text={t('actions.accept')} onClick={() => setDialog('accept')} />}
                    {open && <Button variant="secondary" text={t('actions.decline')} onClick={() => setDialog('decline')} />}
                    {open && <Button variant="secondary" text={t('actions.merge')} onClick={() => openMerge(null)} />}
                    {open && <Button variant="secondary" text={t('actions.snooze')} onClick={() => setDialog('snooze')} />}
                    {open && <Button variant="ghost" text={t('actions.move')} onClick={() => setDialog('move')} />}
                    {reopenable && <Button variant="secondary" text={t('actions.reopen')} onClick={() => void reopen()} />}
                </div>
            )}
            {suggestionOffer && affordances.triage && affordances.createItems && open && (
                <SuggestAccept
                    requestId={request.id}
                    offer={suggestionOffer}
                    dialogOpen={dialog !== null}
                    onFill={(suggestion) => {
                        fill(suggestion);
                        setDialog('accept');
                    }}
                />
            )}
            {affordances.triage && open && <SimilarRequests requestId={request.id} onOpen={onOpen} onMerge={openMerge} />}
            {dialog && (
                <IntakeDialog
                    kind={dialog}
                    request={request}
                    open
                    onOpenChange={(v) => {
                        if (v) return;
                        leave(false);
                        setDialog(null);
                    }}
                    openRequests={openRequests}
                    mergeInto={mergeInto}
                    suggestion={filled}
                    mayBlockSender={affordances.manage}
                    onDone={(next) => {
                        // The dialog closes itself after this, and finds nothing left to decide.
                        leave(true);
                        setDialog(null);
                        toast.success(t(`toast.${dialog}`));
                        onDecided(next);
                    }}
                />
            )}
        </article>
    );
}

export function IntakeView({
    title,
    description,
    projectId,
    affordances,
    suggestion = null,
    back,
}: {
    title: string;
    description?: ReactNode;
    /** One project's intake; absent is every visible project's. */
    projectId?: string;
    affordances: IntakeAffordances;
    /** Whether an AI model may fill the "Accept" dialog (7.2b), decided on the server. */
    suggestion?: QuestionOffer;
    back?: PageHeaderBack;
}) {
    const t = useTranslations('modules.pm.intake');
    const router = useRouter();
    const pathname = usePathname();
    const search = useSearchParams();
    const tenantHref = useTenantHref();
    const config = useWorkConfig();
    const [view, setView] = useState<View>('new');
    const { data, isLoading, error } = useIntakeRequests(view, projectId);
    const rows = useMemo(() => data?.items ?? [], [data]);
    const selectedId = search.get('request') ?? rows[0]?.id ?? null;
    const selected = useIntakeRequest(selectedId);

    const select = useCallback(
        (id: string | null) => {
            const params = new URLSearchParams(search.toString());
            if (id) params.set('request', id);
            else params.delete('request');
            router.replace(`${pathname}${params.size ? `?${params}` : ''}`, { scroll: false });
        },
        [pathname, router, search],
    );

    const belowMd = useIsBelowMd();
    const shownId = selected.data?.id ?? null;
    /** The request somebody chose, until it is on the page. */
    const chosen = useRef<string | null>(null);
    const goToChosen = useCallback(() => {
        if (chosen.current === null || chosen.current !== shownId) return;
        chosen.current = null;
        if (!belowMd) return;
        const heading = document.getElementById('pm-intake-request-title');
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView({ block: 'start' });
    }, [belowMd, shownId]);
    useEffect(goToChosen, [goToChosen]);
    const choose = (id: string) => {
        chosen.current = id;
        select(id);
        // The one that is shown already: nothing is read, so nothing comes.
        goToChosen();
    };

    const onDecided = (next: IntakeRequestDetail) => {
        // A decision leaves the New tab: select the next request there.
        if (next.status !== 'PENDING' && view === 'new') {
            const i = rows.findIndex((r) => r.id === next.id);
            const after = rows[i + 1] ?? rows[i - 1];
            select(after && after.id !== next.id ? after.id : null);
        }
    };

    return (
        <DashboardLayout
            header={{
                title,
                description: description ?? t('description'),
                back,
                actions: (
                    <TextLink href={tenantHref(intakeFormsPath())} tone="underline" className="text-sm text-content-emphasis">
                        {t('formsLink')}
                    </TextLink>
                ),
            }}
            data-testid="pm-intake-page"
        >
            <div className="flex flex-wrap gap-tight" role="group" aria-label={t('views.label')}>
                {INTAKE_VIEWS.map((v) => (
                    <Button
                        key={v}
                        variant={v === view ? 'secondary' : 'ghost'}
                        aria-pressed={v === view}
                        text={t(`views.${v}`)}
                        onClick={() => {
                            setView(v);
                            select(null);
                        }}
                    />
                ))}
            </div>
            <div className="grid grid-cols-1 gap-default md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <section aria-labelledby="pm-intake-list-heading" className="min-w-0 space-y-tight">
                    <Heading level={2} id="pm-intake-list-heading" className="sr-only">
                        {t(`views.${view}`)}
                    </Heading>
                    {error && <p role="alert">{intakeRefusal(error, t('loadFailed'))}</p>}
                    {!error && !isLoading && rows.length === 0 && <p className="text-sm text-content-muted">{t(`empty.${view}`)}</p>}
                    <ul className="divide-y divide-border-subtle" data-testid="pm-intake-list">
                        {rows.map((r) => {
                            const p = config.projectById.get(r.projectId);
                            const active = r.id === selectedId;
                            return (
                                <li key={r.id}>
                                    <button
                                        type="button"
                                        className={`w-full px-default py-tight text-left ${active ? 'bg-bg-muted' : ''}`}
                                        aria-current={active ? 'true' : undefined}
                                        onClick={() => choose(r.id)}
                                    >
                                        <span className="block truncate text-sm font-medium text-content-emphasis">{r.title}</span>
                                        <span className="block text-xs text-content-muted">{[p?.keyPrefix, r.formName, formatDate(r.createdAt)].filter(Boolean).join(' · ')}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </section>
                <section aria-label={t('detail.label')} className="min-w-0">
                    {selected.data ? (
                        // By its request: a dialog, and an answer that is waited for, belong to one.
                        <RequestDetail
                            key={selected.data.id}
                            request={selected.data}
                            affordances={affordances}
                            suggestionOffer={suggestion}
                            openRequests={rows.filter((r) => r.status === 'PENDING' || r.status === 'SNOOZED')}
                            onDecided={onDecided}
                            onOpen={choose}
                        />
                    ) : (
                        <p className="text-sm text-content-muted">{selectedId ? t('detail.loading') : t('detail.none')}</p>
                    )}
                </section>
            </div>
        </DashboardLayout>
    );
}
