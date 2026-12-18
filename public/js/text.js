// Free-text input hygiene. The UI renders every value with textContent (never as HTML), so these checks are defence in depth:
// they keep markup, link-like text and invisible control characters out of names and descriptions, which would otherwise be
// shown to other people (customers see business text, businesses see customer names).
// The database rules enforce the SAME limits server-side (rules/source.js, `line()` / `text()`); this module only gives friendly messages.
//
//   single-line fields: no < >, no "://" (links), no control characters (including line breaks)
//   multi-line fields : same, but line breaks and tabs are allowed
// Not blocked (the rules cannot match non-ASCII ranges reliably): invisible Unicode such as zero-width or right-to-left marks.
const CONTROL_SINGLE = /[\u0000-\u001f\u007f]/;
const CONTROL_MULTI = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function textIssue(value, label, { multiline = false } = {}) {
    const v = String(value ?? '');
    if (/[<>]/.test(v)) return `${label} “<” veya “>” karakteri içeremez.`;
    if (v.includes('://')) return `${label} bağlantı (http://, https:// vb.) içeremez.`;
    if ((multiline ? CONTROL_MULTI : CONTROL_SINGLE).test(v)) return `${label} geçersiz karakter içeriyor.`;
    return null;
}
