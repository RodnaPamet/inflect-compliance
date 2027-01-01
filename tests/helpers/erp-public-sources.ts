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
