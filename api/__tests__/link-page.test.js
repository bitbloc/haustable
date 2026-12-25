import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { generateStandaloneLandingHtml } from '../link.js'

const item = (id, name, price, extra = {}) => ({ id, name, price, image_url: `https://img.test/${id}.webp`, category_id: 1, ...extra })
const MENU = [
    item(10, 'คั่วกลิ้งผักแนม', 171, { name_en: 'Khua Kling' }),
    item(94, 'แกงส้มปลาสำลี', 183),
    item(139, 'ใบเหลียงผัดไข่ในบ้าน', 141),
    item(177, 'Happy Hour🍻 14:00-17:00 น.', 299, { is_recommended: true, description: 'โปรบ่าย ☼\n•\n*เบียร์สด*' })
]
const page = (over = {}, opts) => generateStandaloneLandingHtml({ settings: {}, menuItems: MENU, categories: [{ id: 1, name: 'กับข้าว' }], checkins: [], ...over }, opts)
const visible = html => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '')
const section = (html, from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)))

describe('/link page', () => {
    const html = page()

    it('opens on the food photo with directions first and the menu second', () => {
        const hero = section(html, '<section class="hero"', '</section>')
        expect(hero).toContain('คิดถึงใต้')
        expect(hero).toContain('hero-phone-960.webp')
        expect(hero.indexOf('id="cta-hero-map"')).toBeLessThan(hero.indexOf('id="cta-hero-menu"'))
    })

    it('takes signature names and prices from the menu and leaves out a dish that is off it', () => {
        const strip = h => section(h, 'aria-labelledby="sig-title"', '</section>')
        ;['171', '183', '141'].forEach(p => expect(strip(html)).toContain(`฿${p}`))
        const without = strip(page({ menuItems: MENU.filter(i => i.id !== 94) }))
        expect(without).not.toContain('แกงส้ม')
        expect(without).toContain('฿171')
    })

    it('keeps emoji and bullet marks from menu text off the page', () => {
        const body = visible(html)
        expect(body).toContain('Happy Hour 14:00-17:00 น.')
        expect(body).toContain('เบียร์สด')
        expect(body).not.toMatch(/🍻|☼|\*เบียร์/)
    })

    it('counts the four main buttons separately', () => {
        const bar = section(html, '<nav class="sticky-bar', '</nav>')
        ;['handleDirectionsClick', 'handleMenuClick', 'handleBookingClick', 'toggleContact', 'handleLineClick', 'handleCallClick'].forEach(fn => {
            expect(bar).toContain(fn + '(')
            expect(html).toContain(`function ${fn}(`)
        })
    })

    it('gives the café page and location ads their own opening instead of the hero', () => {
        const cafe = visible(page({}, { variant: 'cafe' })), ad = visible(page({}, { utmContent: 'naga_location' }))
        ;[cafe, ad].forEach(h => { expect(h).not.toContain('class="hero"'); expect(h).toContain('class="loc-hero') })
        expect(cafe).toContain('id="cafe-title"')
        expect(ad).toContain('id="loc-title"')
    })

    it('has every photo file it names, one h1, no id used twice, and scripts that parse', () => {
        const files = new Set([html, page({}, { variant: 'cafe' })].join('').match(/\/assets\/link\/2026-12\/[\w-]+\.(?:avif|webp)/g))
        expect(files.size).toBeGreaterThan(10)
        files.forEach(f => expect(existsSync(`public${f}`), f).toBe(true))
        expect(html.match(/<h1[ >]/g)).toHaveLength(1)
        const ids = [...visible(html).matchAll(/\sid="([^"]+)"/g)].map(m => m[1])
        expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
        const scripts = [...html.matchAll(/<script(?![^>]*(?:src=|ld\+json))[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1])
        expect(scripts.length).toBeGreaterThan(1)
        scripts.forEach(code => expect(() => new Function(code)).not.toThrow())
    })

    it('still renders with nothing but the built-in settings', () => {
        const bare = page({ menuItems: [], categories: [] })
        expect(bare).toContain('คิดถึงใต้')
        expect(bare).not.toContain('aria-labelledby="sig-title"')
        expect(visible(bare)).not.toMatch(/undefined|NaN|\[object/)
    })

    it('never invents a rating count', () => {
        expect(readFileSync('api/link.js', 'utf8')).not.toMatch(/reviewCount|ratingValue/)
    })
})
