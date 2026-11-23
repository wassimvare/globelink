import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Info } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  fetchVerifiedDestinationCovers,
  type DestinationCoverMedia,
} from "@/lib/destination-media.functions";
import { verifiedDestinationCover } from "@/lib/destination-cover";

type DestinationImageProps = {
  title: string;
  country?: string | null;
  storedUrl?: string | null;
  resolvedMedia?: DestinationCoverMedia | null;
  resolve?: boolean;
  emoji?: string;
  className?: string;
  placeholderClassName?: string;
  priority?: boolean;
  showAttribution?: boolean;
  attributionLabel?: string;
};

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function DestinationImage({
  title,
  country,
  storedUrl,
  resolvedMedia,
  resolve = true,
  emoji = "🌍",
  className = "h-full w-full object-cover",
  placeholderClassName = "h-full w-full",
  priority = false,
  showAttribution = true,
  attributionLabel,
}: DestinationImageProps) {
  const resolveCovers = useServerFn(fetchVerifiedDestinationCovers);
  const requestedTitles = useMemo(
    () =>
      Array.from(
        new Set([title, country].map((value) => String(value ?? "").trim()).filter(Boolean)),
      ),
    [country, title],
  );
  const exactStored = verifiedDestinationCover(storedUrl);
  const { data: fetchedMedia = [], isFetching } = useQuery({
    queryKey: ["destination-landmark-cover-v2", ...requestedTitles.map(normalize)],
    queryFn: () =>
      resolveCovers({ data: { titles: requestedTitles } }) as Promise<DestinationCoverMedia[]>,
    enabled: resolve && !resolvedMedia && requestedTitles.length > 0,
    staleTime: 24 * 60 * 60_000,
    gcTime: 7 * 24 * 60 * 60_000,
    retry: 1,
  });
  const fetched = useMemo(() => {
    for (const requested of requestedTitles) {
      const media = fetchedMedia.find((entry) => normalize(entry.title) === normalize(requested));
      if (media) return media;
    }
    return fetchedMedia[0] ?? null;
  }, [fetchedMedia, requestedTitles]);
  const activeMedia = resolvedMedia ?? fetched;
  const candidates = useMemo(
    () =>
      Array.from(
        new Set([activeMedia?.url, exactStored].filter((value): value is string => !!value)),
      ),
    [activeMedia?.url, exactStored],
  );
  const sourceKey = JSON.stringify([title, country, exactStored, activeMedia?.url]);
  const [failures, setFailures] = useState<{ sourceKey: string; urls: Set<string> }>();
  const src = candidates.find(
    (value) => failures?.sourceKey !== sourceKey || !failures.urls.has(value),
  );
  const imageRef = useRef<HTMLImageElement>(null);

  const markFailed = useCallback(
    (url: string) => {
      setFailures((current) => {
        if (current?.sourceKey !== sourceKey) return { sourceKey, urls: new Set([url]) };
        if (current.urls.has(url)) return current;
        return { sourceKey, urls: new Set([...current.urls, url]) };
      });
    },
    [sourceKey],
  );

  useEffect(() => {
    const image = imageRef.current;
    if (src && image?.complete && image.naturalWidth === 0) markFailed(src);
  }, [src, markFailed]);

  if (!src) {
    return (
      <div
        className={`${placeholderClassName} grid place-items-center bg-gradient-to-br from-primary/10 via-secondary to-ocean-teal/10`}
        role="img"
        aria-label={
          isFetching
            ? `Chargement du monument emblématique de ${title}`
            : `Image de ${title} indisponible`
        }
      >
        <span className="text-5xl" aria-hidden="true">
          {emoji}
        </span>
      </div>
    );
  }

  const image = (
    <img
      ref={imageRef}
      src={src}
      alt={activeMedia?.landmark ? `${activeMedia.landmark}, ${title}` : title}
      loading={priority ? "eager" : "lazy"}
      fetchPriority={priority ? "high" : "auto"}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => markFailed(src)}
      className={className}
    />
  );

  if (!showAttribution || !activeMedia || src !== activeMedia.url) return image;
  return (
    <div className="relative h-full w-full overflow-hidden">
      {image}
      <a
        href={activeMedia.sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={
          attributionLabel
            ? "absolute right-0 top-0 z-10 grid size-11 place-items-center text-white focus-visible:outline-2 focus-visible:outline-offset-[-4px]"
            : "absolute right-2 top-2 z-10 max-w-[85%] rounded-full bg-black/75 px-2 py-1 text-xs font-semibold text-white backdrop-blur"
        }
        title={[activeMedia.attribution, activeMedia.license].filter(Boolean).join(" · ")}
        aria-label={
          attributionLabel
            ? [attributionLabel, activeMedia.landmark, activeMedia.attribution, activeMedia.license]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
      >
        {attributionLabel ? (
          <span className="grid size-6 place-items-center rounded-full bg-black/75">
            <Info className="size-4" aria-hidden="true" />
          </span>
        ) : (
          `${activeMedia.landmark} · Wikimedia`
        )}
      </a>
    </div>
  );
}
