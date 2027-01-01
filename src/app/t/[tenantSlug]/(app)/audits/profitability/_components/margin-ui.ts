'use client';

/** The addresses the pages of a margin share (Infleqt Audit 8a). */
import { RUNS_PATH } from '../../inventory/valuation/_components/valuation-ui';

export const marginsPath = (auditId: string) => `${RUNS_PATH}?${new URLSearchParams({ auditId, procedure: 'MARGIN' }).toString()}`;

export const marginsHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/profitability${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
export const newMarginHref = (tenantSlug: string, auditId?: string, salesId?: string) =>
    `/t/${tenantSlug}/audits/profitability/new?${new URLSearchParams({ ...(auditId ? { audit: auditId } : {}), ...(salesId ? { sales: salesId } : {}) }).toString()}`;
export const marginHref = (tenantSlug: string, runId: string) => `/t/${tenantSlug}/audits/profitability/${encodeURIComponent(runId)}`;
