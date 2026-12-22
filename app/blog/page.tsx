import { SectionHeading, CTABand } from '@/components/ui';
import { BlogList } from '@/components/BlogList';
import { getAllPosts, formatDate } from '@/lib/blog';
import { buildMetadata } from '@/lib/seo';

export const metadata = buildMetadata({
  title: 'Blog — Stratégies web, SEO & acquisition B2B',
  description:
    "Conseils concrets sur le SEO, la création de sites qui convertissent et la génération de leads B2B. Par l'agence Weboua.",
  path: '/blog',
});

export default function BlogIndex() {
  // Seuls les champs affichés partent vers le navigateur (pas le texte des articles).
  const posts = getAllPosts().map((p) => ({
    slug: p.slug,
    title: p.title,
    description: p.description,
    category: p.category,
    dateLabel: formatDate(p.date),
    readingMinutes: p.readingMinutes,
  }));

  return (
    <>
      <section className="container-page py-16">
        <SectionHeading
          as="h1"
          eyebrow="Le blog Weboua"
          title="Stratégies web, SEO & acquisition B2B"
          intro="Des méthodes éprouvées pour gagner des positions sur Google et transformer votre site en moteur de croissance."
        />

        {posts.length === 0 && (
          <p className="mt-16 text-center text-muted">Les premiers articles arrivent très bientôt. 🌱</p>
        )}

        <BlogList posts={posts} />
      </section>

      <CTABand />
    </>
  );
}
