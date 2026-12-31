/**
 * The currencies a dataset may be in (Infleqt Audit 6b): the lev and the euro
 * first, then every other of ISO 4217 a file of money is kept in. Pure.
 */
export const DATASET_CURRENCIES: readonly string[] = (
    'EUR BGN ' +
    'AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD ' +
    'EGP ERN ETB FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT ' +
    'LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG ' +
    'QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS ' +
    'VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG'
).split(' ');

const WRITTEN: Readonly<Record<string, string>> = {
    'лв': 'BGN', 'лев': 'BGN', 'лева': 'BGN', 'бгн': 'BGN',
    '€': 'EUR', 'евро': 'EUR', 'euro': 'EUR',
    '$': 'USD', '£': 'GBP',
};

/** The code a cell or a header means: `лв.`, `€` and `eur` as well as the code itself. Null for anything else. */
export function currencyWritten(text: string): string | null {
    const word = text.trim().toLowerCase().replace(/\.$/, '');
    const code = word.toUpperCase();
    return DATASET_CURRENCIES.includes(code) ? code : Object.hasOwn(WRITTEN, word) ? WRITTEN[word]! : null;
}
