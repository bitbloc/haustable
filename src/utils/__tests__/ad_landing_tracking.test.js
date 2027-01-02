import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInNewContext, Script } from 'node:vm'
import { generateStandaloneLandingHtml } from '../../../api/link.js'

vi.hoisted(() => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://events.example.test')
    vi.stubEnv('VITE_SUPABASE_KEY', 'sb_publishable_' + 'test')
})
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }))

// The real /link HTML, with the browser, external scripts and HTTP replaced by fakes.
function landing({ internal = false, blocked = false } = {}) {
    const html = generateStandaloneLandingHtml({})
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    const scripts = Array.from(parsed.scripts).filter(s => !s.type && !s.src).map(s => s.textContent)
    for (const script of scripts) new Script(script)
    const head = scripts.find(text => text.includes('GTM-NPVTXNM9'))
    const main = scripts.find(text => text.includes('function handlePickupClick'))
    const listeners = {}
    const fetch = vi.fn().mockResolvedValue({})
    const timers = []
    const clock = (fn, ms) => timers.push([fn, ms])
    const location = new URL('https://haustable.vercel.app/link?lang=en&utm_source=google&utm_medium=cpc&utm_campaign=jan27_s&gclid=test-click&code=private')
    location.assign = vi.fn()
    const links = ['/booking','/pickup'].map(path => {
        const a = document.createElement('a')
        a.href = new URL(path, location).href
        return a
    })
    const store = new Map(internal ? [['haus_internal', '1']] : [])
    const storage = {
        getItem: k => store.get(k) || null,
        setItem: (k, value) => { if (blocked) throw Error('unavailable'); store.set(k, value) }
    }
    const appendChild = vi.fn()
    const sandbox = {
        navigator: {}, location, URL, URLSearchParams, fetch, setTimeout: clock, localStorage: storage, sessionStorage: storage,
        addEventListener: (name, fn) => { listeners[name] = fn },
        document: { createElement: () => ({}), head: { appendChild }, querySelectorAll: () => links }
    }
    sandbox.window = sandbox
    runInNewContext(head, sandbox)
    const start = main.indexOf('const lastClicks =')
    const end = main.indexOf('// Non-blocking sync check', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    runInNewContext("const PAGE_PATH='/link';" + main.slice(start, end), sandbox)
    return { sandbox, links, appendChild, fetch, timers, location }
}

describe('GTM on /link', () => {
    it('starts asynchronously once, preserves lang, and waits at most 500 ms on plain navigation', () => {
        const { sandbox, appendChild, links, timers, location, fetch } = landing({ blocked: true })
        expect(appendChild).toHaveBeenCalledOnce()
        expect(appendChild.mock.calls[0][0].src).toContain('GTM-NPVTXNM9')
        for (const link of links) {
            const query = new URLSearchParams(link.search)
            expect(query.get('lang')).toBe('en')
            expect(query.getAll('utm_campaign')).toEqual(['jan27_s'])
            expect(query.has('code')).toBe(false)
        }
        const preventDefault = vi.fn()
        sandbox.handlePickupClick({ currentTarget: links[1], preventDefault })
        expect(preventDefault).toHaveBeenCalledOnce()
        expect(location.assign).not.toHaveBeenCalled()
        expect(sandbox.dataLayer.at(-1).event).toBe('click_pickup')
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ event_name: 'click_pickup_link', utm_campaign: 'jan27_s' })
        expect(fetch.mock.calls[0][0]).toBe('https://events.example.test/rest/v1/ad_events')
        expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('Authorization')
        const logged = JSON.parse(fetch.mock.calls[0][1].body)
        expect(logged.metadata).toEqual({ has_google_click: true })
        expect(JSON.stringify(logged)).not.toContain('test-click')
        expect(new URL(links[1].href).searchParams.get('gclid')).toBe('test-click')
        expect(timers[0][1]).toBe(500)
        timers[0][0]()
        sandbox.dataLayer.at(-1).eventCallback()
        expect(location.assign).toHaveBeenCalledOnce()
        expect(location.assign).toHaveBeenCalledWith(links[1].href)
    })

    it('leaves phone, LINE and new-tab gestures alone and drops rapid duplicate clicks', () => {
        const { sandbox, links, appendChild, timers } = landing()
        sandbox.handleCallClick()
        sandbox.handleCallClick()
        sandbox.handleLineClick()
        sandbox.handleBookingClick({ currentTarget: links[0], ctrlKey: true })
        expect(sandbox.dataLayer.map(x => x.event)).toEqual(['gtm.js', 'click_call', 'click_line', 'click_booking'])
        expect(appendChild).toHaveBeenCalledOnce()
        expect(timers).toHaveLength(0)
    })

    it('skips GTM and database logs on internal devices without preventing navigation', () => {
        const { sandbox, appendChild, fetch } = landing({ internal: true })
        sandbox.handleCallClick()
        sandbox.handlePickupClick()
        sandbox.logAdEvent('page_view')
        expect(sandbox.dataLayer).toHaveLength(0)
        expect(appendChild).not.toHaveBeenCalled()
        expect(fetch).not.toHaveBeenCalled()
    })
})

// Exercise the actual SPA loader separately from the server-rendered /link.
function app(path) {
    const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html')
    const source = [...html.scripts].find(s => s.textContent.includes('GTM-NPVTXNM9')).textContent
    const location = new URL(path, 'https://example.test')
    const appendChild = vi.fn()
    const history = {
        pushState: (_, __, url) => { location.href = new URL(url, location).href },
        replaceState: (_, __, url) => { location.href = new URL(url, location).href }
    }
    const localStorage = { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() }
    const sandbox = { history, location, navigator: {}, URLSearchParams, localStorage, addEventListener: vi.fn(),
        document: { createElement: () => ({}), head: { appendChild } } }
    sandbox.window = sandbox
    runInNewContext(source, sandbox)
    return { sandbox, appendChild }
}

describe('SPA bootstrap', () => {
    it.each(['/booking', '/pickup'])('loads GTM once on %s, then marks admin navigation internal', path => {
        const { sandbox, appendChild } = app(path + '?lang=en')
        sandbox.loadGtm()
        expect(appendChild).toHaveBeenCalledOnce()
        sandbox.history.pushState({}, '', '/admin/bookings')
        expect(sandbox.__hausInternal).toBe(true)
        expect(sandbox.localStorage.setItem).toHaveBeenCalledWith('haus_internal', '1')
        expect(sandbox['ga-disable-AW-11227095880']).toBe(true)
    })

    it('skips GTM on direct admin entry even with a staff reset flag', () => {
        const { sandbox, appendChild } = app('/admin/bookings?internal=off')
        expect(appendChild).not.toHaveBeenCalled()
        expect(sandbox.__hausInternal).toBe(true)
    })
})

it('omits non-public credentials from the generated landing page', async () => {
    const value = 'server-only-test-fixture'
    vi.stubEnv('VITE_SUPABASE_KEY', value)
    try {
        vi.resetModules()
        const mod = await import('../../../api/link.js')
        const html = mod.generateStandaloneLandingHtml({})
        expect(html).not.toContain(value)
        expect(html).not.toContain('/rest/v1/ad_events')
    } finally {
        vi.unstubAllEnvs()
    }
})

it('supports the existing anonymous browser key format without copying server-role keys', async () => {
    for (const role of ['anon', 'service_role']) {
        const payload = Buffer.from(JSON.stringify({ role })).toString('base64url')
        const fixture = 'test.' + payload + '.fixture'
        vi.stubEnv('VITE_SUPABASE_URL', 'https://events.example.test')
        vi.stubEnv('VITE_SUPABASE_KEY', fixture)
        try {
            vi.resetModules()
            const mod = await import('../../../api/link.js')
            const page = mod.generateStandaloneLandingHtml({})
            expect(page.includes('Bearer ' + fixture)).toBe(role === 'anon')
            expect(page.includes(fixture)).toBe(role === 'anon')
            expect(page.includes('https://events.example.test/rest/v1/ad_events')).toBe(role === 'anon')
        } finally {
            vi.unstubAllEnvs()
        }
    }
})
