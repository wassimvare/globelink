import type { CatalogAttribution } from "@/lib/search/source-attribution";

// Mention de source d'une fiche du catalogue : source, auteur et licence des
// données, complément DATAtourisme éventuel, puis crédit de la photo (source,
// auteur, licence, liens). Utilisé partout où une fiche est détaillée.

function Linked({ href, children, rel }: { href: string | null; children: string; rel?: string }) {
  if (!href) return <>{children}</>;
  return (
    <a
      href={href}
      target="_blank"
      rel={rel ?? "noopener noreferrer nofollow"}
      className="hover:underline"
    >
      {children}
    </a>
  );
}

/** « 27 nov. → 31 déc. 2026 » ; jamais présenté comme garanti. */
export function eventDatesLabel(tags: Record<string, unknown> | null | undefined) {
  const start =
    typeof tags?.datatourisme_event_start === "string" ? tags.datatourisme_event_start : null;
  const end = typeof tags?.datatourisme_event_end === "string" ? tags.datatourisme_event_end : null;
  if (!start && !end) return null;
  const format = (value: string, withYear: boolean) =>
    new Date(`${value}T12:00:00Z`).toLocaleDateString("fr-FR", {
      day: "numeric",
      month: "short",
      ...(withYear ? { year: "numeric" } : {}),
      timeZone: "UTC",
    });
  if (start && end && start !== end) return `${format(start, false)} → ${format(end, true)}`;
  return format((start ?? end) as string, true);
}

export function CatalogSourceNote({
  attribution,
  className = "text-[11px] leading-relaxed text-muted-foreground",
}: {
  attribution: CatalogAttribution;
  className?: string;
}) {
  const { image, enrichedBy } = attribution;
  return (
    <div className={className}>
      <p>
        Source :{" "}
        <span className="font-semibold text-primary">
          <Linked href={attribution.sourceUrl}>{attribution.sourceLabel}</Linked>
        </span>
        {" · "}
        <Linked href={attribution.authorUrl}>{attribution.author}</Linked>
        {" · "}
        <Linked href={attribution.licenseUrl} rel="noopener noreferrer license">
          {attribution.license}
        </Linked>
      </p>
      {enrichedBy && (
        <p>
          Complété par <Linked href={enrichedBy.url}>{enrichedBy.label}</Linked>
          {" · "}
          {enrichedBy.author}
          {" · "}
          <Linked href={enrichedBy.licenseUrl} rel="noopener noreferrer license">
            {enrichedBy.license}
          </Linked>
        </p>
      )}
      {image && (
        <p>
          Photo : <Linked href={image.sourceUrl}>{image.source}</Linked>
          {image.author ? ` · ${image.author}` : ""}
          {" · "}
          <Linked href={image.licenseUrl} rel="noopener noreferrer license">
            {image.license}
          </Linked>
        </p>
      )}
    </div>
  );
}
