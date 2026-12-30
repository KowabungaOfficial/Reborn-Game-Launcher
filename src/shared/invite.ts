import { pageGame } from './shops'
import type { AccountId, StoreId } from './types'

export interface SaidInvite { title?: string; from?: AccountId; ref?: string; /** Leads right into the friend's game. */ link?: string }

/** An invite in plain words, so it makes sense in every store's chat. The launcher on the other side shows a button. */
export const inviteText = (title: string, page?: string, link?: string) => (link ? `Join me in ${title}: ${link}` : `Want to play ${title} with me?${page ? ` ${page}` : ''}`)

const JOIN = /\bsteam:\/\/(?:joinlobby\/(\d{1,10})\/(\d{10,20})(?:\/(\d{10,20}))?|connect\/((?:\d{1,3}\.){3}\d{1,3}:\d{1,5}))/i
/** Finds an invite in a message, from this launcher or a link from a store. */
export function readInvite(text: string): SaidInvite | undefined {
  const link = JOIN.exec(text), said = /^(?:Join me in (.{1,120}?): \S+|Want to play (.{1,120}?) with me\?)/i.exec(text.trim()), title = said?.[1] ?? said?.[2]
  if (!link && !said) return undefined
  const at = /https:\/\/\S+/.exec(text)?.[0]
  const shop: StoreId | undefined = at && /store\.steampowered\.com/.test(at) ? 'steam' : at && /gamejolt\.com/.test(at) ? 'gamejolt' : undefined
  return { title, from: link?.[1] ? 'steam' : (shop as AccountId | undefined), ref: link?.[1] ?? (shop && at ? pageGame(shop, at)?.ref : undefined), link: link?.[0] }
}
