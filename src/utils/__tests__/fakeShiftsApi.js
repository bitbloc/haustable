const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * A small in-memory pos_shifts table that answers supabase-js requests the way PostgREST does, so a test
 * sees what a request really changes. `signedOut`: row level security hides every row and refuses inserts.
 */
export function answerShiftsRequest(shifts, url, method, init, signedOut = false) {
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(init.body) : null;
    if (method === 'POST') {
        if (signedOut) return json({ code: '42501', message: 'new row violates row-level security policy' }, 401);
        if (shifts.has(body.id) && (headers.get('prefer') || '').includes('ignore-duplicates')) return json([], 201);
        shifts.set(body.id, { ...shifts.get(body.id), ...body });
        return json([shifts.get(body.id)], 201);
    }
    const rows = signedOut ? [] : [...shifts.values()].filter(row => [...url.searchParams].every(([column, rule]) => {
        if (rule.startsWith('eq.')) return String(row[column]) === rule.slice(3);
        if (rule.startsWith('neq.')) return String(row[column]) !== rule.slice(4);
        if (rule.startsWith('in.')) return rule.slice(4, -1).split(',').includes(String(row[column]));
        return true;
    }));
    if (method === 'PATCH') rows.forEach(row => Object.assign(row, body));
    if (!(headers.get('accept') || '').includes('pgrst.object')) return json(rows);
    return rows[0] ? json(rows[0]) : json({ code: 'PGRST116', details: 'The result contains 0 rows' }, 406);
}
