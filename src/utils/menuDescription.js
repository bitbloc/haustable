// Menu descriptions are typed by hand in the back office, with "***" around notes. Customer pages show them without the
// marks. api/link.js does the same for /link in tidyDescriptions (it cannot import from src).
export function cleanMenuDescription(text) {
    return String(text || '').replace(/\*+/g, '').replace(/^\s*มีเมนูนี้มี/, 'เมนูนี้มี').trim()
}
