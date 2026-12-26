import { Info } from "lucide-react";
import type { CityGuide } from "@/lib/search/city-guide";

// Infos pratiques d'une ville : Wikidata (CC0) et Wikivoyage (CC BY-SA 4.0),
// chaque bloc avec son lien d'origine, ses auteurs et sa licence.
export function CityGuideCard({ guide }: { guide: CityGuide | null | undefined }) {
  if (!guide || (!guide.facts && !guide.guides.length)) return null;
  const facts = guide.facts;
  const factItems = facts
    ? [
        facts.currencyCode || facts.currency
          ? `Monnaie : ${facts.currency ?? ""}${facts.currencyCode ? ` (${facts.currencyCode})` : ""}`
          : null,
        facts.languages.length ? `Langue : ${facts.languages.join(", ")}` : null,
        facts.timezones.length ? `Fuseau : ${facts.timezones[0]}` : null,
        facts.population ? `Population : ${facts.population.toLocaleString("fr-FR")}` : null,
      ].filter((item): item is string => Boolean(item))
    : [];
  return (
    <details className="mt-4 rounded-2xl border border-border/70 bg-card p-3 text-xs">
      <summary className="flex cursor-pointer items-center gap-2 font-semibold">
        <Info className="h-3.5 w-3.5 text-primary" /> Infos pratiques — {guide.city}
      </summary>
      {facts && factItems.length > 0 && (
        <div className="mt-2 text-muted-foreground">
          <p>{factItems.join(" · ")}</p>
          <p className="mt-1 text-[11px]">
            {facts.officialWebsite && (
              <>
                <a
                  href={facts.officialWebsite}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="text-primary hover:underline"
                >
                  Site officiel
                </a>
                {" · "}
              </>
            )}
            Source :{" "}
            {facts.sourceUrl ? (
              <a
                href={facts.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:underline"
              >
                Wikidata
              </a>
            ) : (
              "Wikidata"
            )}{" "}
            · {facts.license}
          </p>
        </div>
      )}
      {guide.guides.map((section) => (
        <section key={section.section} className="mt-3">
          <h4 className="font-semibold">{section.heading}</h4>
          <p className="mt-1 whitespace-pre-line leading-relaxed text-muted-foreground">
            {section.body}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Source :{" "}
            {section.sourceUrl ? (
              <a
                href={section.sourceUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="text-primary hover:underline"
              >
                Wikivoyage ({section.lang})
              </a>
            ) : (
              `Wikivoyage (${section.lang})`
            )}
            {" · "}
            {section.historyUrl ? (
              <a
                href={section.historyUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="hover:underline"
              >
                {section.authors}
              </a>
            ) : (
              section.authors
            )}
            {" · "}
            {section.licenseUrl ? (
              <a
                href={section.licenseUrl}
                target="_blank"
                rel="noopener noreferrer license"
                className="hover:underline"
              >
                {section.license}
              </a>
            ) : (
              section.license
            )}
            {" · informations susceptibles d'avoir changé"}
          </p>
        </section>
      ))}
    </details>
  );
}
