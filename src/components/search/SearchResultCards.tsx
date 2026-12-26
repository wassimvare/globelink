import { ExternalLink, MapPin } from "lucide-react";
import { CatalogImage } from "@/components/CatalogImage";
import type { GlobeLinkSearchResult } from "@/lib/search/catalog-search";

// Fiches de la Recherche GlobeLink : chaque carte affiche sa source, son
// auteur et sa licence, avec un lien vers la page d'origine.

function osmLocationUrl(latitude: number | null, longitude: number | null) {
  if (latitude === null || longitude === null) return null;
  const lat = latitude.toFixed(6);
  const lng = longitude.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
}

export function SearchResultCards({ results }: { results: GlobeLinkSearchResult[] }) {
  if (!results.length) return null;
  return (
    <ul className="mt-4 grid gap-3 sm:grid-cols-2" aria-label="Fiches trouvées">
      {results.map((result) => {
        const { item, attribution } = result;
        const mapUrl = osmLocationUrl(item.latitude, item.longitude);
        return (
          <li
            key={item.id}
            className="flex flex-col overflow-hidden rounded-2xl border border-border/70 bg-card"
          >
            <div className="relative aspect-[16/9] overflow-hidden bg-muted">
              <CatalogImage
                item={item}
                lookup={{
                  latitude: item.latitude,
                  longitude: item.longitude,
                  city: item.city,
                  country: item.country,
                }}
              />
            </div>
            <div className="flex flex-1 flex-col gap-2 p-3">
              <div>
                <h3 className="text-sm font-semibold leading-snug">
                  {item.title}
                  {attribution.needsVerification && (
                    <span className="ml-2 inline-block rounded-full border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 align-middle text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                      À vérifier
                    </span>
                  )}
                </h3>
                {item.city && <p className="text-xs text-muted-foreground">{item.city}</p>}
              </div>
              {result.highlights.length > 0 && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {result.highlights.join(" · ")}
                </p>
              )}
              {item.opening_hours && (
                <p className="text-xs text-muted-foreground">
                  Horaires publiés (à vérifier) :{" "}
                  <span className="font-mono">{item.opening_hours}</span>
                </p>
              )}
              <p className="mt-auto text-[11px] leading-relaxed text-muted-foreground">
                Source :{" "}
                {attribution.sourceUrl ? (
                  <a
                    href={attribution.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="font-semibold text-primary hover:underline"
                  >
                    {attribution.sourceLabel}
                  </a>
                ) : (
                  <span className="font-semibold">{attribution.sourceLabel}</span>
                )}
                {" · "}
                {attribution.authorUrl ? (
                  <a
                    href={attribution.authorUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="hover:underline"
                  >
                    {attribution.author}
                  </a>
                ) : (
                  attribution.author
                )}
                {" · "}
                {attribution.licenseUrl ? (
                  <a
                    href={attribution.licenseUrl}
                    target="_blank"
                    rel="noopener noreferrer license"
                    className="hover:underline"
                  >
                    {attribution.license}
                  </a>
                ) : (
                  attribution.license
                )}
              </p>
              <div className="flex flex-wrap gap-3 text-xs">
                {attribution.sourceUrl && (
                  <a
                    href={attribution.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Voir la fiche d'origine
                  </a>
                )}
                {mapUrl && (
                  <a
                    href={mapUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-muted-foreground hover:underline"
                  >
                    <MapPin className="h-3.5 w-3.5" /> Situer sur OpenStreetMap
                  </a>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
