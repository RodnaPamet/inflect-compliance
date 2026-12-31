import { readNotesVault } from '@/app-layer/usecases/notes-vault';

import { gateAdminPage } from '../_lib/admin-page-gate';
import { NotesVaultClient } from './NotesVaultClient';

export const dynamic = 'force-dynamic';

/**
 * The notes vault: import Markdown notes from a ZIP file that is opened in the
 * browser, see what the vault holds, delete it. The read is gated here, because
 * the client admin layout cannot keep it out of the payload.
 */
export default async function NotesVaultPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/notes-vault', params);
    if (!gate.allowed) return gate.forbidden;
    const view = await readNotesVault(gate.ctx);
    return <NotesVaultClient initial={JSON.parse(JSON.stringify(view))} />;
}
