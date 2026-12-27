/**
 * True when an error means the request never reached the database (offline, DNS, timeout),
 * as opposed to the database answering with a refusal (PostgREST/Postgres error code).
 */
export function isNetworkError(err) {
    if (!err) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const msg = String(err.message || err).toLowerCase();
    if (err.name === 'TypeError' && /fetch|network|load failed/.test(msg)) return true;
    if (/failed to fetch|networkerror|network request failed|load failed|timeout|timed out|err_internet|err_network|err_connection/.test(msg)) return true;
    // A Postgres / PostgREST answer carries a code (e.g. 42501, 23514, PGRST204): the server was reached
    if (err.code && String(err.code).length > 0) return false;
    return false;
}
