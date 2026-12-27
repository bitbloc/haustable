/**
 * Keeps a copy of server data in this browser, for the times a load fails.
 *
 * The database is the record and this is only a copy, so a failed write must never stop the
 * screen that has just saved or loaded the real data. Storage does fill up: an iPhone gives a
 * site about 5 MB, and a receipt issued there on 2026-12-27 was saved but never shown because
 * the write threw.
 * @param {string} key
 * @param {*} value - a string is stored as is, anything else as JSON
 * @returns {boolean} whether the copy was stored
 */
export function saveLocalCopy(key, value) {
    try {
        localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
        return true;
    } catch (err) {
        console.warn(`[localCopy] ${key} not stored:`, err?.name || err);
        return false;
    }
}

/**
 * Reads a copy back. A missing or broken copy gives the fallback instead of an error.
 */
export function readLocalCopy(key, fallback = null) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch {
        return fallback;
    }
}
