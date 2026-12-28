/**
 * The web app manifest (Islestone module 8.5; `src/lib/app-manifest.ts`), in the
 * language its address names. Public and the same for everybody: it reads no
 * session and no row, only which product the host is (the audit edition has a
 * name of its own and no modules). "New work item" stands in it where the
 * deployment opens the PM module to some workspace; whoever has none of those is
 * led to their own front door (`/tenants/new-work-item`).
 */
import { NextResponse, type NextRequest } from 'next/server';

import { appManifest } from '@/lib/app-manifest';
import { brandForRequest } from '@/lib/edition/request-brand';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { resolveLocale } from '@/lib/locale-constants';
import { moduleNamesAnyWorkspace } from '@/lib/modules/tenant-modules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
    const locale = resolveLocale(req.nextUrl.searchParams.get('lang'));
    const { edition, name } = brandForRequest(req.headers);
    const offered = edition === 'COMPLIANCE' && moduleNamesAnyWorkspace('PM');
    const newWorkItem = offered ? (await workspaceTranslator(locale, 'modules.pm.workItems.new'))('title') : null;
    const manifest = appManifest({ locale, name, shortName: edition === 'COMPLIANCE' ? 'Inflect' : name, newWorkItem });
    return NextResponse.json(manifest, {
        headers: { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    });
}
