/**
 * `next-intl` for the PM module's rendered tests whose copy counts things
 * (Islestone module A15): the repository's manual mock words plain
 * parameters only, so this one answers `useTranslations` with the mock's own
 * `createTranslator` over the real English catalogue, ICU plurals included.
 * A translator is the same function for a namespace on every render, as the
 * real hook's is.
 *
 *     jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
 *
 * A test of the Bulgarian copy passes the locale to answer in:
 * `pmIntlMock(() => mockLocale)`.
 */
type Locale = 'en' | 'bg';
type Translator = ((key: string, params?: Record<string, unknown>) => string) & { /** Is there copy under this key? */ has?: (key: string) => boolean };

/** What a dotted path names in the catalogue. */
const at = (catalogue: unknown, dotted: string): unknown => dotted.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], catalogue);

export function pmIntlMock(localeOf: () => Locale = () => 'en') {
    const mock = jest.requireActual('../../__mocks__/next-intl.js') as {
        createTranslator: (input: { locale: string; messages: unknown; namespace?: string }) => Translator;
    } & Record<string, unknown>;
    const messages: Record<Locale, unknown> = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') };
    const translators = new Map<string, Translator>();
    return {
        ...mock,
        useLocale: () => localeOf(),
        useTranslations: (namespace?: string) => {
            const locale = localeOf();
            const id = `${locale}:${namespace}`;
            const held = translators.get(id);
            if (held) return held;
            const made = mock.createTranslator({ locale, messages: messages[locale], namespace });
            // Without a namespace a key is the whole path, as the library reads it.
            made.has = (key) => at(messages[locale], namespace ? `${namespace}.${key}` : key) !== undefined;
            translators.set(id, made);
            return made;
        },
    };
}
