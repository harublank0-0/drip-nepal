import { toNepalMobileE164 } from '../format/phone.js'

/*
 * A shop's social links (docs/04a §6.1; 01 AC-FR-SHOP-003-4; T-UI-070). Only
 * the handle, or for WhatsApp the number, is stored, and the address is built
 * here, so a button on the site never leads anywhere but to that service.
 * `socialValue` is what the server keeps of what a vendor typed: a handle
 * (`@myshop`), or the address of their profile; null for anything else.
 */
export const SOCIAL_PLATFORMS = ['whatsapp', 'instagram', 'tiktok', 'facebook'] as const
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number]
export type SocialValues = Record<SocialPlatform, string | null>
export type SocialLink = { platform: SocialPlatform; href: string }
// A shop that has filled none in.
export const NO_SOCIAL: SocialValues = {
  whatsapp: null,
  instagram: null,
  tiktok: null,
  facebook: null,
}

// The stored form of each handle; the database checks the same (`shops_*_check`).
export const INSTAGRAM_PATTERN = /^[A-Za-z0-9._]{1,30}$/
export const TIKTOK_PATTERN = /^[A-Za-z0-9._]{2,24}$/
export const FACEBOOK_PATTERN = /^([A-Za-z0-9.]{5,50}|profile\.php\?id=[0-9]{5,20})$/

const HOSTS = {
  instagram: ['instagram.com', 'www.instagram.com'],
  tiktok: ['tiktok.com', 'www.tiktok.com'],
  facebook: ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'fb.com'],
}
// The services' own pages, which are no profile's name, typed or pasted.
const OWN_PAGES: Record<keyof typeof HOSTS, ReadonlySet<string>> = {
  instagram: new Set(['explore', 'reels', 'accounts', 'direct', 'stories']),
  tiktok: new Set(),
  facebook: new Set([
    'share',
    'sharer',
    'groups',
    'watch',
    'pages',
    'people',
    'events',
    'marketplace',
    'profile.php',
  ]),
}

// The address `input` names on one of `hosts`, or null for another one.
function address(input: string, hosts: string[]) {
  let url: URL
  try {
    url = new URL(input.includes('://') ? input : `https://${input}`)
  } catch {
    return null
  }
  const web = url.protocol === 'https:' || url.protocol === 'http:'
  if (!web || url.username !== '' || url.password !== '' || url.port !== '') return null
  return hosts.includes(url.hostname) ? url : null
}

// What the profile's address says, in the stored form; null when it is not a profile's.
function fromAddress(platform: keyof typeof HOSTS, input: string) {
  const url = address(input, HOSTS[platform])
  if (!url) return null
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length !== 1) return null
  const [part] = parts
  if (platform === 'tiktok') return part.startsWith('@') ? part.slice(1) : null
  if (platform === 'instagram') return part
  return part === 'profile.php' ? `profile.php?id=${url.searchParams.get('id') ?? ''}` : part
}

export function socialValue(platform: SocialPlatform, input: string): string | null {
  const typed = input.trim()
  if (platform === 'whatsapp') return toNepalMobileE164(typed)
  // A handle has no slash; anything with one, or with a scheme, is read as an address.
  const isAddress = typed.includes('/') || typed.includes(':')
  const value = isAddress ? fromAddress(platform, typed) : typed.replace(/^@/, '')
  if (value === null || OWN_PAGES[platform].has(value.toLowerCase())) return null
  const pattern = {
    instagram: INSTAGRAM_PATTERN,
    tiktok: TIKTOK_PATTERN,
    facebook: FACEBOOK_PATTERN,
  }[platform]
  return pattern.test(value) ? value : null
}

function href(platform: SocialPlatform, value: string, message: string | undefined) {
  if (platform === 'instagram') return `https://www.instagram.com/${value}/`
  if (platform === 'tiktok') return `https://www.tiktok.com/@${value}`
  if (platform === 'facebook') return `https://www.facebook.com/${value}`
  const chat = `https://wa.me/${value.replace('+', '')}`
  return message ? `${chat}?text=${encodeURIComponent(message)}` : chat
}

// A link for each one filled in, WhatsApp first; `message` is typed into its chat.
export function shopLinks(values: SocialValues, message?: string): SocialLink[] {
  return SOCIAL_PLATFORMS.flatMap((platform) => {
    const value = values[platform]
    return value ? [{ platform, href: href(platform, value, message) }] : []
  })
}
