/**
 * Stand-ins for VIES and the European Central Bank (Inflect Business P30).
 * A test mocks `safeFetch` with `publicSources()` and turns the two brakes on
 * through a getter, so the real clients run and nothing leaves the machine.
 */
export const VIES = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';
export const ECB = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';

export interface Asked { readonly url: string; readonly body: Record<string, string> | null; readonly headers: Record<string, string> }
type Answer = () => Response | Promise<Response>;

/** What each service says next; `asked` keeps every request whole. */
export function publicSources() {
    const asked: Asked[] = [];
    const next: { vies: Answer; ecb: Answer } = { vies: viesDown, ecb: () => new Response('down', { status: 503 }) };
    const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
        asked.push({ url, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : null, headers: init?.headers as Record<string, string> });
        if (url === VIES) return next.vies();
        if (url === ECB) return next.ecb();
        throw new Error(`no stand-in for ${url}`);
    };
    return { asked, next, fetch };
}

export const viesDown: Answer = () => Response.json({ actionSucceed: false, errorWrappers: [{ error: 'MS_UNAVAILABLE' }] });

/** VIES's yes or no about a number. */
export const viesSays = (country: string, number: string, valid: boolean, over: Record<string, unknown> = {}): Answer => () =>
    Response.json({ countryCode: country, vatNumber: number, requestDate: '2027-01-04T09:00:00Z', valid, requestIdentifier: 'WAPIAAAAY1234567', name: 'KUNDE GMBH', address: 'BERLIN', ...over });

/** The bank's file with these rates, by day. */
export const ecbFile = (days: Record<string, Record<string, string>>): Answer => () =>
    new Response(`<gesmes:Envelope xmlns:gesmes="x"><Cube>${Object.entries(days)
        .map(([day, rates]) => `<Cube time="${day}">${Object.entries(rates).map(([c, r]) => `<Cube currency="${c}" rate="${r}"/>`).join('')}</Cube>`)
        .join('')}</Cube></gesmes:Envelope>`);

/**
 * The outside addresses ERP's code may name (Inflect Business P30), by file:
 * the two public services it asks while their brake is released, the pages a
 * person is sent to, and the laws a deadline was read in, which are links.
 * The reviews that hold "ERP reaches nowhere" read a file without these, so
 * any other address, or one of these in another file, still fails them.
 */
const NAMED_ADDRESSES: Readonly<Record<string, readonly string[]>> = {
    'src/lib/erp/checks/vies-client.ts': ['https://ec.europa.eu/taxation_customs/vies/'],
    'src/lib/erp/checks/ecb-client.ts': ['https://www.ecb.europa.eu/stats/eurofxref/'],
    'src/lib/erp/checks/checks-ui.ts': ['https://ec.europa.eu/taxation_customs/vies/'],
    // Where the rates of late interest were read: a link for a person, never asked (P31).
    'src/lib/erp/late-interest.ts': ['https://www.ecb.europa.eu/stats/policy_and_exchange_rates/'],
    // Where each authority published the file layout that is pinned: kept as its source, never asked (P32).
    'src/lib/erp/official/pins.ts': ['https://www.noi.bg/wp-content/uploads/', 'https://nra.web.egov.bg/upload/'],
    'src/lib/erp/nap-links-ui.ts': ['https://nra.bg', 'https://portal.nra.bg'],
    'src/lib/erp/duties/catalogue.ts': ['https://dv.parliament.bg/', 'https://www.noi.bg/', 'https://www.mlsp.government.bg/', 'https://www.registryagency.bg/'],
};

export function withoutNamedAddresses(file: string, text: string): string {
    return (NAMED_ADDRESSES[file] ?? []).reduce((rest, address) => rest.replaceAll(address, ''), text);
}
