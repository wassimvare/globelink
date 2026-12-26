import { describe, expect, it, vi } from "vitest";
import {
  feedAllowedByRobots,
  fetchFeed,
  parseFeed,
  parseRobots,
  robotsAllows,
  rssRows,
} from "./rss.ts";

const feed = {
  id: "0f8c2b1e-0000-4000-8000-000000000000",
  url: "https://tourisme.example.org/agenda.xml",
  title: "Office de tourisme",
  author: "Ville d'Exemple",
  license: "Licence Ouverte 2.0",
  license_url: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
  area_id: null,
};

const rss = `<?xml version="1.0"?><rss xmlns:georss="http://www.georss.org/georss"><channel>
<item><title><![CDATA[Fête &amp; marché]]></title><link>https://tourisme.example.org/e/1</link>
<guid>e1</guid><description>&lt;p&gt;Grand marché&lt;/p&gt;</description><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate>
<georss:point>45.76 4.83</georss:point></item>
<item><title>Sans lien</title><guid>e2</guid></item>
</channel></rss>`;

const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Concert</title><id>urn:1</id>
<link href="https://tourisme.example.org/e/2"/><updated>2026-12-02T18:00:00Z</updated><summary>Gratuit</summary></entry></feed>`;

describe("connecteur RSS des offices de tourisme", () => {
  it("applique robots.txt (groupe nommé, règle la plus longue)", () => {
    const rules = parseRobots(
      "User-agent: *\nDisallow: /\n\nUser-agent: GlobeLinkCatalogBot\nDisallow: /prive\nAllow: /prive/agenda.xml\n",
    );
    expect(robotsAllows(rules, "/agenda.xml")).toBe(true);
    expect(robotsAllows(rules, "/prive/x")).toBe(false);
    expect(robotsAllows(rules, "/prive/agenda.xml")).toBe(true);
    expect(robotsAllows(parseRobots("User-agent: *\nDisallow: /"), "/agenda.xml")).toBe(false);
  });

  it("autorise sans robots.txt mais s'abstient sur erreur serveur", async () => {
    const missing = vi.fn().mockResolvedValue(new Response("", { status: 404 }));
    expect(await feedAllowedByRobots(missing, feed.url, "UA")).toBe(true);
    const broken = vi.fn().mockResolvedValue(new Response("", { status: 500 }));
    expect(await feedAllowedByRobots(broken, feed.url, "UA")).toBe(false);
  });

  it("lit RSS et Atom", () => {
    const items = parseFeed(rss);
    expect(items[0]).toMatchObject({
      title: "Fête & marché",
      description: "Grand marché",
      latitude: 45.76,
      longitude: 4.83,
    });
    expect(parseFeed(atom)[0]).toMatchObject({
      title: "Concert",
      link: "https://tourisme.example.org/e/2",
    });
  });

  it("marque les fiches « à vérifier » avec la licence du flux", () => {
    const rows = rssRows(parseFeed(rss), feed, null, new Date("2026-12-01T00:00:00Z"));
    expect(rows).toHaveLength(1);
    expect(rows[0].tags).toMatchObject({
      verification_status: "a_verifier",
      feed_license: "Licence Ouverte 2.0",
    });
    expect(rows[0].valid_until).toBe("2026-12-22T00:00:00.000Z");
  });

  it("refuse un flux non HTTPS ou interdit par robots.txt", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("User-agent: *\nDisallow: /"));
    await expect(
      fetchFeed(fetcher, { ...feed, url: "http://x.org/a.xml" }, null, "UA"),
    ).rejects.toThrow(/HTTPS/);
    await expect(fetchFeed(fetcher, feed, null, "UA")).rejects.toThrow(/robots/);
  });
});
