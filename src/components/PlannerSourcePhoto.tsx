import type { PlannerPhoto } from "@/lib/planner/trip-planner";

// Photo libre d'une source du planificateur GlobeLink+, toujours avec son
// crédit (source, auteur, licence). Sans photo stockée : rien n'est affiché.

export function PlannerSourcePhoto({
  photo,
  title,
}: {
  photo?: PlannerPhoto | null;
  title: string;
}) {
  if (!photo) return null;
  return (
    <img
      src={photo.url}
      alt={title}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="aspect-[16/9] w-full object-cover"
    />
  );
}

export function PlannerSourcePhotoCredit({ photo }: { photo?: PlannerPhoto | null }) {
  if (!photo) return null;
  return (
    <p className="px-3 pb-2 text-[10px] leading-snug text-muted-foreground">
      Photo :{" "}
      <a
        href={photo.sourceUrl}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="underline underline-offset-2"
      >
        {photo.source}
      </a>
      {photo.author ? ` · ${photo.author}` : ""}
      {" · "}
      {photo.licenseUrl ? (
        <a
          href={photo.licenseUrl}
          target="_blank"
          rel="noopener noreferrer license"
          className="underline underline-offset-2"
        >
          {photo.license}
        </a>
      ) : (
        photo.license
      )}
    </p>
  );
}
