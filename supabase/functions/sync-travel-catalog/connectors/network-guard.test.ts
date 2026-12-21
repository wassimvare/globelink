import { describe, expect, it, vi } from "vitest";
import {
  assertPublicHttpsUrl,
  guardedFetcher,
  hostnameBlockReason,
  isPrivateAddress,
  readTextCapped,
} from "./network-guard.ts";
import { fetchFeed } from "./rss.ts";

const publicDns = async () => ["93.184.216.34"];

describe("garde-fou réseau des adresses saisies par l'admin", () => {
  it("reconnaît les adresses privées, locales et réservées", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "172.18.0.3",
      "192.168.1.20",
      "169.254.169.254",
      "100.101.102.103",
      "0.0.0.0",
      "::1",
      "fd7a:115c:a1e0::1",
      "fe80::1",
      "::ffff:127.0.0.1",
    ])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700::1111", "172.32.0.1"])
      expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("refuse les noms internes sans résolution DNS", () => {
    for (const host of [
      "localhost",
      "kong",
      "supabase-db",
      "raspberrypi.tailaa3fb6.ts.net",
      "nas.local",
      "10.0.0.1",
      "[::1]",
      "2130706433",
      "0x7f000001",
    ])
      expect(hostnameBlockReason(host), host).not.toBeNull();
    expect(hostnameBlockReason("tourisme.example.org")).toBeNull();
  });

  it("refuse HTTP, un port non standard et un domaine qui pointe vers une IP privée", async () => {
    await expect(assertPublicHttpsUrl("http://example.org/a", null)).rejects.toThrow(/HTTPS/);
    await expect(assertPublicHttpsUrl("https://example.org:8443/a", null)).rejects.toThrow(/port/);
    await expect(
      assertPublicHttpsUrl("https://piege.example.org/a", async () => ["10.0.0.7"]),
    ).rejects.toThrow(/privée/);
    await expect(assertPublicHttpsUrl("https://example.org/a", publicDns)).resolves.toBeTruthy();
  });

  it("revérifie chaque redirection et refuse une destination interne", async () => {
    const fetcher = vi.fn(async (url: string) =>
      url.startsWith("https://example.org")
        ? new Response(null, { status: 302, headers: { location: "https://kong/rest/v1/" } })
        : new Response("secret"),
    );
    const guarded = guardedFetcher(fetcher, { resolver: publicDns });
    await expect(guarded("https://example.org/flux.xml")).rejects.toThrow(/service interne/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it("suit une redirection publique", async () => {
    const fetcher = vi.fn(async (url: string) =>
      url === "https://example.org/a"
        ? new Response(null, { status: 301, headers: { location: "/b" } })
        : new Response("ok"),
    );
    const response = await guardedFetcher(fetcher, { resolver: publicDns })(
      "https://example.org/a",
    );
    expect(await response.text()).toBe("ok");
    expect(fetcher.mock.calls[1][0]).toBe("https://example.org/b");
  });

  it("coupe la lecture d'une réponse trop volumineuse", async () => {
    await expect(readTextCapped(new Response("x".repeat(50)), 10)).rejects.toThrow(/volumineuse/);
    expect(await readTextCapped(new Response("abc"), 10)).toBe("abc");
  });

  it("le connecteur RSS refuse un flux sur le réseau interne", async () => {
    const fetcher = vi.fn();
    const feed = {
      id: "0f8c2b1e-0000-4000-8000-000000000000",
      url: "https://raspberrypi.tailaa3fb6.ts.net/rest/v1/",
      title: "Piège",
      author: null,
      license: "Inconnue",
      license_url: null,
      area_id: null,
    };
    await expect(
      fetchFeed(fetcher, feed, null, "UA", new Date(), { resolver: null }),
    ).rejects.toThrow(/réseau local/);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
