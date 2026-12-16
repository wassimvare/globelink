const clean = (value) => String(value ?? "").trim();

async function testTicketmaster() {
  const key = clean(process.env.TICKETMASTER_API_KEY);
  if (!key) return { provider: "Ticketmaster", ok: false, detail: "clé absente" };
  try {
    const url = new URL("https://app.ticketmaster.com/discovery/v2/events.json");
    url.searchParams.set("apikey", key);
    url.searchParams.set("city", "Paris");
    url.searchParams.set("size", "1");
    url.searchParams.set("locale", "fr-fr");
    const response = await fetch(url);
    const body = await response.json().catch(() => ({}));
    const events = body?._embedded?.events;
    const count = Array.isArray(events) ? events.length : 0;
    return {
      provider: "Ticketmaster",
      ok: response.ok,
      detail: response.ok
        ? `${count} événement(s) retourné(s)`
        : `HTTP ${response.status}: ${clean(body?.fault?.faultstring || body?.message).slice(0, 180)}`,
    };
  } catch (error) {
    return { provider: "Ticketmaster", ok: false, detail: clean(error?.message).slice(0, 180) };
  }
}

// Google Places a été retiré : seul Ticketmaster (optionnel) reste testable.
const results = await Promise.all([testTicketmaster()]);
for (const result of results) {
  console.log(
    `[GlobeLink API] ${result.provider}: ${result.ok ? "OK" : "ECHEC"} — ${result.detail}`,
  );
}
if (results.some((result) => !result.ok)) {
  console.log("[GlobeLink API] Un fournisseur doit être corrigé avant de le considérer actif.");
}
