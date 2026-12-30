#!/usr/bin/env node
// @ts-check
/**
 * Robot d'actualité — Weboua
 * --------------------------
 * 1. Cherche sur le web UNE actualité récente et vérifiable, utile à un dirigeant
 *    (Google/SEO, IA, sécurité et pannes, règles et réseaux sociaux).
 * 2. Vérifie que ses sources existent vraiment.
 * 3. Rédige l'article : l'agence raconte, Benjamin donne son avis et une solution.
 * 4. Écrit content/blog/<slug>.mdx et content/linkedin/<slug>.md.
 *
 * S'il ne trouve rien, il cherche une seconde fois avec des critères élargis (10 jours,
 * et un sujet déjà traité s'il y a du nouveau). Toujours sans actualité solide ou sans
 * source vérifiée, il ne publie RIEN ce jour-là (et dit par e-mail ce qu'il a écarté). Une erreur technique fait échouer le job.
 *
 * Lancé par GitHub Actions 2x/semaine. Variables d'environnement :
 *   ANTHROPIC_API_KEY  (obligatoire) — clé API Claude
 *   ARTICLE_MODEL      (optionnel)  — id du modèle, défaut : claude-opus-5-5
 *   RESEND_API_KEY     (optionnel)  — pour recevoir le post LinkedIn par e-mail
 *
 * La recherche web doit être activée pour l'organisation dans la console Claude.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import matter from 'gray-matter';

const ROOT = process.cwd();
const BLOG_DIR = path.join(ROOT, 'content', 'blog');
const LINKEDIN_DIR = path.join(ROOT, 'content', 'linkedin');
const MODEL = process.env.ARTICLE_MODEL || 'claude-opus-5-5';
// Si le modèle décline une demande, l'API la rejoue sur son modèle de repli.
const BETAS = ['server-side-fallback-2026-07-01'];
// Deux passages : le second n'a lieu que si le premier n'a rien donné.
const PASSAGES = [
  { nom: 'normal', ageMax: 7, recherches: 8, suites: false },
  { nom: 'élargi', ageMax: 10, recherches: 12, suites: true },
];

const INTERNAL_LINKS = {
  '/audit-seo-performance': 'audit SEO gratuit',
  '/creation-de-sites-internet': 'création de site internet',
  '/seo-referencement-naturel': 'référencement naturel',
  '/automatisation': 'automatisation et IA',
  '/leads-b2b': 'génération de leads B2B',
  '/campagnes-email': 'campagnes email',
  '/contact': 'contact',
};

const CATEGORIES = ['Actu SEO', 'Actu IA', 'Actu sécurité', 'Actu réglementation', 'Actu réseaux sociaux'];
// Une actualité réglementaire n'est publiée que si une source officielle la confirme.
const SOURCE_OFFICIELLE = /(\.gouv\.fr|(^|\.)cnil\.fr|(^|\.)europa\.eu|(^|\.)service-public\.fr)$/i;

/** Arrêt sans publication : ce n'est pas une panne, juste « pas d'article aujourd'hui ». */
export class PasDArticle extends Error {
  /** @param {string} message @param {string[]} [pistes] les actualités envisagées puis écartées */
  constructor(message, pistes = []) {
    super(message);
    this.pistes = pistes;
  }
}

function todayISO(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function slugify(str) {
  return str
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/** Même page = même adresse, sans fragment, sans paramètres de suivi, sans « / » final. */
export function normaliserUrl(brut) {
  try {
    const u = new URL(String(brut).trim().replace(/[).,;»"']+$/, ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|mc_|ref$)/i.test(k)) u.searchParams.delete(k);
    }
    return u.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

/** Les derniers articles : pour ne pas traiter deux fois la même actualité. */
export function articlesRecents(dir = BLOG_DIR, max = 15) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.mdx'))
    .map((f) => {
      const { data } = matter(fs.readFileSync(path.join(dir, f), 'utf-8'));
      return {
        title: String(data.title || ''),
        date: String(data.date || ''),
        category: String(data.category || ''),
        sources: Array.isArray(data.sources) ? data.sources.map(String) : [],
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, max);
}

/**
 * Un tour complet de l'API, en streaming. La recherche web tourne côté serveur :
 * si le tour est mis en pause (« pause_turn »), on renvoie la réponse telle quelle
 * pour qu'il reprenne.
 * @param {Anthropic} client
 * @param {Parameters<Anthropic['beta']['messages']['stream']>[0]} params
 */
export async function tourComplet(client, params) {
  const messages = [...params.messages];
  const reponses = [];
  let container;
  for (let reprise = 0; reprise < 6; reprise++) {
    const message = await client.beta.messages
      .stream({ ...params, messages, ...(container ? { container } : {}) })
      .finalMessage();
    reponses.push(message);
    if (message.container?.id) container = message.container.id;
    if (message.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: message.content });
      continue;
    }
    if (message.stop_reason === 'refusal') {
      throw new Error(`Le modèle a décliné la demande (${message.stop_details?.category ?? 'sans catégorie'}).`);
    }
    if (message.stop_reason === 'max_tokens') {
      throw new Error('Réponse coupée (max_tokens atteint).');
    }
    return reponses;
  }
  throw new Error('Trop de reprises de la recherche web.');
}

function texteDe(reponses) {
  const derniere = reponses[reponses.length - 1];
  return derniere.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
}

/** Les pages réellement renvoyées par la recherche web (adresse normalisée → titre). */
export function pagesTrouvees(reponses) {
  const pages = new Map();
  const ajouter = (url, titre) => {
    const n = normaliserUrl(url);
    if (n && !pages.has(n)) pages.set(n, String(titre || '').trim());
  };
  for (const reponse of reponses) {
    for (const bloc of reponse.content) {
      if (bloc.type === 'web_search_tool_result' && Array.isArray(bloc.content)) {
        for (const r of bloc.content) if (r.type === 'web_search_result') ajouter(r.url, r.title);
      }
      if (bloc.type === 'text') {
        for (const c of bloc.citations ?? []) {
          if (c.type === 'web_search_result_location') ajouter(c.url, c.title);
        }
      }
    }
  }
  return pages;
}

function promptRecherche({ aujourdhui, recents, passage }) {
  const dejaTraite = recents.length
    ? recents.map((a) => `- ${a.date} · ${a.category} · ${a.title}${a.sources.length ? ` (${a.sources[0]})` : ''}`).join('\n')
    : '- (aucun)';
  const famillesRecentes = recents.slice(0, 3).map((a) => a.category).filter(Boolean).join(', ') || 'aucune';

  return `Nous sommes le ${aujourdhui}. Tu fais la veille pour le blog de Weboua, une agence web française (création de sites, SEO, automatisation et IA, prospection B2B, maintenance et sécurité de sites, dont WordPress).

Trouve, avec la recherche web, UNE actualité à traiter aujourd'hui. Fais plusieurs recherches et recoupe.

Familles suivies :
- Google et le SEO (mises à jour, résultats de recherche, Google Business Profile)
- l'IA pour les entreprises (nouveautés des assistants et des outils d'automatisation, côté usage)
- sécurité et pannes (failles WordPress ou d'extensions, piratages, pannes d'hébergeurs ou de services)
- règles et réseaux sociaux (nouvelles obligations en France ou en Europe, changements de LinkedIn, Meta, etc.)

Pages à consulter en priorité, elles publient souvent :
- le tableau de bord de Google Search (status.search.google.com) et le blog Google Search Central
- le blog de Wordfence et les actualités de WordPress.org
- cnil.fr, cybermalveillance.gouv.fr, economie.gouv.fr, impots.gouv.fr
- les blogs officiels de LinkedIn, Meta, OpenAI, Anthropic et Google

Critères, tous obligatoires :
1. Publiée ou annoncée il y a ${passage.ageMax} jours au maximum. Vérifie la date sur la source.
2. Confirmée par au moins une source fiable que tu as réellement ouverte dans tes résultats, de préférence la source d'origine (blog officiel, communiqué, autorité publique, éditeur du logiciel). Pour une règle ou une obligation, une source officielle (gouv.fr, cnil.fr, europa.eu) est indispensable.
3. Elle change quelque chose de concret pour un dirigeant d'entreprise français, pas seulement pour des techniciens.
4. Weboua peut y apporter une vraie réponse (site, référencement, sécurité, automatisation, e-mails).
5. Pas une rumeur, pas un simple avis, pas un contenu promotionnel.
6. Tu dois avoir lu le contenu de la source d'origine, pas seulement son titre ou un résumé fait par un autre site. Si tu n'as pas pu la lire, choisis une autre actualité. L'adresse d'une source est celle de la page précise (l'alerte, le communiqué), jamais la page d'accueil d'un blog ou d'un site.
7. Quand un article résume un document officiel (documentation, communiqué, texte de loi), ouvre ce document et rapporte ce qu'il dit, lui, avec son adresse. Si tu n'as pas pu l'ouvrir, écris-le dans CE_QU_ON_NE_SAIT_PAS.

${passage.suites
    ? `Déjà traité récemment :
${dejaTraite}
Tu peux revenir sur un de ces sujets, mais seulement si un fait NOUVEAU a été publié depuis la date de l'article. Dans ce cas, ACTU et DATE portent sur ce fait nouveau, pas sur l'ancien.
Une première recherche n'a rien donné : sois plus large dans les sujets. Une nouveauté modeste mais utile et bien sourcée convient. Ne sois pas plus souple sur les sources.`
    : `Déjà traité récemment, à ne pas refaire :
${dejaTraite}`}
Les derniers articles portaient sur : ${famillesRecentes}. À intérêt égal, choisis une autre famille.

Si aucune actualité ne remplit tous les critères, réponds uniquement sous cette forme :
AUCUNE_ACTU
PISTES_ECARTEES:
- une actualité envisagée | sa date | le critère qui a manqué (cinq lignes au maximum)

Sinon, réponds exactement sous cette forme, sans rien ajouter :
ACTU: une phrase qui dit ce qui s'est passé
DATE: AAAA-MM-JJ (date de l'annonce)
FAMILLE: seo | ia | securite | regles | reseaux
FAITS:
- un fait vérifié par ligne, avec entre parenthèses l'adresse de la page qui le dit
CE_QU_ON_NE_SAIT_PAS: ce qui reste flou ou non confirmé (ou « rien »)
POUR_UN_DIRIGEANT: ce que ça change concrètement, et pour qui
SOURCES:
- adresse complète | titre de la page | éditeur | date

N'écris que des faits lus dans tes résultats de recherche. N'invente aucune adresse : recopie-les telles qu'elles apparaissent.`;
}

/**
 * Étape 1 — la veille. Renvoie le dossier d'actualité et les pages vues par la recherche.
 * @param {Anthropic} client
 * @param {{ aujourdhui: string, recents: ReturnType<typeof articlesRecents>, passage?: typeof PASSAGES[number] }} contexte
 */
export async function chercherActu(client, { aujourdhui, recents, passage = PASSAGES[0] }) {
  const reponses = await tourComplet(client, {
    model: MODEL,
    max_tokens: 32000,
    betas: BETAS,
    fallbacks: 'default',
    output_config: { effort: 'medium' },
    tools: [
      {
        type: 'web_search_20260318',
        name: 'web_search',
        max_uses: passage.recherches,
        user_location: { type: 'approximate', country: 'FR', timezone: 'Europe/Paris' },
      },
    ],
    messages: [{ role: 'user', content: promptRecherche({ aujourdhui, recents, passage }) }],
  });
  return { dossier: texteDe(reponses), pages: pagesTrouvees(reponses) };
}

/** La page répond-elle ? (certains sites refusent les robots : 401/403/429 = elle existe.) */
export async function pageExiste(url, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; WebouaVeille/1.0; +https://weboua.com)' },
    });
    if (res.status < 400) return 'ok';
    if ([401, 403, 429].includes(res.status)) return 'protegee';
    return 'absente';
  } catch {
    return 'injoignable';
  }
}

/**
 * Étape 2 — les sources. Une adresse est retenue si la recherche web l'a réellement
 * renvoyée (et qu'elle n'est pas en 404), ou si elle répond normalement.
 * Une adresse seulement écrite par le modèle et qui ne répond pas est écartée.
 */
export async function verifierSources(dossier, pages, fetchImpl = fetch) {
  const candidates = new Map();
  const bloc = dossier.split(/^SOURCES:\s*$/m)[1] ?? '';
  for (const ligne of bloc.split('\n')) {
    const [adresse, titre] = ligne.replace(/^\s*-\s*/, '').split('|').map((s) => s.trim());
    const n = normaliserUrl(adresse);
    if (n) candidates.set(n, titre || pages.get(n) || '');
  }
  for (const m of dossier.matchAll(/https?:\/\/[^\s)|>\]]+/g)) {
    const n = normaliserUrl(m[0]);
    if (n && !candidates.has(n)) candidates.set(n, pages.get(n) || '');
  }

  const sources = [];
  for (const [url, titre] of candidates) {
    const etat = await pageExiste(url, fetchImpl);
    const vueParLaRecherche = pages.has(url);
    const retenue = etat === 'ok' || (vueParLaRecherche && etat !== 'absente');
    console.log(`   ${retenue ? '✓' : '✗'} ${url} (${etat}${vueParLaRecherche ? ', vue par la recherche' : ''})`);
    if (retenue) sources.push({ url, title: titre || pages.get(url) || new URL(url).hostname });
  }
  return sources;
}

export function dateDuDossier(dossier) {
  const m = dossier.match(/^DATE:\s*(\d{4}-\d{2}-\d{2})/m);
  return m ? m[1] : null;
}

/** Les actualités que la veille a envisagées puis écartées, une par ligne. */
export function pistesEcartees(dossier) {
  const bloc = String(dossier).split(/^PISTES_ECARTEES:\s*$/m)[1] ?? '';
  return bloc
    .split('\n')
    .map((l) => l.replace(/^\s*-\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 5);
}

/**
 * L'actualité a-t-elle déjà été traitée ? Oui si toutes ses sources ont déjà servi.
 * Avec `suites`, un fait daté d'après le dernier article qui utilisait ces sources est
 * accepté : une même page officielle (tableau de bord Google…) est complétée au fil du temps.
 */
export function dejaTraitee(sources, recents, date, suites) {
  const vues = new Map();
  for (const a of recents) {
    for (const s of a.sources) {
      const n = normaliserUrl(s);
      if (n && (vues.get(n) ?? '') < a.date) vues.set(n, a.date);
    }
  }
  if (!sources.every((s) => vues.has(s.url))) return false;
  const dernier = sources.map((s) => vues.get(s.url)).sort().at(-1);
  return !(suites && date > dernier);
}

/** Un passage de veille complet : recherche, date, sources. Lève PasDArticle s'il ne donne rien. */
async function veiller({ client, fetchImpl, aujourdhui, recents, passage }) {
  console.log(`🔎 Passage ${passage.nom} (${passage.ageMax} jours, ${passage.recherches} recherches)`);
  const { dossier, pages } = await chercherActu(client, { aujourdhui, recents, passage });
  if (!dossier || /AUCUNE_ACTU/.test(dossier)) {
    throw new PasDArticle('aucune actualité assez solide trouvée', pistesEcartees(dossier));
  }
  const actu = dossier.match(/^ACTU:\s*(.+)$/m)?.[1] ?? '(sans titre)';
  const refuser = (raison) => new PasDArticle(raison, [actu]);

  const date = dateDuDossier(dossier);
  if (!date) throw refuser("la veille n'a pas daté l'actualité");
  const age = Math.round((Date.parse(aujourdhui) - Date.parse(date)) / 86400000);
  if (!(age >= 0 && age <= passage.ageMax)) throw refuser(`actualité trop ancienne ou mal datée (${date})`);

  console.log(`📰 ${actu} — ${date}`);
  console.log('🔗 Vérification des sources');
  const sources = await verifierSources(dossier, pages, fetchImpl);
  if (!sources.length) throw refuser('aucune source vérifiable');
  if (dejaTraitee(sources, recents, date, passage.suites)) throw refuser('actualité déjà traitée');
  return { dossier, sources };
}

function schemaArticle(sources) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['title', 'description', 'category', 'tags', 'takeaways', 'recit', 'avis_benjamin', 'linkedin', 'sources_utilisees'],
    properties: {
      title: { type: 'string', description: "Titre d'actualité : il dit le fait, en moins de 70 caractères. Pas de formule « Mot-clé : slogan »." },
      description: { type: 'string', description: 'Résumé de 140 à 160 caractères : le fait, puis ce que ça change.' },
      category: { type: 'string', enum: CATEGORIES },
      tags: { type: 'array', items: { type: 'string' }, description: '3 mots-clés.' },
      takeaways: { type: 'array', items: { type: 'string' }, description: '3 points à retenir, factuels, chacun compréhensible seul.' },
      recit: { type: 'string', description: "Le récit de l'agence, en Markdown, à la voix « nous / on ». Sans titre H1, sans la rubrique de Benjamin, sans liste de sources." },
      avis_benjamin: { type: 'string', description: "L'avis de Benjamin, à la première personne (« je »), en Markdown, sans titre." },
      linkedin: { type: 'string', description: 'Le post LinkedIn de Benjamin, sans lien.' },
      sources_utilisees: { type: 'array', items: { type: 'string', enum: sources.map((s) => s.url) }, description: 'Les sources réellement utilisées, parmi la liste fournie.' },
    },
  };
}

function promptRedaction({ aujourdhui, dossier, sources }) {
  const liens = Object.entries(INTERNAL_LINKS).map(([href, label]) => `- [${label}](${href})`).join('\n');
  const listeSources = sources.map((s) => `- ${s.url} — ${s.title}`).join('\n');
  const annee = aujourdhui.slice(0, 4);

  return `Nous sommes le ${aujourdhui}. Tu écris un article d'actualité pour le blog de Weboua, une agence web française (création de sites, SEO, automatisation et IA, prospection B2B, maintenance et sécurité de sites). Le lecteur est un dirigeant d'entreprise français. Il n'est pas technicien et il n'a pas de temps à perdre.

Voici le dossier préparé par la veille. Tout ce que tu affirmes doit en venir.

<dossier>
${dossier}
</dossier>

Sources vérifiées, les seules que tu peux citer en lien :
${listeSources}

L'article a deux voix.

1. « recit » — l'agence raconte (« nous », « on »). 350 à 550 mots.
- Commence par le fait : quoi, qui, quand. Pas d'introduction générale.
- Puis ce que ça change concrètement pour le lecteur, et pour qui ça ne change rien.
- Dis clairement ce qu'on ne sait pas encore.
- Deux ou trois sous-titres « ## » propres à cette actualité (pas de sous-titres passe-partout).
- Cite tes sources dans le texte, en lien Markdown, uniquement avec les adresses de la liste ci-dessus.

2. « avis_benjamin » — Benjamin Ouazana, le fondateur, parle à la première personne. 90 à 160 mots.
- Un avis franc et utile : faut-il s'inquiéter, attendre, agir ? Il a le droit de dire « pas de panique » ou « ça ne concerne pas tout le monde ».
- Puis ce que Weboua peut faire, en une ou deux phrases précises, sans survendre.
- Un seul lien interne, choisi dans cette liste :
${liens}
  L'audit SEO gratuit ne couvre que le SEO et la performance d'un site : pour tout autre sujet, le lien est /contact.
- Benjamin ne raconte aucune anecdote, ne cite aucun client et n'invente aucune expérience vécue. Il donne son avis de professionnel.

Écris comme une personne, pas comme une brochure :
- Des phrases courtes et des mots simples. Un mot familier de temps en temps est bienvenu (« concrètement », « bref », « franchement »).
- Vouvoie le lecteur.
- Formules interdites : « dans un monde où », « à l'ère de », « il est crucial / essentiel / primordial », « n'est plus une option », « véritable », « incontournable », « révolutionner », « levier », « booster », « paysage numérique », « plonger dans », « force est de constater », « il convient de », « en conclusion », « en somme ».
- Pas de construction « ce n'est pas X, c'est Y ». Pas d'énumérations par trois pour faire joli. Pas de questions rhétoriques à la chaîne.
- Au plus une courte liste à puces dans tout l'article, au plus deux passages en gras, pas de tiret long en incise.
- Aucune phrase de conclusion qui résume l'article.

Fiabilité :
- Aucun chiffre, aucune date, aucun nom qui ne soit pas dans le dossier. Un chiffre est toujours attribué à sa source.
- Aucune promesse de résultat.
- Ne durcis jamais ce que dit une source : si elle écrit « peut », n'écris pas « va » ; si elle parle d'un avantage perdu, n'écris pas « sanction définitive ». Entre un document officiel et l'article qui le résume, c'est le document officiel qui fait foi.
- Sur le droit et les obligations : reste prudent, cite la source officielle et renvoie vers elle pour les cas particuliers.
- Ne dénigre jamais WordPress ni aucune technologie ou entreprise.
- L'année en cours est ${annee}.

« takeaways » : trois faits ou conseils, sans chiffre qui ne soit pas dans le dossier.

« linkedin » : le post de Benjamin sur cette actualité, à la première personne. 120 à 170 mots, des lignes courtes séparées par des lignes vides. Dans cet ordre :
1. Une première ligne qui dit le fait, courte et concrète (pas de question, pas de « saviez-vous »).
2. Une ou deux phrases : ce qui s'est passé et quand.
3. « Ce qu'il faut savoir : » suivi de deux ou trois lignes qui commencent par « → », un fait par ligne.
4. « Ma lecture : » son avis en une ou deux phrases. Il a le droit de dire que ça ne concerne pas tout le monde.
5. « Ce que je ferais cette semaine : » suivi de deux ou trois actions numérotées, que le lecteur peut faire seul.
6. Une phrase d'invitation simple, sans survendre (par exemple : « Si vous avez un doute sur votre site, écrivez-moi. »).
7. Trois hashtags au maximum, sur la dernière ligne.
Aucun lien dans le texte. Les limites de mise en forme de l'article (listes, gras) ne s'appliquent pas au post ; toutes les autres règles d'écriture et de fiabilité s'appliquent.`;
}

/**
 * Étape 3 — la rédaction, en sortie structurée (JSON garanti conforme au schéma).
 * @param {Anthropic} client
 * @param {{ aujourdhui: string, dossier: string, sources: { url: string, title: string }[] }} contexte
 */
export async function redigerArticle(client, { aujourdhui, dossier, sources }) {
  const reponses = await tourComplet(client, {
    model: MODEL,
    max_tokens: 32000,
    betas: BETAS,
    fallbacks: 'default',
    output_config: {
      effort: 'high',
      format: { type: 'json_schema', schema: schemaArticle(sources) },
    },
    messages: [{ role: 'user', content: promptRedaction({ aujourdhui, dossier, sources }) }],
  });
  return JSON.parse(texteDe(reponses));
}

/**
 * Ne garde dans un texte que les liens autorisés : les sources vérifiées et les pages
 * du site. Tout autre lien est remplacé par son texte seul.
 */
export function nettoyerLiens(markdown, urlsAutorisees) {
  const retires = [];
  const propre = String(markdown).replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (tout, texte, cible) => {
    if (cible.startsWith('/')) {
      if (Object.hasOwn(INTERNAL_LINKS, cible.split('#')[0])) return tout;
    } else {
      const n = normaliserUrl(cible);
      if (n && urlsAutorisees.has(n)) return `[${texte}](${n})`;
    }
    retires.push(cible);
    return texte;
  });
  return { propre, retires };
}

/**
 * Le blog est en MDX : une accolade y est lue comme du code (le texte disparaît) et
 * un « < » comme une balise. On les neutralise dans le texte écrit par le modèle.
 */
export function echapperMdx(markdown) {
  return String(markdown).replace(/[{}]/g, '\\$&').replace(/</g, '&lt;');
}

function frontmatter(fields) {
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim();
  const liste = (nom, valeurs) => (valeurs.length ? [`${nom}:`, ...valeurs.map((v) => `  - "${esc(v)}"`)] : []);
  return [
    '---',
    `title: "${esc(fields.title)}"`,
    `description: "${esc(fields.description)}"`,
    `date: "${fields.date}"`,
    `author: "Weboua"`,
    `category: "${esc(fields.category)}"`,
    `tags: [${fields.tags.map((t) => `"${esc(t)}"`).join(', ')}]`,
    ...liste('takeaways', fields.takeaways),
    ...liste('sources', fields.sources),
    `draft: false`,
    '---',
    '',
  ].join('\n');
}

/** Assemble l'article final et applique les derniers garde-fous. */
export function assembler(article, sources, aujourdhui) {
  const parUrl = new Map(sources.map((s) => [s.url, s]));
  const utilisees = [...new Set(article.sources_utilisees)].filter((u) => parUrl.has(u));
  if (!utilisees.length) throw new PasDArticle("l'article ne s'appuie sur aucune source vérifiée");
  if (article.category === 'Actu réglementation' && !utilisees.some((u) => SOURCE_OFFICIELLE.test(new URL(u).hostname))) {
    throw new PasDArticle('actualité réglementaire sans source officielle (gouv.fr, cnil.fr, europa.eu)');
  }

  const autorisees = new Set(sources.map((s) => s.url));
  const recit = nettoyerLiens(echapperMdx(article.recit.replace(/^#\s.*$/m, '').trim()), autorisees);
  const avis = nettoyerLiens(echapperMdx(article.avis_benjamin.trim()), autorisees);
  for (const lien of [...recit.retires, ...avis.retires]) console.warn(`   lien non vérifié retiré : ${lien}`);

  const listeSources = utilisees.map((u) => `- [${parUrl.get(u).title.replace(/[[\]]/g, '')}](${u})`).join('\n');
  const body = [
    recit.propre,
    '',
    "## L'avis de Benjamin",
    '',
    avis.propre,
    '',
    '## Sources',
    '',
    listeSources,
    '',
  ].join('\n');

  const tags = article.tags.filter(Boolean).slice(0, 4);
  const takeaways = article.takeaways.filter(Boolean).slice(0, 4);
  const contenu =
    frontmatter({
      title: article.title,
      description: article.description,
      date: aujourdhui,
      category: article.category,
      tags,
      takeaways,
      sources: utilisees,
    }) + body;
  return { contenu, sources: utilisees };
}

async function envoyerEmail({ subject, html }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn('⚠️  RESEND_API_KEY absente — e-mail non envoyé.');
    return;
  }
  const to = process.env.NOTIFY_EMAIL || 'contact@weboua.com';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ from: process.env.FROM_EMAIL || 'Weboua Bot <leads@weboua.com>', to, subject, html }),
  });
  if (!res.ok) console.warn(`⚠️  Envoi e-mail échoué (${res.status}).`);
  else console.log(`📨 E-mail envoyé à ${to}`);
}

const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function emailLinkedInPost({ title, slug, linkedin }) {
  const articleUrl = `https://weboua.com/blog/${slug}`;
  await envoyerEmail({
    subject: `📝 Post LinkedIn prêt — ${title}`,
    html: `
  <div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:auto">
    <h2 style="color:#0C3A2E">📝 Ton post LinkedIn est prêt</h2>
    <p style="color:#5B6B66">L'article d'actualité « <strong>${escHtml(title)}</strong> » vient d'être publié sur le blog.
    Relis-le avant de poster : c'est ton avis qui est donné.</p>
    <div style="background:#F6FAF8;border:1px solid #E4ECE8;border-radius:12px;padding:18px;white-space:pre-wrap;color:#0F1B18;font-size:15px;line-height:1.5">${escHtml(linkedin)}</div>
    <p style="margin-top:16px;color:#5B6B66"><strong>À mettre en 1er commentaire</strong> (pas dans le post) :</p>
    <p style="background:#F6FAF8;border-radius:8px;padding:10px;color:#1F8A6B">👉 ${articleUrl}</p>
  </div>`,
  });
}

async function emailPasDArticle(raison, pistes = []) {
  const liste = pistes.length
    ? `<p>Ce qu'il a regardé et écarté :</p><ul>${pistes.map((p) => `<li>${escHtml(p)}</li>`).join('')}</ul>`
    : '';
  await envoyerEmail({
    subject: "Pas d'article aujourd'hui — Weboua",
    html: `<div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:auto">
    <p>Le robot n'a rien publié aujourd'hui : <strong>${escHtml(raison)}</strong>.</p>
    ${liste}
    <p style="color:#5B6B66">C'est voulu : il ne publie que s'il trouve une actualité récente avec des sources vérifiées. Il a cherché deux fois, la seconde plus largement. Il réessaiera au prochain passage.</p></div>`,
  });
}

/** Le déroulé complet. `client` et `fetchImpl` sont injectables pour les tests. */
export async function produire({ client, fetchImpl = fetch, now = new Date(), blogDir = BLOG_DIR, linkedinDir = LINKEDIN_DIR }) {
  const aujourdhui = todayISO(now);
  const recents = articlesRecents(blogDir);

  console.log(`🔎 Veille du ${aujourdhui} (modèle ${MODEL})`);
  let trouvee = null;
  const echecs = [];
  for (const passage of PASSAGES) {
    try {
      trouvee = await veiller({ client, fetchImpl, aujourdhui, recents, passage });
      break;
    } catch (e) {
      if (!(e instanceof PasDArticle)) throw e;
      console.log(`   rien au passage ${passage.nom} : ${e.message}`);
      for (const piste of e.pistes) console.log(`   · ${piste}`);
      echecs.push(e);
    }
  }
  if (!trouvee) {
    const raisons = [...new Set(echecs.map((e) => e.message))].join(', puis ');
    throw new PasDArticle(raisons, [...new Set(echecs.flatMap((e) => e.pistes))]);
  }
  const { dossier, sources } = trouvee;

  console.log('✍️  Rédaction');
  const article = await redigerArticle(client, { aujourdhui, dossier, sources });
  const { contenu } = assembler(article, sources, aujourdhui);

  let slug = slugify(article.title).slice(0, 70).replace(/-$/, '');
  if (!slug) throw new Error('Titre vide.');
  if (fs.existsSync(path.join(blogDir, `${slug}.mdx`))) slug = `${slug}-${aujourdhui}`;

  fs.mkdirSync(blogDir, { recursive: true });
  fs.writeFileSync(path.join(blogDir, `${slug}.mdx`), contenu, 'utf-8');
  fs.mkdirSync(linkedinDir, { recursive: true });
  const linkedin = String(article.linkedin).trim();
  fs.writeFileSync(path.join(linkedinDir, `${slug}.md`), `${linkedin}\n\n👉 https://weboua.com/blog/${slug}\n`, 'utf-8');

  console.log(`✅ Article créé : content/blog/${slug}.mdx`);
  return { slug, title: article.title, linkedin };
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('❌ ANTHROPIC_API_KEY manquante (ajoute-la dans les secrets GitHub).');
    process.exit(1);
  }
  const client = new Anthropic();
  try {
    const { slug, title, linkedin } = await produire({ client });
    await emailLinkedInPost({ title, slug, linkedin });
    if (process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(process.env.GITHUB_OUTPUT, `slug=${slug}\ntitle=${title.replace(/[\r\n]+/g, ' ')}\n`);
    }
  } catch (e) {
    if (e instanceof PasDArticle) {
      console.log(`⏸️  Pas d'article aujourd'hui : ${e.message}.`);
      await emailPasDArticle(e.message, e.pistes);
      return;
    }
    if (e instanceof Anthropic.AuthenticationError) console.error('❌ Clé API Claude refusée.');
    else if (e instanceof Anthropic.RateLimitError) console.error('❌ Limite de débit de l\'API atteinte.');
    else if (e instanceof Anthropic.APIError) console.error(`❌ API Claude ${e.status} : ${e.message}`);
    else console.error(`❌ ${e.stack || e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
