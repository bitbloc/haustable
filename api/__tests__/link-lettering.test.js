import { describe, it, expect } from 'vitest'
import { storyLineHtml } from '../link.js'
import { LETTERING } from '../_link-lettering.js'

const letters = html => (html.match(/<path /g) || []).length
const spoken = html => (html.match(/<span class="fc-vh">(.*?)<\/span>/) || [])[1]
// One outline per letter: Thai vowels and tone marks above or below a consonant belong to its outline
const base = text => text.replace(/[\s\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, '').length

// The big words on the /link opening are outlines, so the words in link.js and the drawing can drift apart
describe('/link opening words', () => {
    it.each(['th', 'en'])('draws as many letters as the %s line says', lang => {
        const html = storyLineHtml(lang)
        expect(letters(html)).toBe(base(spoken(html)))
    })
    it('keeps the words as text for screen readers and hides the drawing from them', () => {
        const html = storyLineHtml('th')
        expect(spoken(html)).toBe('จริตจัด รสชัดเจน')
        expect(html.match(/<svg /g)).toHaveLength(2)
        expect(html.match(/aria-hidden="true"/g)).toHaveLength(2)
    })
    it('sets Chinese and Lao in type: the poster typeface has no such letters', () => {
        for (const lang of ['zh', 'lo']) {
            expect(LETTERING[lang]).toBeUndefined()
            expect(storyLineHtml(lang)).not.toContain('<svg')
        }
    })
})
