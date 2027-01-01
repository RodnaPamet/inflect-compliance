import { PartiesPage, type PartiesPageProps } from '../_parties/PartiesPage';

export const dynamic = 'force-dynamic';

/** ERP's customers, by name and state, each opening beside the list. */
export default function ErpCustomersPage(props: PartiesPageProps) {
    return <PartiesPage role="CUSTOMER" {...props} />;
}
