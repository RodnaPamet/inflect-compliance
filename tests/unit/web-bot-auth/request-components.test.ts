/**
 * The components a signed request may cover (RFC 9421, sections 2.1 and 2.2):
 * the line each writes in the signature base, and what stops a request before
 * any key is asked for. A component whose value cannot be stated exactly leaves
 * the request unverified; one that is badly formed makes it invalid.
 */
import { prepareSignedRequest, type IncomingRequest } from '@/lib/web-bot-auth/verify';

const NOW = 1_797_811_200;
const AUTHORITY = 'trust.inflect.example';
const KEYID = 'A'.repeat(43);
const AGENT = '"https://agent.example"';
const PARAMS = `;created=${NOW};expires=${NOW + 60};keyid="${KEYID}";tag="web-bot-auth"`;

interface Asked {
    components?: string;
    params?: string;
    agent?: string | null;
    search?: string | null;
    headers?: Record<string, string>;
}
function prepare({ components = '"@authority" "signature-agent"', params = PARAMS, agent = AGENT, search = '', headers = {} }: Asked) {
    const all: Record<string, string> = {
        'signature-input': `sig1=(${components})${params}`,
        signature: `sig1=:${Buffer.alloc(64).toString('base64')}:`,
        ...(agent === null ? {} : { 'signature-agent': agent }),
        ...headers,
    };
    const request: IncomingRequest = { method: 'GET', path: '/trust', search, header: (name) => all[name] ?? null };
    return prepareSignedRequest(request, { authority: AUTHORITY, now: NOW });
}

/** The first line of the base, for a request that covers `component` first. */
function lineOf(component: string, asked: Asked = {}): string | undefined {
    const out = prepare({ components: `"${component}" "@authority" "signature-agent"`, ...asked });
    return out.outcome === 'candidate' ? out.base.split('\n')[0] : undefined;
}

describe('a derived component', () => {
    it.each([
        ['@method', '?a=1', 'GET'],
        ['@scheme', '?a=1', 'https'],
        ['@path', '?a=1', '/trust'],
        ['@target-uri', '?a=1', `https://${AUTHORITY}/trust?a=1`],
        ['@request-target', '?a=1', '/trust?a=1'],
        ['@request-target', '', '/trust'],
        ['@query', '?a=1', '?a=1'],
        // RFC 9421, 2.2.7: a request with no query has the value "?".
        ['@query', '', '?'],
    ])('%s of a request with the query %j is %s', (name, search, value) => {
        expect(lineOf(name, { search })).toBe(`"${name}": ${value}`);
    });

    it.each(['@target-uri', '@request-target', '@query'])('%s cannot be stated when the query as sent is not known', (name) => {
        expect(prepare({ components: `"${name}" "@authority" "signature-agent"`, search: null })).toEqual({ outcome: 'unverified', reason: 'unsupported_component' });
    });

    it('that needs no query is stated without one, and one this verifier does not know is not', () => {
        expect(lineOf('@path', { search: null })).toBe('"@path": /trust');
        expect(prepare({ components: '"@status" "@authority" "signature-agent"' })).toEqual({ outcome: 'unverified', reason: 'unsupported_component' });
    });
});

describe('a covered header', () => {
    it('is its value without the space around it', () => {
        expect(lineOf('accept', { headers: { accept: '  text/html ' } })).toBe('"accept": text/html');
    });

    it.each([
        ['is not a header name in its canonical, lower-case form', '"Accept" "@authority" "signature-agent"', { outcome: 'invalid', reason: 'malformed' }],
        ['is not a string', 'accept "@authority" "signature-agent"', { outcome: 'invalid', reason: 'malformed' }],
        ['is covered twice', '"accept" "accept" "@authority" "signature-agent"', { outcome: 'invalid', reason: 'malformed' }],
        ['was not sent', '"digest" "@authority" "signature-agent"', { outcome: 'invalid', reason: 'component_missing' }],
        ['is asked for in another form', '"accept";sf "@authority" "signature-agent"', { outcome: 'unverified', reason: 'unsupported_component' }],
    ])('stops the request when it %s', (_what, components, verdict) => {
        expect(prepare({ components, headers: { accept: 'text/html' } })).toEqual(verdict);
    });
});

describe('the covered agent', () => {
    const DICTIONARY = 'sig1="https://agent.example", flag, n=5';
    const UNSUPPORTED = { outcome: 'unverified', reason: 'unsupported_component' };

    it('is the header itself when it is one string, or the member its key names', () => {
        expect(prepare({})).toMatchObject({ outcome: 'candidate', directoryOrigin: 'https://agent.example', keyid: KEYID });
        const member = prepare({ agent: DICTIONARY, components: '"@authority" "signature-agent";key="sig1"' });
        expect(member).toMatchObject({ outcome: 'candidate', directoryOrigin: 'https://agent.example' });
        expect(member.outcome === 'candidate' ? member.base.split('\n')[1] : null).toBe(`"signature-agent";key="sig1": ${AGENT}`);
    });

    it.each([
        ['a member of a header that is one string', AGENT, '"signature-agent";key="sig1"'],
        ['a dictionary without naming a member', DICTIONARY, '"signature-agent"'],
        ['a member by a key that is no string', DICTIONARY, '"signature-agent";key=sig1'],
        ['a member in another form as well', DICTIONARY, '"signature-agent";key="sig1";sf'],
        ['a member that is not there', DICTIONARY, '"signature-agent";key="other"'],
        ['a member that is a flag', DICTIONARY, '"signature-agent";key="flag"'],
        ['a member that is a number', DICTIONARY, '"signature-agent";key="n"'],
        ['a member that is a list', 'sig1=("https://agent.example")', '"signature-agent";key="sig1"'],
        ['two agents', 'a="https://a.example", b="https://b.example"', '"signature-agent";key="a" "signature-agent";key="b"'],
    ])('leaves the request unverified when it covers %s', (_what, agent, component) => {
        expect(prepare({ agent, components: `"@authority" ${component}` })).toEqual(UNSUPPORTED);
    });

    it.each([['an empty header', ''], ['no structured field', '"unclosed']])('makes the request invalid with %s', (_what, agent) => {
        expect(prepare({ agent })).toEqual({ outcome: 'invalid', reason: 'malformed' });
    });

    it('must be covered, and the authority too', () => {
        expect(prepare({ components: '"@authority"' })).toEqual({ outcome: 'invalid', reason: 'agent_not_covered' });
        expect(prepare({ components: '"signature-agent"' })).toEqual({ outcome: 'invalid', reason: 'authority_not_covered' });
        expect(prepare({ components: '"@authority"', agent: null })).toEqual({ outcome: 'unverified', reason: 'no_directory' });
    });
});

it.each([
    ['created', PARAMS.replace(`created=${NOW}`, `created="${NOW}"`)],
    ['expires', PARAMS.replace(`expires=${NOW + 60}`, `expires="${NOW + 60}"`)],
    ['keyid', PARAMS.replace(`keyid="${KEYID}"`, 'keyid=5')],
])('is invalid when %s is of another type', (_what, params) => {
    expect(prepare({ params })).toEqual({ outcome: 'invalid', reason: 'malformed' });
});
