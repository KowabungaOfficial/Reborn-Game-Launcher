/** Folder name used for a game's saves, the same on every PC. */
export function slugify(title: string): string {
  // The signs go first: normalizing would turn ™ into the letters "TM".
  const s = title.replace(/[™®©]/g, '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[’'`]/g, '').replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  return s || 'game'
}

export const normTitle = (t: string) => slugify(t).replace(/-/g, '')

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
