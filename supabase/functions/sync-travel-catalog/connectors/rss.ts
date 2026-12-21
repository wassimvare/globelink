// Connecteur optionnel de flux RSS/Atom d'offices de tourisme, configurés
// un par un par l'administrateur et désactivés par défaut. Chaque fiche est
// marquée « à vérifier » et garde le nom du flux, son auteur et la licence
// déclarée par l'administrateur. robots.txt est respecté avant tout accès.

import {
  addDaysIso,
  type Area,
  type CatalogRow,
  cleanText,
  type Fetcher,
  numberOrNull,
  politeFetch,
  safeHttps,
  slugify,
  SourceHttpError,
  validCoordinates,
} from "./shared.ts";
import {
  BlockedAddressError,
  type DnsResolver,
  guardedFetcher,
  readTextCapped,
} from "./network-guard.ts";

export const ROBOTS_AGENT_TOKEN = "globelinkcatalogbot";
const MAX_ITEMS_PER_FEED = 30;
const ITEM_VALIDITY_DAYS = 21;

export type RssFeed = {
  id: string;
  url: string;
  title: string;
  author: string | null;
  license: string;
  license_url: string | null;
  area_id: string | null;
};

export type FeedItem = {
  guid: string;
  title: string;
  link: string | null;
  description: string | null;
  published: string | null;
  latitude: number | null;
  longitude: number | null;
};

type RobotsGroup = { agents: string[]; rules: Array<{ allow: boolean; path: string }> };

/** Règles robots.txt applicables à notre robot (groupe nommé, sinon « * »). */
export function parseRobots(text: string, token = ROBOTS_AGENT_TOKEN) {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const match = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!match) continue;
    const field = match[1].toLowerCase();
    const value = match[2].trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((field === "allow" || field === "disallow") && current) {
      if (value || field === "allow") current.rules.push({ allow: field === "allow", path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  const named = groups.find((group) =>
    group.agents.some((agent) => agent !== "*" && token.includes(agent)),
  );
  return (named ?? groups.find((group) => group.agents.includes("*")))?.rules ?? [];
}

/** Règle la plus longue qui correspond ; « Allow » l'emporte à égalité. */
export function robotsAllows(rules: Array<{ allow: boolean; path: string }>, path: string) {
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of rules) {
    if (!rule.path) continue;
    const pattern = new RegExp(
      `^${rule.path
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\\\$$/, "$")}`,
    );
    if (!pattern.test(path)) continue;
    const length = rule.path.length;
    if (!best || length > best.length || (length === best.length && rule.allow))
      best = { allow: rule.allow, length };
  }
  return best ? best.allow : true;
}

/** robots.txt absent (404) : accès permis ; erreur serveur : on s'abstient. */
const MAX_FEED_BYTES = 2_000_000;
const MAX_ROBOTS_BYTES = 200_000;

export async function feedAllowedByRobots(fetcher: Fetcher, feedUrl: string, userAgent: string) {
  const url = new URL(feedUrl);
  try {
    const response = await politeFetch(fetcher, `${url.origin}/robots.txt`, {
      userAgent,
      accept: "text/plain",
      timeoutMs: 10_000,
    });
    return robotsAllows(
      parseRobots(await readTextCapped(response, MAX_ROBOTS_BYTES)),
      `${url.pathname}${url.search}`,
    );
  } catch (error) {
    if (error instanceof BlockedAddressError) throw error;
    if (error instanceof SourceHttpError && error.status >= 400 && error.status < 500) return true;
    return false;
  }
}

function decodeEntities(value: string) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

function tag(block: string, ...names: string[]) {
  for (const name of names) {
    const escaped = name.replace(":", "\\:");
    const match = block.match(
      new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, "i"),
    );
    if (match) return decodeEntities(match[1]).trim();
  }
  return "";
}

function stripHtml(value: string) {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ");
}

/** Analyse RSS 2.0 et Atom sans dépendance (pas de DOMParser côté Edge). */
export function parseFeed(xml: string): FeedItem[] {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  return blocks.slice(0, MAX_ITEMS_PER_FEED).flatMap((block) => {
    const title = cleanText(stripHtml(tag(block, "title")), 180);
    const atomLink = block.match(/<link[^>]*href="([^"]+)"[^>]*\/?>/i)?.[1];
    const link = safeHttps(decodeEntities(tag(block, "link") || atomLink || ""));
    const guid = cleanText(tag(block, "guid", "id") || link || title, 300);
    if (title.length < 2 || !guid) return [];
    const point = tag(block, "georss:point").split(/\s+/).map(Number);
    const latitude = numberOrNull(tag(block, "geo:lat")) ?? (point.length === 2 ? point[0] : null);
    const longitude =
      numberOrNull(tag(block, "geo:long")) ?? (point.length === 2 ? point[1] : null);
    const located = validCoordinates(latitude, longitude);
    const date = new Date(tag(block, "pubDate", "published", "updated", "dc:date"));
    return [
      {
        guid,
        title,
        link,
        description:
          cleanText(stripHtml(tag(block, "description", "summary", "content")), 600) || null,
        published: Number.isNaN(date.getTime()) ? null : date.toISOString(),
        latitude: located ? latitude : null,
        longitude: located ? longitude : null,
      },
    ];
  });
}

/** Empreinte courte et stable (FNV-1a 32 bits) pour l'identifiant source. */
export function shortHash(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function rssRows(
  items: FeedItem[],
  feed: RssFeed,
  area: Area | null,
  now = new Date(),
): CatalogRow[] {
  return items.flatMap((item) => {
    if (!item.link) return [];
    const id = `${feed.id.slice(0, 8)}:${shortHash(item.guid)}`;
    return [
      {
        provider: "tourism-rss",
        external_id: id,
        kind: "activity",
        slug: `${slugify(item.title)}-rss-${id.replace(":", "-")}`.slice(0, 210),
        title: item.title,
        description: item.description,
        category: "event",
        city: area?.city ?? null,
        country: area?.country ?? null,
        country_code: area?.country_code ?? null,
        latitude: item.latitude,
        longitude: item.longitude,
        image_url: null,
        source_url: item.link,
        booking_url: null,
        price_amount: null,
        currency: null,
        price_text: null,
        rating: null,
        reviews_count: 0,
        opening_hours: null,
        tags: {
          feed_id: feed.id,
          feed_title: cleanText(feed.title, 120),
          feed_author: cleanText(feed.author, 120) || null,
          feed_license: cleanText(feed.license, 80),
          feed_license_url: safeHttps(feed.license_url),
          feed_published_at: item.published,
          verification_status: "a_verifier",
          source_strategy: "open-sources-v1",
        },
        area_id: area?.id ?? feed.area_id,
        fetched_at: now.toISOString(),
        valid_until: addDaysIso(ITEM_VALIDITY_DAYS, now),
        published: true,
        admin_hidden: false,
      } satisfies CatalogRow,
    ];
  });
}

export async function fetchFeed(
  fetcher: Fetcher,
  feed: RssFeed,
  area: Area | null,
  userAgent: string,
  now = new Date(),
  options: { resolver?: DnsResolver | null } = {},
) {
  const url = safeHttps(feed.url);
  if (!url) throw new Error("flux non HTTPS refusé");
  // Adresse saisie par un administrateur : jamais d'appel vers le réseau
  // interne du Raspberry (base, Kong, Tailscale), même après redirection.
  const guarded = guardedFetcher(fetcher, { resolver: options.resolver });
  if (!(await feedAllowedByRobots(guarded, url, userAgent)))
    throw new Error("robots.txt interdit l'accès à ce flux");
  const response = await politeFetch(guarded, url, {
    userAgent,
    accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8",
    timeoutMs: 15_000,
  });
  const text = await readTextCapped(response, MAX_FEED_BYTES);
  return rssRows(parseFeed(text), feed, area, now);
}
