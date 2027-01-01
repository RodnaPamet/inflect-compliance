import { PartiesPage, type PartiesPageProps } from '../_parties/PartiesPage';

export const dynamic = 'force-dynamic';

/** ERP's suppliers, by name and state, each opening beside the list. */
export default function ErpSuppliersPage(props: PartiesPageProps) {
    return <PartiesPage role="SUPPLIER" {...props} />;
}
