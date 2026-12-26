// Shopfront photo behind the opening line of /link.
export const STORY_PHOTO_URL = 'https://lxfavbzmebqqsffgyyph.supabase.co/storage/v1/object/public/public-assets/checkins/scraped_1786427658411.jpg'

// Copies of that photo on our own address, so a phone does not have to reach a second server before it can show it.
// scripts/build-link-photo.mjs makes the files and rewrites the next line while Vercel builds. Keep it null in git:
// guests can be seen in the photo and this repo is public. null = the page uses the image service, as before.
export const BUILT_STORY_PHOTO = null
