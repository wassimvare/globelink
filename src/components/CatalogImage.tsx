import { cachedCatalogImage } from "@/lib/catalog-storage";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import type { LiveCatalogItem } from "@/lib/live-catalog";
import { CategoryIllustration } from "@/components/CategoryIllustration";
import { trustedDirectCatalogImage } from "@/lib/catalog-reliability";
import {
  resolveVerifiedPlaceMedia,
  verifiedPlaceMediaQueryKey,
  type PlaceMediaInput,
} from "@/lib/place-media.functions";
import {
  publicPlaceMediaQueryKey,
  resolvePublicPlaceMedia,
} from "@/lib/public-place-media.functions";

type CatalogImageLookup = {
  latitude?: number | null;
  longitude?: number | null;
  city?: string | null;
  country?: string | null;
  address?: string | null;
  website?: string | null;
};

type CatalogImageProps = {
  item: Pick<LiveCatalogItem, "id" | "kind" | "title" | "image_url" | "tags">;
  className?: string;
  placeholderClassName?: string;
  priority?: boolean;
  showIllustrationBadge?: boolean;
  fallbackIndex?: number;
  lookup?: CatalogImageLookup | null;
  /** Crédit auteur + licence de la photo (Wikimedia Commons ou DATAtourisme). Activé par défaut. */
  showAttribution?: boolean;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function safeExactHttps(value: unknown): string | null {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (/^(images\.)?unsplash\.com$/i.test(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function tagString(tags: Record<string, unknown>, key: string) {
  const value = tags[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function directImage(
  item: Pick<LiveCatalogItem, "kind" | "title" | "image_url" | "tags"> &
    Partial<Pick<LiveCatalogItem, "provider" | "source_url">>,
): string | null {
  const tags = asRecord(item.tags);
  return (
    cachedCatalogImage(item) ??
    trustedDirectCatalogImage(item, item.image_url) ??
    trustedDirectCatalogImage(item, tags.official_image_url) ??
    trustedDirectCatalogImage(item, tags.provider_image_url)
  );
}

function cachedCatalogAttributions(item: Pick<LiveCatalogItem, "tags">) {
  const tags = asRecord(item.tags);
  const sourceUrl = safeExactHttps(tags.catalog_image_source_url);
  const licenseUrl = safeExactHttps(tags.catalog_image_license_url);
  const attribution = tagString(tags, "catalog_image_attribution");
  const license = tagString(tags, "catalog_image_license");
  if (!sourceUrl && !licenseUrl && !attribution && !license) return [];
  const rows: Array<{ label: string; url?: string | null }> = [];
  // Crédit visible : source de la photo + auteur, puis licence (avec leurs liens).
  const source =
    tagString(tags, "catalog_image_source") === "datatourisme"
      ? "DATAtourisme"
      : "Wikimedia Commons";
  rows.push({
    label: attribution ? `${source} · ${attribution}` : source,
    url: sourceUrl,
  });
  if (license) rows.push({ label: license, url: licenseUrl });
  return rows;
}

export function catalogPlaceMediaInput(
  item: Pick<LiveCatalogItem, "kind" | "title" | "tags">,
  lookup: CatalogImageLookup | null,
  options?: { skipOpenKnowledge?: boolean },
): PlaceMediaInput {
  const tags = asRecord(item.tags);
  return {
    title: item.title,
    kind: item.kind,
    latitude: lookup?.latitude ?? null,
    longitude: lookup?.longitude ?? null,
    city: lookup?.city ?? null,
    country: lookup?.country ?? null,
    website:
      tagString(tags, "official_website") ?? lookup?.website ?? tagString(tags, "website") ?? null,
    address: lookup?.address ?? tagString(tags, "address") ?? null,
    wikidata: tagString(tags, "wikidata"),
    wikipedia: tagString(tags, "wikipedia"),
    wikimediaCommons: tagString(tags, "wikimedia_commons") ?? tagString(tags, "commons"),
    skipOpenKnowledge: options?.skipOpenKnowledge === true,
  };
}

export function CatalogImage({
  item,
  className = "h-full w-full object-cover",
  placeholderClassName,
  priority = false,
  lookup = null,
  showAttribution = true,
}: CatalogImageProps) {
  // Photos : Wikimedia Commons uniquement (cache catalog-media, puis résolution
  // à la demande). Sans photo libre : illustration neutre de catégorie.
  const exactDirect = useMemo(() => directImage(item), [item]);
  const resolveMedia = useServerFn(resolveVerifiedPlaceMedia);
  const resolvePublicMedia = useServerFn(resolvePublicPlaceMedia);
  const primaryInput = useMemo(() => catalogPlaceMediaInput(item, lookup), [item, lookup]);
  const publicInput = useMemo(
    () => ({
      title: item.title,
      kind: item.kind,
      latitude: primaryInput.latitude,
      longitude: primaryInput.longitude,
      city: primaryInput.city ?? null,
      country: primaryInput.country ?? null,
    }),
    [
      item.kind,
      item.title,
      primaryInput.city,
      primaryInput.country,
      primaryInput.latitude,
      primaryInput.longitude,
    ],
  );
  const directAttributions = useMemo(() => cachedCatalogAttributions(item), [item]);
  const [failedUrls, setFailedUrls] = useState<Set<string>>(() => new Set());
  useEffect(() => setFailedUrls(new Set()), [item.id]);

  const directAvailable = exactDirect && !failedUrls.has(exactDirect) ? exactDirect : null;
  const canResolveSource =
    !directAvailable &&
    (!!lookup ||
      !!primaryInput.wikidata ||
      !!primaryInput.wikipedia ||
      !!primaryInput.wikimediaCommons);
  const { data: resolvedMedia, isFetching } = useQuery({
    queryKey: verifiedPlaceMediaQueryKey(
      item.id,
      { ...primaryInput, fastOnly: !priority },
      "primary",
    ),
    queryFn: async () => resolveMedia({ data: { ...primaryInput, fastOnly: !priority } }),
    enabled: canResolveSource,
    staleTime: 12 * 60 * 60_000,
    gcTime: 24 * 60 * 60_000,
    retry: false,
  });
  const resolvedCandidate = safeExactHttps(resolvedMedia?.url);
  const primaryAvailable =
    resolvedCandidate && !failedUrls.has(resolvedCandidate) ? resolvedCandidate : null;
  const primaryExhausted = canResolveSource && !isFetching && !primaryAvailable;
  const { data: publicMedia } = useQuery({
    queryKey: publicPlaceMediaQueryKey(publicInput),
    queryFn: async () => resolvePublicMedia({ data: publicInput }),
    enabled: primaryExhausted && priority && !!lookup,
    staleTime: 12 * 60 * 60_000,
    gcTime: 24 * 60 * 60_000,
    retry: false,
  });
  const publicCandidate = safeExactHttps(publicMedia?.url);
  const publicAvailable =
    publicCandidate && !failedUrls.has(publicCandidate) ? publicCandidate : null;

  const resolvedUrl = directAvailable ?? primaryAvailable ?? publicAvailable;
  const attributions =
    resolvedUrl === directAvailable
      ? directAttributions
      : resolvedUrl === primaryAvailable
        ? (resolvedMedia?.attributions ?? [])
        : (publicMedia?.attributions ?? []);

  if (resolvedUrl) {
    const image = (
      <img
        src={resolvedUrl}
        alt={item.title}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        decoding="async"
        referrerPolicy="no-referrer"
        className={className}
        onError={() => setFailedUrls((current) => new Set([...current, resolvedUrl]))}
      />
    );
    if (!showAttribution || !attributions.length) return image;
    return (
      <div className="relative w-full overflow-hidden bg-secondary">
        {image}
        <div className="absolute bottom-1.5 right-1.5 max-w-[85%] rounded-md bg-black/65 px-2 py-1 text-[9px] leading-tight text-white backdrop-blur-sm">
          Photo ·{" "}
          {attributions.slice(0, 2).map((entry, index) => (
            <span key={`${entry.label}-${index}`}>
              {index > 0 ? " · " : ""}
              {entry.url ? (
                <a
                  href={entry.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2"
                >
                  {entry.label}
                </a>
              ) : (
                entry.label
              )}
            </span>
          ))}
        </div>
      </div>
    );
  }

  return (
    <CategoryIllustration
      kind={item.kind}
      title={item.title}
      className={placeholderClassName ?? className}
    />
  );
}
