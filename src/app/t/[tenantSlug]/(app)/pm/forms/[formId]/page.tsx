import { IntakeFormPage } from '@/components/pm/intake/IntakeFormPage';
import { formPageContext } from '@/lib/pm/server/intake-pages.server';

export const dynamic = 'force-dynamic';

/** One internal form (Islestone module A8). A form that is not open to the reader is a 404. */
export default async function PmFormPage({ params }: { params: Promise<{ tenantSlug: string; formId: string }> }) {
    const { tenantSlug, formId } = await params;
    const { form } = await formPageContext(tenantSlug, decodeURIComponent(formId));
    return <IntakeFormPage form={form} back={{ smart: true }} />;
}
