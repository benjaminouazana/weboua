'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@/components/Icon';
import { Reveal } from '@/components/Reveal';
import { TOUS, listThemes, themeOf, themeSlug } from '@/lib/blog-themes';

export type BlogListPost = {
  slug: string;
  title: string;
  description: string;
  category: string;
  dateLabel: string;
  readingMinutes: number;
};

/**
 * La liste des articles avec son filtre par thème.
 * Sans filtre, le dernier article est mis « à la une ». Le thème choisi est écrit
 * dans l'adresse (?theme=seo) : un lien vers un thème se partage et se retrouve au rechargement.
 */
export function BlogList({ posts }: { posts: BlogListPost[] }) {
  const themes = useMemo(() => listThemes(posts.map((p) => p.category)), [posts]);
  const [theme, setTheme] = useState(TOUS);

  // Au chargement : le thème demandé dans l'adresse, s'il existe.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get('theme');
    const found = asked && themes.find((t) => themeSlug(t.name) === asked);
    if (found) setTheme(found.name);
  }, [themes]);

  function choose(next: string) {
    setTheme(next);
    const url = new URL(window.location.href);
    if (next === TOUS) url.searchParams.delete('theme');
    else url.searchParams.set('theme', themeSlug(next));
    window.history.replaceState(null, '', url);
  }

  const shown = theme === TOUS ? posts : posts.filter((p) => themeOf(p.category) === theme);
  const featured = theme === TOUS ? shown[0] : undefined;
  const rest = theme === TOUS ? shown.slice(1) : shown;

  const chip = (active: boolean) =>
    `inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-4 py-2 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-mint focus-visible:ring-offset-2 ${
      active
        ? 'border-forest bg-forest text-white'
        : 'border-line bg-white text-forest hover:border-mint hover:text-emerald'
    }`;
  const badge = (active: boolean) =>
    `rounded-full px-2 py-0.5 text-xs ${active ? 'bg-white/15 text-white' : 'bg-cream text-muted'}`;

  return (
    <>
      {themes.length > 1 && (
        <div className="mt-12">
          <div role="group" aria-label="Filtrer les articles par thème" className="-mx-5 flex gap-2.5 overflow-x-auto px-5 pb-2 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:justify-center sm:overflow-visible sm:px-0 sm:pb-0 [&::-webkit-scrollbar]:hidden">
            <button type="button" aria-pressed={theme === TOUS} onClick={() => choose(TOUS)} className={chip(theme === TOUS)}>
              {TOUS}
              <span className={badge(theme === TOUS)}>{posts.length}</span>
            </button>
            {themes.map((t) => (
              <button
                key={t.name}
                type="button"
                aria-pressed={theme === t.name}
                onClick={() => choose(t.name)}
                className={chip(theme === t.name)}
              >
                {t.name}
                <span className={badge(theme === t.name)}>{t.count}</span>
              </button>
            ))}
          </div>
          <p aria-live="polite" className="mt-4 text-center text-sm text-muted">
            {theme === TOUS
              ? `${posts.length} articles, du plus récent au plus ancien`
              : `${shown.length} article${shown.length > 1 ? 's' : ''} sur le thème « ${theme} »`}
          </p>
        </div>
      )}

      {featured && (
        <Reveal variant="up" className="mt-10 block">
          <Link
            href={`/blog/${featured.slug}`}
            className="group block overflow-hidden rounded-4xl border border-line bg-cream shadow-soft transition-all hover:shadow-lift"
          >
            <div className="p-8 sm:p-10">
              <div className="max-w-2xl">
                <span className="eyebrow">À la une · {featured.category}</span>
                <h2 className="mt-4 text-2xl sm:text-3xl">{featured.title}</h2>
                <p className="mt-3 text-muted">{featured.description}</p>
                <div className="mt-5 flex items-center gap-3 text-sm text-muted">
                  <span>{featured.dateLabel}</span>
                  <span aria-hidden>·</span>
                  <span>{featured.readingMinutes} min de lecture</span>
                </div>
                <span className="mt-6 inline-flex items-center gap-1.5 font-semibold text-emerald">
                  Lire l&apos;article
                  <Icon name="arrow" className="h-4 w-4 transition-transform group-hover:translate-x-1" />
                </span>
              </div>
            </div>
          </Link>
        </Reveal>
      )}

      {rest.length > 0 && (
        // La clé change avec le thème : la grille se remonte et ses cartes rejouent leur entrée.
        <div key={theme} className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {rest.map((post, i) => (
            <Reveal key={post.slug} variant="up" delay={(i % 3) * 90} className="h-full">
              <Link href={`/blog/${post.slug}`} className="card group flex h-full flex-col hover:-translate-y-1 hover:border-mint">
                <span className="text-xs font-semibold uppercase tracking-wider text-emerald">{post.category}</span>
                <h3 className="mt-3 text-lg leading-snug">{post.title}</h3>
                <p className="mt-2 flex-1 text-sm text-muted">{post.description}</p>
                <div className="mt-5 flex items-center gap-2 text-xs text-muted">
                  <span>{post.dateLabel}</span>
                  <span aria-hidden>·</span>
                  <span>{post.readingMinutes} min</span>
                </div>
              </Link>
            </Reveal>
          ))}
        </div>
      )}
    </>
  );
}
