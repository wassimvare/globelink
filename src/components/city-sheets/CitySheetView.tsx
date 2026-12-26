// Affichage d'une Fiche GlobeLink : rubriques, photos libres avec leur crédit,
// sources et licences, date de mise à jour et lien « Signaler une erreur ».
// Tout le texte vient de la fiche, déjà assemblée à partir de sources ouvertes.
import { Link } from "@tanstack/react-router";
import { BookOpen, ExternalLink, Flag, Info } from "lucide-react";
import { CatalogImage } from "@/components/CatalogImage";
import { cachedCatalogImage } from "@/lib/catalog-storage";
import type { LiveCatalogItem } from "@/lib/live-catalog";
import {
  CITY_SHEET_DISCLAIMER,
  CITY_SHEET_LABEL,
  formatSheetDate,
  type CitySheet,
  type CitySheetEntry,
  type CitySheetSection,
} from "@/lib/city-sheets/city-sheet";

const KINDS = new Set(["activity", "restaurant", "hotel", "deal"]);

/** Lien vers le support existant, avec l'objet déjà rempli. */
export function citySheetReportSearch(sheet: Pick<CitySheet, "city" | "slug" | "lang">) {
  return {
    sujet: `Erreur dans la Fiche GlobeLink ${sheet.city} (${sheet.lang})`.slice(0, 160),
    categorie: "feedback" as const,
  };
}

function entryImage(entry: CitySheetEntry) {
  const item = entry.item;
  if (!item) return null;
  const imageItem = {
    id: item.id,
    kind: (KINDS.has(item.kind) ? item.kind : "activity") as LiveCatalogItem["kind"],
    title: item.title || entry.title,
    image_url: item.image_url,
    tags: item.tags,
  };
  // Photo libre déjà stockée (Wikimedia Commons, licence connue) : sinon rien.
  return cachedCatalogImage(imageItem as unknown as LiveCatalogItem) ? imageItem : null;
}

function EntryRow({ entry }: { entry: CitySheetEntry }) {
  const image = entryImage(entry);
  const title = entry.slug ? (
    <Link to="/activities/$slug" params={{ slug: entry.slug }} className="hover:underline">
      {entry.title}
    </Link>
  ) : (
    entry.title
  );
  return (
    <li className="flex gap-3 py-2">
      {image && (
        <div className="w-28 shrink-0 overflow-hidden rounded-xl sm:w-36">
          <CatalogImage item={image} className="aspect-[4/3] w-full object-cover" lookup={null} />
        </div>
      )}
      <div className="min-w-0 text-sm">
        <p className="font-semibold text-foreground">{title}</p>
        {entry.text && <p className="mt-0.5 text-muted-foreground">{entry.text}</p>}
        {entry.detail && <p className="mt-0.5 text-foreground/90">{entry.detail}</p>}
        {entry.date && (
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Relevé du {formatSheetDate(entry.date)}
          </p>
        )}
      </div>
    </li>
  );
}

export function CitySheetSectionView({ section }: { section: CitySheetSection }) {
  return (
    <section
      id={`rubrique-${section.key}`}
      className="surface-card rounded-2xl p-4 sm:p-5"
      aria-labelledby={`titre-${section.key}`}
    >
      <h2 id={`titre-${section.key}`} className="font-display text-lg font-bold">
        {section.title}
      </h2>
      {section.blocks.map((block, index) => (
        <div key={`${section.key}-b${index}`} className="mt-3 space-y-2 text-sm leading-relaxed">
          {block.heading && <h3 className="font-semibold text-foreground">{block.heading}</h3>}
          {block.paragraphs.map((paragraph, paragraphIndex) => (
            <p key={paragraphIndex} className="text-foreground/90">
              {paragraph}
            </p>
          ))}
          {block.bullets.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-foreground/90">
              {block.bullets.map((bullet, bulletIndex) => (
                <li key={bulletIndex}>{bullet}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
      {section.entries.length > 0 && (
        <ul className="mt-2 divide-y divide-border/60">
          {section.entries.map((entry, index) => (
            <EntryRow key={`${entry.title}-${index}`} entry={entry} />
          ))}
        </ul>
      )}
      {section.links.length > 0 && (
        <ul className="mt-3 space-y-2 text-sm">
          {section.links.map((link) => (
            <li key={link.url}>
              <a
                href={link.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
              >
                {link.label} <ExternalLink className="h-3 w-3" />
              </a>
              {link.description && <p className="text-muted-foreground">{link.description}</p>}
            </li>
          ))}
        </ul>
      )}
      {section.note && <p className="mt-3 text-xs italic text-muted-foreground">{section.note}</p>}
    </section>
  );
}

export function CitySheetCredits({ sheet }: { sheet: CitySheet }) {
  const updated = formatSheetDate(sheet.dataUpdatedOn ?? sheet.generatedAt);
  const shareAlike = sheet.sources.some((source) => /BY-SA/i.test(source.license));
  return (
    <section className="rounded-2xl border border-border bg-card p-4 text-xs text-muted-foreground">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Info className="h-4 w-4 text-primary" /> Sources et crédits
      </h2>
      <ul className="mt-2 space-y-2">
        {sheet.sources.map((source) => (
          <li key={source.id}>
            <span className="font-medium text-foreground">{source.label}</span>
            {source.author ? ` — ${source.author}` : ""} ·{" "}
            {source.licenseUrl ? (
              <a
                href={source.licenseUrl}
                target="_blank"
                rel="noopener noreferrer license"
                className="text-primary hover:underline"
              >
                {source.license}
              </a>
            ) : (
              source.license
            )}
            {source.retrievedOn ? ` · relevé du ${formatSheetDate(source.retrievedOn)}` : ""}
            {source.url && (
              <>
                {" · "}
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="text-primary hover:underline"
                >
                  page d'origine
                </a>
              </>
            )}
            {source.historyUrl && (
              <>
                {" · "}
                <a
                  href={source.historyUrl}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="text-primary hover:underline"
                >
                  historique des auteurs
                </a>
              </>
            )}
          </li>
        ))}
      </ul>
      {shareAlike && (
        <p className="mt-3">
          Textes repris de Wikivoyage, résumés et mis en forme : cette fiche est diffusée sous{" "}
          <a
            href={sheet.license.url}
            target="_blank"
            rel="noopener noreferrer license"
            className="text-primary hover:underline"
          >
            {sheet.license.name}
          </a>
          . Les photos gardent la licence indiquée sous chacune d'elles.
        </p>
      )}
      {updated && <p className="mt-2">Données mises à jour le {updated}.</p>}
    </section>
  );
}

/** Fiche complète (page « Fiche ville »). */
export function CitySheetView({ sheet }: { sheet: CitySheet }) {
  const updated = formatSheetDate(sheet.dataUpdatedOn ?? sheet.generatedAt);
  return (
    <div className="space-y-4">
      <header className="rounded-[1.75rem] border border-primary/15 bg-gradient-to-br from-primary/10 via-card to-accent/5 p-5 shadow-soft sm:p-6">
        <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-primary">
          <BookOpen className="h-4 w-4" /> {CITY_SHEET_LABEL}
        </p>
        <h1 className="mt-2 font-display text-3xl font-bold sm:text-4xl">
          {sheet.city}
          {sheet.country ? <span className="text-muted-foreground">, {sheet.country}</span> : null}
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{CITY_SHEET_DISCLAIMER}</p>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {updated && <span>Mise à jour : {updated}</span>}
          <Link
            to="/settings/help"
            search={citySheetReportSearch(sheet)}
            className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
          >
            <Flag className="h-3.5 w-3.5" /> Signaler une erreur
          </Link>
        </div>
        <nav aria-label="Rubriques de la fiche" className="mt-4 flex flex-wrap gap-2">
          {sheet.sections.map((section) => (
            <a
              key={section.key}
              href={`#rubrique-${section.key}`}
              className="rounded-full border border-border bg-background/70 px-3 py-1 text-xs font-medium hover:border-primary/40"
            >
              {section.title}
            </a>
          ))}
        </nav>
      </header>
      {sheet.sections.map((section) => (
        <CitySheetSectionView key={section.key} section={section} />
      ))}
      <CitySheetCredits sheet={sheet} />
    </div>
  );
}
