'use client';

/**
 * ONE EVIDENCE REQUEST (#6039; Infleqt Audit 4Ub, #6445).
 *
 * Its own page (owner decision 105), laid out by the shared
 * `RequestPageBody` (decision 106): the request's facts in a column, the
 * description in a folding panel, then tabs for the documents (the evidence
 * linked, the response note, what the client provided), the discussion and
 * the history. The documents begin with the template files the firm
 * attached for the client (4Uf). In an audit firm's client workspace a
 * Related tab lists the requests linked to this one (4Uo). The header carries
 * the status, the due date and the next step, with everything else in a
 * "More" menu (decision 107). The buttons come from
 * the request's own `actions`, so this page offers exactly what the server
 * would take from this viewer. A response submitted again while the page is
 * open is announced and shown before Accept or Return is offered again. A draft
 * the viewer may not see reads as not found, as the API answers.
 *
 * The bell, the release date, primary people, tags, the notes and the
 * template files are the audit edition's only (decision 168): Inflect
 * Compliance shows the same page without them and asks for none.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { LazyCommentThread } from '@/components/comments/LazyCommentThread';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { requestHistory } from '@/lib/audit-evidence-requests/history';

import { RequestItemList } from '@/components/evidence-requests/RequestItemList';
import { RequestHistoryList, RequestPageBody, type RequestTabKey } from '@/components/evidence-requests/RequestPageBody';
import { useFromInventory } from '@/components/audits/FromInventory';
import { RequestPeople, type RequestPerson } from '@/components/evidence-requests/RequestPeople';
import { useToast } from '@/components/ui/hooks';
import { sharedRequestRow, useAuditRequestFeatures } from '@/components/evidence-requests/use-audit-request-features';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { importHref } from '../../datasets/_components/dataset-ui';
import { EvidenceLinker } from '../_components/EvidenceLinker';
import { RequestNotesPanel } from '../_components/RequestNotesPanel';
import { RequestRelatedPanel } from '../_components/RequestRelatedPanel';
import { RequestTemplatesSection } from '../_components/RequestTemplatesSection';
import { RequestTagsField } from '../_components/RequestTagsField';
import { RequestActions } from '../_components/RequestActions';
import { RequestBell } from '../_components/RequestBell';
import { RequestRestrictionsField } from '../_components/RequestRestrictions';
import { requestFormHref } from '../_components/RequestFormPage';
import { useReadSubmission } from '../_components/useReadSubmission';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import {
    EVIDENCE_REQUESTS_ENDPOINT,
    STATUS_VARIANT,
    documentCount,
    personName,
    refusalMessage,
    useRequestStatusLabel,
    type EvidenceRequestRow,
} from '../_components/request-types';

export function RequestDetailClient({
    tenantSlug,
    requestId,
    mayImportData = false,
}: {
    tenantSlug: string;
    requestId: string;
    /** This person's standing lets them import a client's file (Infleqt Audit 6b). */
    mayImportData?: boolean;
}) {
    const t = useTranslations('audits');
    const tp = useTranslations('requestPage');
    const tData = useTranslations('auditDatasets');
    const statusLabel = useRequestStatusLabel();
    const key = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}`;
    const { data, error, isLoading, mutate } = useTenantSWR<EvidenceRequestRow>(key);
    const [optimistic, setOptimistic] = useState<EvidenceRequestRow | null>(null);
    const push = useGuardedPush();
    const router = useRouter();
    const auditFeatures = useAuditRequestFeatures();
    const fromInventory = useFromInventory(auditFeatures ? { requestId } : null);
    const r = useMemo(() => {
        const row = optimistic ?? data;
        return row && !auditFeatures ? sharedRequestRow(row) : row;
    }, [optimistic, data, auditFeatures]);
    // The submission this person's decision is made on, and the tab it is shown in.
    const submission = useReadSubmission(r);
    const [tab, setTab] = useState<RequestTabKey | undefined>(undefined);

    const onChanged = (row: EvidenceRequestRow) => {
        setOptimistic(null);
        void mutate(row, { revalidate: false });
        // My Day is read on the server and kept for half a minute: without this,
        // going back showed the request as it stood before.
        router.refresh();
    };

    // Move a side's primary (4Ui, decision 134): whoever may edit the request's people.
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const [movingPrimary, setMovingPrimary] = useState(false);
    const makePrimary = async (side: 'requester' | 'requestee', person: RequestPerson) => {
        setMovingPrimary(true);
        try {
            const res = await fetch(apiUrl(key), {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(
                    side === 'requester' ? { primaryRequesterId: person.id } : { primaryRequesteeId: person.id },
                ),
            });
            if (!res.ok) {
                toast.error(await refusalMessage(res, tp('primaryFailed')));
                return;
            }
            onChanged((await res.json()) as EvidenceRequestRow);
        } catch {
            toast.error(tp('primaryFailed'));
        } finally {
            setMovingPrimary(false);
        }
    };

    const mayMovePrimary = auditFeatures && r?.actions.edit === true;

    const history = useMemo(() => (r ? requestHistory(r) : []), [r]);
    const names = useMemo(() => {
        const m = new Map<string, string>();
        for (const p of r?.stampedBy ?? []) m.set(p.id, personName(p, tp('someone')));
        return m;
    }, [r, tp]);

    const notFound = (error as { status?: number } | undefined)?.status === 404;
    const crumbs = [
        { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
        { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
        { label: t('evidenceRequests.crumb'), href: `/t/${tenantSlug}/audits/requests` },
        { label: r ? r.label : t('evidenceRequests.detail.titleFallback') },
    ];

    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={crumbs}
            title={r ? `${r.label} · ${r.title}` : t('evidenceRequests.detail.titleFallback')}
            meta={
                r ? (
                    <MetaStrip
                        items={[
                            {
                                kind: 'status',
                                label: t('evidenceRequests.detail.metaStatus'),
                                value: statusLabel(r.status),
                                variant: STATUS_VARIANT[r.status],
                            },
                            {
                                label: t('evidenceRequests.detail.metaDue'),
                                value: r.dueDate
                                    ? `${formatDate(r.dueDate)}${r.overdue ? ` · ${t('evidenceRequests.overdue')}` : ''}`
                                    : t('evidenceRequests.noDue'),
                            },
                        ]}
                    />
                ) : undefined
            }
            // Left out when nothing is offered: an empty row would keep its height.
            actions={
                r && (auditFeatures || r.actions.edit || r.actions.transitions.length > 0) ? (
                    <>
                        {auditFeatures && <RequestBell requestId={r.id} />}
                        <RequestActions
                            // A dialog opened on the submission before does not outlive it.
                            key={submission.replaced ? 'resubmitted' : 'read'}
                            request={r}
                            onChanged={onChanged}
                            onEdit={() => push(requestFormHref(tenantSlug, { requestId, back: `/t/${tenantSlug}/audits/requests/${encodeURIComponent(requestId)}` }))}
                            readSubmittedAt={submission.submittedAt}
                            awaitingRead={submission.replaced}
                            onStale={() => void mutate()}
                        />
                    </>
                ) : undefined
            }
            loading={isLoading || (!data && !error)}
            error={
                error && !notFound
                    ? { message: extractMutationError(error, t('evidenceRequests.loadFailed')), onRetry: () => void mutate() }
                    : null
            }
            empty={notFound ? { message: t('evidenceRequests.detail.notFound') } : undefined}
            id="evidence-request-detail"
        >
            {r ? (
                <>
                    <RequestPageBody
                        idPrefix="evidence-request"
                        facts={[
                            { key: 'audit', label: tp('fact.audit'), value: r.auditTitle },
                            { key: 'number', label: tp('fact.request'), value: r.label },
                            {
                                key: 'due',
                                label: tp('fact.due'),
                                value: r.dueDate ? formatDate(r.dueDate) : tp('noDue'),
                            },
                            // A draft's release date (4Uj): when it opens by itself, and how.
                            ...(auditFeatures && r.status === 'DRAFT'
                                ? [
                                      {
                                          key: 'release',
                                          label: t('evidenceRequests.release.fact'),
                                          value: r.release
                                              ? t(
                                                    r.release.notifyByEmail
                                                        ? 'evidenceRequests.release.factValueEmail'
                                                        : 'evidenceRequests.release.factValueQuiet',
                                                    {
                                                        date: formatDate(r.release.on),
                                                        name:
                                                            r.release.scheduledBy.name ??
                                                            t('evidenceRequests.release.someone'),
                                                    },
                                                )
                                              : t('evidenceRequests.release.none'),
                                      },
                                  ]
                                : []),
                            // Raised from the inventory work (7f): the way back to it.
                            ...(fromInventory ? [{ key: 'inventory', label: fromInventory.label, value: fromInventory.content }] : []),
                            {
                                key: 'requesters',
                                label: tp('fact.askedBy'),
                                value: (
                                    <RequestPeople
                                        people={r.requesters}
                                        idPrefix="evidence-request-requesters"
                                        onMakePrimary={mayMovePrimary ? (p) => void makePrimary('requester', p) : undefined}
                                        busy={movingPrimary}
                                    />
                                ),
                            },
                            {
                                key: 'requestees',
                                label: tp('fact.askedOf'),
                                value: (
                                    <RequestPeople
                                        people={r.requestees}
                                        idPrefix="evidence-request-requestees"
                                        onMakePrimary={mayMovePrimary ? (p) => void makePrimary('requestee', p) : undefined}
                                        busy={movingPrimary}
                                    />
                                ),
                            },
                            // The firm's named fields (4Ug); each name is the firm's own words.
                            ...(r.firmFields ?? []).map((f) => ({
                                key: `firm-field-${f.slot}`,
                                label: f.name,
                                value: f.value?.label ?? tp('noValue'),
                            })),
                            // The firm's restrictions on the client (4Ul): in an audit firm's client workspace only.
                            ...(r.clientRestrictions
                                ? [
                                      {
                                          key: 'restrictions',
                                          label: t('evidenceRequests.restrictions.fact'),
                                          value: <RequestRestrictionsField request={r} onChanged={onChanged} />,
                                      },
                                  ]
                                : []),
                            // The firm's tags (4Uh): firm only, so on this page and never the client's.
                            ...(auditFeatures
                                ? [
                                      {
                                          key: 'tags',
                                          label: tp('fact.tags'),
                                          value: (
                                              <RequestTagsField
                                                  requestId={r.id}
                                                  tags={r.tags ?? []}
                                                  editable={r.tagsEditable === true}
                                                  onReload={() => mutate()}
                                              />
                                          ),
                                      },
                                  ]
                                : []),
                        ]}
                        tab={tab}
                        onTabChange={setTab}
                        notice={
                            submission.replaced ? (
                                <InlineNotice
                                    variant="warning"
                                    title={t('evidenceRequests.resubmitted.title')}
                                    id="evidence-request-resubmitted"
                                >
                                    <div className="space-y-compact">
                                        <p>{t('evidenceRequests.resubmitted.body')}</p>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            id="evidence-request-show-resubmitted"
                                            onClick={() => {
                                                setTab('documents');
                                                submission.readCurrent();
                                            }}
                                        >
                                            {t('evidenceRequests.resubmitted.show')}
                                        </Button>
                                    </div>
                                </InlineNotice>
                            ) : r.status === 'RETURNED' && r.returnReason ? (
                                <InlineNotice variant="warning" title={tp('step.RETURNED')} id="evidence-request-returned">
                                    <span className="whitespace-pre-wrap wrap-anywhere">{r.returnReason}</span>
                                </InlineNotice>
                            ) : r.status === 'DRAFT' && r.releaseFailure && !r.release ? (
                                <InlineNotice
                                    variant="warning"
                                    title={t('evidenceRequests.release.failedTitle', {
                                        date: formatDate(r.releaseFailure.on),
                                    })}
                                    id="evidence-request-release-failed"
                                >
                                    {t(`evidenceRequests.release.failure.${r.releaseFailure.reason}`)}
                                </InlineNotice>
                            ) : undefined
                        }
                        description={r.description}
                        besideDescription={r.notesVisible ? <RequestNotesPanel requestId={r.id} /> : undefined}
                        tabs={[
                            {
                                key: 'documents',
                                label: tp('tabs.documents'),
                                count: documentCount(r),
                                content: (
                                    <div className="space-y-section">
                                        {auditFeatures && (
                                            <RequestTemplatesSection tenantSlug={tenantSlug} request={r} onReload={() => mutate()} />
                                        )}
                                        {(r.clientItems?.length ?? 0) > 0 && (
                                            <section className="space-y-default" aria-labelledby="evidence-request-client-items-heading">
                                                <Heading level={3} as="h2" id="evidence-request-client-items-heading">
                                                    {t('evidenceRequests.detail.clientItemsHeading')}
                                                </Heading>
                                                <p className="text-sm text-content-muted">{t('evidenceRequests.detail.clientItemsHint')}</p>
                                                <RequestItemList
                                                    idPrefix="evidence-request-client-items"
                                                    items={(r.clientItems ?? []).map((i) => ({ ...i, accepted: i.promotedEvidenceId !== null }))}
                                                    downloadHref={(item) =>
                                                        `/api/t/${encodeURIComponent(tenantSlug)}/audits/evidence-requests/${encodeURIComponent(r.id)}/client-items/${encodeURIComponent(item.id)}/download`
                                                    }
                                                    // The acceptance made the file evidence; an audit firm may then read it as data.
                                                    itemAction={(item) =>
                                                        auditFeatures && mayImportData && r.auditClosed === false && r.status === 'ACCEPTED' && item.kind === 'FILE' && item.accepted && !item.fileDeletedAt ? (
                                                            <Link
                                                                href={importHref(tenantSlug, item.id)}
                                                                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                                                                aria-label={tData('importNamed', { name: item.title })}
                                                                id={`evidence-request-import-${item.id}`}
                                                            >
                                                                {tData('importAction')}
                                                            </Link>
                                                        ) : null
                                                    }
                                                />
                                            </section>
                                        )}
                                        <section className="space-y-default" aria-labelledby="evidence-request-evidence-heading">
                                            <Heading level={3} as="h2" id="evidence-request-evidence-heading">
                                                {t('evidenceRequests.detail.evidenceHeading')}
                                            </Heading>
                                            <EvidenceLinker tenantSlug={tenantSlug} request={r} onChanged={onChanged} setOptimistic={setOptimistic} />
                                        </section>
                                        {r.responseNote && (
                                            <section className="space-y-tight" aria-labelledby="evidence-request-response-heading">
                                                <Heading level={3} as="h2" id="evidence-request-response-heading">
                                                    {t('evidenceRequests.detail.responseHeading')}
                                                </Heading>
                                                <p className="whitespace-pre-wrap text-sm text-content-default wrap-anywhere" id="evidence-request-response">
                                                    {r.responseNote}
                                                </p>
                                            </section>
                                        )}
                                    </div>
                                ),
                            },
                            {
                                key: 'discussion',
                                label: tp('tabs.discussion'),
                                content: (
                                    <div className="space-y-default">
                                        {/* Comments are for both sides, and a draft is the firm's alone until it is opened. */}
                                        {auditFeatures && r.status === 'DRAFT' && (
                                            <InlineNotice
                                                variant="info"
                                                title={t('evidenceRequests.draftDiscussion.title')}
                                                id="evidence-request-draft-discussion"
                                            >
                                                {t('evidenceRequests.draftDiscussion.body')}
                                            </InlineNotice>
                                        )}
                                        <LazyCommentThread targetType="EVIDENCE_REQUEST" targetId={r.id} idPrefix="evidence-request-comments" />
                                    </div>
                                ),
                            },
                            {
                                key: 'history',
                                label: tp('tabs.history'),
                                content: (
                                    <RequestHistoryList
                                        idPrefix="evidence-request"
                                        entries={history}
                                        nameOf={(id) => (id ? (names.get(id) ?? tp('someone')) : null)}
                                    />
                                ),
                            },
                            // Related requests are the audit firm's too (4Uo).
                            ...(auditFeatures
                                ? [
                                      {
                                          key: 'related' as const,
                                          label: tp('tabs.related'),
                                          content: <RequestRelatedPanel tenantSlug={tenantSlug} requestId={r.id} />,
                                      },
                                  ]
                                : []),
                        ]}
                    />
                </>
            ) : null}
        </EntityDetailLayout>
    );
}
