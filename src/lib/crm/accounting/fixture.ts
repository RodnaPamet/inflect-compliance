/**
 * The synthetic test company (Inflect Business P07.2): a book that answers the
 * Nula adapter's requests in-process, in the documented shapes, over
 * deterministic made-up records. Every name is invented, every company number
 * is a synthetic `999…` value, and every id is derived from the connection's
 * own id, so two connections (in one workspace or two) never share a customer
 * id. Nothing here touches a network or a real company.
 *
 * Its customers include two with the same name and different ids, because a
 * book's names are not identities and the mapping screen must make a person
 * choose. It holds no invoices yet: an invoice-number lookup answers an empty
 * list.
 *
 * `faults` is a test seam: it makes an operation answer with a status, with
 * text, with another body, or not at all, so the readers and the capability
 * check can be shown to fail closed. Production code never passes it.
 */
import {
    AccountingTransportError,
    type AccountingRequest,
    type AccountingResponse,
    type AccountingTransport,
    type AccountingTransportFailure,
} from './contract';
import { NULA_PATHS } from './nula';

export type FixtureOperation = 'customers' | 'customer' | 'items' | 'templates' | 'invoicesByNumber';

export interface FixtureFaults {
    /** Answer the operation with this status and an empty JSON object. */
    status?: Partial<Record<FixtureOperation, number>>;
    /** Answer the operation with plain text. */
    text?: readonly FixtureOperation[];
    /** Answer the operation with this JSON body instead. */
    body?: Partial<Record<FixtureOperation, unknown>>;
    /** Give no answer: the transport fails with this code. */
    transport?: Partial<Record<FixtureOperation, AccountingTransportFailure>>;
}

export interface FixtureCustomer {
    id: number;
    name: string;
    eik: string;
}

export interface FixtureItem {
    id: number;
    name: string;
    unit: string;
}

export interface FixtureTemplate {
    id: number;
    name: string;
}

export interface FixtureCompany {
    customers: FixtureCustomer[];
    items: FixtureItem[];
    templates: FixtureTemplate[];
}

/** Customers per page, so that the list spans several pages. */
export const FIXTURE_CUSTOMER_PAGE_SIZE = 10;

const CUSTOMER_NAMES = [
    'Синтетика ЕООД',
    'Тестова Търговия ООД',
    'Example Trading Ltd',
    'Пробна Логистика АД',
    'Demo Consulting Ltd',
    'Образец Строй ЕООД',
    'Fixture Foods Ltd',
    'Макет Софтуер ООД',
    'Sample Retail Ltd',
    'Учебна Енергия ЕАД',
    'Placeholder Media Ltd',
    'Тест Агро ЕООД',
    'Mock Manufacturing Ltd',
    'Пример Транс ООД',
    'Dummy Health Ltd',
    // The same name as the first, on purpose: a name is not an identity.
    'Синтетика ЕООД',
    'Trial Hospitality Ltd',
    'Модел Медия ООД',
    'Specimen Labs Ltd',
    'Тестови Услуги ЕООД',
    'Prototype Motors Ltd',
    'Чернова Дизайн ООД',
    'Exemplar Finance Ltd',
] as const;

const ITEMS = [
    { name: 'Консултация (час)', unit: 'ч.' },
    { name: 'Годишен лиценз', unit: 'бр.' },
    { name: 'Support plan, monthly', unit: 'month' },
    { name: 'Обучение (ден)', unit: 'ден' },
    { name: 'Implementation package', unit: 'pc' },
    { name: 'Хардуерен модул', unit: 'бр.' },
    { name: 'Travel expenses', unit: 'pc' },
    { name: 'Audit hour', unit: 'h' },
] as const;

/** FNV-1a over the id's UTF-16 units: deterministic, no crypto, the same everywhere. */
function seedOf(connectionId: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < connectionId.length; i++) {
        hash ^= connectionId.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash;
}

/** The made-up company behind one connection. */
export function fixtureCompany(connectionId: string): FixtureCompany {
    const seed = seedOf(connectionId);
    const customerBase = 100_000 + (seed % 800_000) * 10;
    const itemBase = 5_000 + (seed % 4_000) * 10;
    return {
        customers: CUSTOMER_NAMES.map((name, i) => ({
            id: customerBase + i * 7,
            name,
            eik: `999${String((seed + i * 1237) % 1_000_000).padStart(6, '0')}`,
        })),
        items: ITEMS.map((item, i) => ({ id: itemBase + i, name: item.name, unit: item.unit })),
        templates: [
            { id: 1, name: 'Фактура' },
            { id: 2, name: 'Invoice (EN)' },
        ],
    };
}

function answer(status: number, body: unknown): AccountingResponse {
    return { status, text: JSON.stringify(body) };
}

function pageNumber(request: AccountingRequest): number | null {
    const raw = request.query?.page ?? '1';
    return /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : null;
}

function paged<T>(rows: readonly T[], page: number, size: number): AccountingResponse {
    const lastPage = Math.max(1, Math.ceil(rows.length / size));
    if (page > lastPage) return answer(404, { message: 'Not found' });
    return answer(200, {
        current_page: page,
        data: rows.slice((page - 1) * size, page * size),
        next_page: page < lastPage ? page + 1 : null,
        last_page: lastPage,
    });
}

function operationOf(request: AccountingRequest): FixtureOperation | null {
    if (request.method !== 'GET') return null;
    if (request.path === NULA_PATHS.customers) return 'customers';
    if (/^\/api\/v1\/customers\/[0-9]{1,18}$/.test(request.path)) return 'customer';
    if (request.path === NULA_PATHS.items) return 'items';
    if (request.path === NULA_PATHS.templates) return 'templates';
    if (request.path === NULA_PATHS.invoicesByNumber) return 'invoicesByNumber';
    return null;
}

/** A transport answered by the synthetic test company behind `connectionId`. */
export function fixtureTransport(connectionId: string, faults: FixtureFaults = {}): AccountingTransport {
    const company = fixtureCompany(connectionId);
    return async (request) => {
        const op = operationOf(request);
        if (!op) return answer(404, { message: 'Not found' });
        const transportFault = faults.transport?.[op];
        if (transportFault) throw new AccountingTransportError(transportFault);
        const statusFault = faults.status?.[op];
        if (statusFault !== undefined) return { ...answer(statusFault, {}), retryAfterSeconds: statusFault === 429 ? 30 : null };
        if (faults.text?.includes(op)) return { status: 200, text: 'No records' };
        if (faults.body && op in faults.body) return answer(200, faults.body[op]);
        switch (op) {
            case 'customers': {
                const page = pageNumber(request);
                return page === null ? answer(404, { message: 'Not found' }) : paged(company.customers, page, FIXTURE_CUSTOMER_PAGE_SIZE);
            }
            case 'customer': {
                const id = Number(request.path.slice(NULA_PATHS.customers.length + 1));
                const customer = company.customers.find((c) => c.id === id);
                return customer ? answer(200, { data: customer }) : answer(404, { message: 'Not found' });
            }
            case 'items': {
                const page = pageNumber(request);
                return page === null ? answer(404, { message: 'Not found' }) : paged(company.items, page, 50);
            }
            case 'templates':
                return answer(200, company.templates);
            case 'invoicesByNumber':
                return answer(200, []);
        }
    };
}
