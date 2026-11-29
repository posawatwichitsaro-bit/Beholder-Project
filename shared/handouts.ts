import type { MapAsset } from './model.ts'

/**
 * Cutscenes (handouts, 0.14; DM-run since 0.19): text, a picture, slide pictures
 * or a Canva design that only the DM opens and presents. Players never see the
 * list: their snapshot holds the one being presented, and of its slides they can
 * load only the page the DM is on (server/app.ts).
 */
export type Handout = {
  id: string; title: string; text?: string
  /** A picture uploaded with the handout (stored like a map). */
  image?: MapAsset
  /** A Canva design shared as a view link, kept as its embed address (see canvaEmbed). */
  canva?: string
  /** 0.19: pages exported as pictures; the DM turns them and every player follows. */
  slides?: MapAsset[]
  /** Before 0.19: who it was sent to. Kept on old rooms, no longer used (every Cutscene is the DM's). */
  recipients?: 'all' | string[]
  at: number
}
/** The Cutscene the DM is presenting now (full screen for every player), and the slide page shown (0-based, 0.19). */
export type Presenting = { handoutId: string; at: number; page?: number }

export const handoutLimits = { title: 120, text: 5000, count: 200, slides: 60 }

/** The slide a presentation is on, kept inside the slides it has. */
export function currentPage(handout: Pick<Handout, 'slides'>, presenting?: Pick<Presenting, 'page'>) {
  const last = Math.max(0, (handout.slides?.length ?? 0) - 1)
  return Math.min(last, Math.max(0, presenting?.page ?? 0))
}

/**
 * A Canva share link as the address to embed, or an error in Thai. Canva's
 * "view" links look like https://www.canva.com/design/DAF1234/AbCdEf/view?utm_…;
 * the embed address is the same path with `?embed`. Edit links need a Canva
 * login, so they are refused with a hint to share a view link instead.
 */
/** A Canva short link (canva.link/…): the server follows it to the design's address first (0.18). */
export function isCanvaShortLink(input: string) {
  try { const url = new URL(input.trim()); return url.protocol === 'https:' && url.hostname === 'canva.link' && /^\/[\w-]+$/.test(url.pathname) } catch { return false }
}

export function canvaEmbed(input: string): { url: string; warning?: string } | { error: string } {
  let url: URL
  try { url = new URL(input.trim()) } catch { return { error: 'ลิงก์ Canva ไม่ถูกต้อง' } }
  if (url.protocol !== 'https:' || !/^(www\.)?canva\.com$/.test(url.hostname)) return { error: 'ใช้ลิงก์จาก canva.com เท่านั้น' }
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'design' || !parts[1] || !/^[\w-]+$/.test(parts[1])) return { error: 'ลิงก์นี้ไม่ใช่งานออกแบบของ Canva' }
  const rest = parts.slice(2)
  const token = rest[0] && !['view', 'watch', 'edit'].includes(rest[0]) ? rest[0] : undefined
  if (token && !/^[\w-]+$/.test(token)) return { error: 'ลิงก์ Canva ไม่ถูกต้อง' }
  if (rest.includes('edit')) {
    // 0.18: Canva's Share button (and canva.link) hands out edit links. With their share token they still embed as a view;
    // without one there is nothing to show.
    if (!token) return { error: 'ลิงก์นี้เป็นลิงก์แก้ไขที่ไม่มีรหัสแชร์ ใน Canva กด แชร์ แล้วคัดลอกลิงก์มาใหม่' }
    return { url: 'https://www.canva.com/design/' + parts[1] + '/' + token + '/view?embed',
      warning: 'เป็นลิงก์แก้ไข: ถ้าใน Canva ตั้งแชร์เป็น "ทุกคนที่มีลิงก์แก้ไขได้" ผู้เล่นที่แกะลิงก์ได้อาจแก้งานได้ ตั้งเป็น "ดูได้" จะปลอดภัยกว่า' }
  }
  return { url: 'https://www.canva.com/design/' + parts[1] + (token ? '/' + token : '') + '/view?embed' }
}
