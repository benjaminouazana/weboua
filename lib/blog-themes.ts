/**
 * Thèmes du blog, pour le filtre de la page /blog.
 *
 * Un thème regroupe les rubriques proches écrites dans les articles
 * (« SEO » et « SEO local », « Actu SEO » et « Actu sécurité »…), sans toucher aux articles.
 * Ce fichier n'importe rien : il sert côté serveur et côté navigateur.
 */

export const TOUS = 'Tous';

/** Le thème d'une rubrique d'article. */
export function themeOf(category: string): string {
  const c = (category || '').trim();
  if (/^actu/i.test(c)) return 'Actualité';
  if (/^seo/i.test(c)) return 'SEO';
  if (/^automatisation/i.test(c)) return 'Automatisation & IA';
  return c || 'Autres';
}

/** « Automatisation & IA » → « automatisation-ia » (pour l'adresse ?theme=…). */
export function themeSlug(theme: string): string {
  return theme
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Les thèmes présents, avec leur nombre d'articles : « Actualité » d'abord,
 * puis du plus fourni au moins fourni (à égalité, ordre alphabétique).
 */
export function listThemes(categories: string[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const c of categories) {
    const t = themeOf(c);
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) => {
    if (a.name === 'Actualité') return -1;
    if (b.name === 'Actualité') return 1;
    return b.count - a.count || a.name.localeCompare(b.name, 'fr');
  });
}
