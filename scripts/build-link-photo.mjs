// Makes the light copies of the /link shopfront photo during a Vercel build (see api/_link-photo.js).
// It must never fail a build: when anything goes wrong the page keeps loading the photo from the image service.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { STORY_PHOTO_URL } from '../api/_link-photo.js'

// [width, AVIF quality]: phones with denser screens hide more compression
const SIZES = [[640, 50], [828, 46], [1080, 42]]
const MODULE = new URL('../api/_link-photo.js', import.meta.url)
const OUT = new URL('../dist/assets/link/', import.meta.url)

async function build() {
    const res = await fetch(STORY_PHOTO_URL, { signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`photo answered ${res.status}`)
    const source = Buffer.from(await res.arrayBuffer())
    const { default: sharp } = await import('sharp')

    // /assets/* is cached for a year, so a new photo or a new setting needs a new name
    const hash = createHash('sha256').update(source).update(JSON.stringify(SIZES)).digest('hex').slice(0, 10)
    await mkdir(OUT, { recursive: true })
    const files = await Promise.all(SIZES.map(async ([w, quality]) => {
        const name = `shopfront-${hash}-${w}.avif`
        // 4:5 from the top: the shop sign sits high in the frame
        const file = await sharp(source).rotate().resize(w, Math.round(w * 5 / 4), { fit: 'cover', position: 'top' }).avif({ quality, effort: 6 }).toBuffer()
        await writeFile(new URL(name, OUT), file)
        console.log(`[link-photo] ${name} ${Math.round(file.length / 1024)} KB`)
        return `/assets/link/${name} ${w}w`
    }))

    const code = await readFile(MODULE, 'utf8')
    const next = code.replace(/^export const BUILT_STORY_PHOTO = .*$/m, () => `export const BUILT_STORY_PHOTO = ${JSON.stringify({ source: STORY_PHOTO_URL, srcset: files.join(', ') })}`)
    if (next === code) throw new Error('BUILT_STORY_PHOTO line not found')
    await writeFile(MODULE, next)
}

if (process.env.VERCEL || process.argv.includes('--force')) {
    try { await build() } catch (err) { console.warn('[link-photo] skipped, the page uses the image service:', err.message) }
} else {
    console.log('[link-photo] only runs on Vercel')
}
