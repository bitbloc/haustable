import { describe, it, expect } from 'vitest'
import { storyPhoto } from '../link.js'
import { STORY_PHOTO_URL, BUILT_STORY_PHOTO } from '../_link-photo.js'

const built = { source: STORY_PHOTO_URL, srcset: '/assets/link/shopfront-abc-640.avif 640w' }

// The opening photo of /link: light copies on our own address when the build made them, else the image service
describe('storyPhoto', () => {
    it('offers the light copies only for the photo they were made from', () => {
        expect(storyPhoto(STORY_PHOTO_URL, built).avif).toBe(built.srcset)
        expect(storyPhoto('https://example.test/new-shopfront.jpg', built).avif).toBe('')
    })
    it('always keeps the image service as the fallback', () => {
        for (const b of [built, null]) {
            const photo = storyPhoto(STORY_PHOTO_URL, b)
            expect(photo.href).toContain('https://wsrv.nl/')
            expect(photo.srcset.split(', ')).toHaveLength(3)
        }
        expect(storyPhoto(STORY_PHOTO_URL, null).avif).toBe('')
    })
    it('has no built copies in git: guests are in the photo and the repo is public', () => {
        expect(BUILT_STORY_PHOTO).toBeNull()
    })
})
