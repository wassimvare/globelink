import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, MapPin, Search } from "lucide-react";
import { DestinationImage } from "@/components/DestinationImage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DestinationCoverMedia } from "@/lib/destination-media.functions";

const destinations: Array<DestinationCoverMedia & { slug: string; symbol: string }> = [
  {
    title: "Portugal",
    slug: "portugal",
    symbol: "🇵🇹",
    landmark: "Tour de Belém",
    url: "/destinations/portugal.webp",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Torre_Bel%C3%A9m_April_2009-4a.jpg",
    attribution: "Alvesgaspar",
    license: "CC BY-SA 3.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/3.0/",
  },
  {
    title: "Italie",
    slug: "italie",
    symbol: "🇮🇹",
    landmark: "Colisée",
    url: "/destinations/italie.webp",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Colosseo_2020.jpg",
    attribution: "FeaturedPics",
    license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
  },
  {
    title: "Japon",
    slug: "japon",
    symbol: "🇯🇵",
    landmark: "Mont Fuji vu d’Ōwakudani",
    url: "/destinations/japon.webp",
    sourceUrl:
      "https://commons.wikimedia.org/wiki/File:View_of_Mount_Fuji_from_%C5%8Cwakudani_20211202.jpg",
    attribution: "Suicasmo",
    license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
  },
];

export function HomeDiscovery() {
  const navigate = useNavigate();

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-3 pt-4 sm:space-y-7 sm:px-6 sm:pt-7">
      <section
        aria-labelledby="guest-home-title"
        className="rounded-2xl border border-border bg-card p-4 sm:p-7 lg:grid lg:grid-cols-[1fr_.9fr] lg:items-center lg:gap-8"
      >
        <div>
          <h1
            id="guest-home-title"
            className="font-display text-2xl font-semibold leading-tight sm:text-4xl"
          >
            Prépare ton prochain voyage
          </h1>
          <p className="mt-2 max-w-lg text-base leading-relaxed text-muted-foreground">
            GlobeLink t’aide à découvrir des destinations, échanger avec des voyageurs et préparer
            ton séjour.
          </p>
        </div>
        <form
          role="search"
          aria-label="Rechercher une destination"
          className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 lg:mt-0"
          onSubmit={(event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get("q");
            if (typeof value === "string" && value.trim()) {
              void navigate({ to: "/search", search: { q: value.trim() } });
            }
          }}
        >
          <div className="min-w-0">
            <label htmlFor="home-search" className="mb-1.5 block text-sm font-semibold">
              Où veux-tu partir ?
            </label>
            <Input
              id="home-search"
              name="q"
              type="search"
              placeholder="Pays ou ville"
              required
              className="md:text-base"
            />
          </div>
          <Button type="submit" className="min-h-11 min-w-11 px-3">
            <Search aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Rechercher</span>
          </Button>
        </form>
      </section>

      <section aria-labelledby="home-destinations-title">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3">
          <h2
            id="home-destinations-title"
            className="font-display text-xl font-semibold sm:text-2xl"
          >
            Destinations à découvrir
          </h2>
          <Link
            to="/destinations"
            className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary hover:underline"
          >
            Toutes les destinations <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
        <div className="grid grid-cols-3 gap-2 sm:gap-4">
          {destinations.map((destination, index) => (
            <article
              key={destination.slug}
              className="relative min-w-0 overflow-hidden rounded-2xl border border-border bg-card"
            >
              <div className="aspect-square bg-secondary sm:aspect-[16/10]">
                <DestinationImage
                  title={destination.title}
                  emoji={destination.symbol}
                  resolvedMedia={destination}
                  attributionLabel="Crédit photo"
                  resolve={false}
                  priority={index === 0}
                />
              </div>
              <Link
                to="/destinations/$slug"
                params={{ slug: destination.slug }}
                className="flex min-h-11 items-center gap-1.5 px-2 py-2 text-sm font-semibold after:absolute after:inset-0 hover:underline focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring sm:px-3 sm:text-base"
              >
                <MapPin
                  className="hidden h-4 w-4 shrink-0 text-primary sm:block"
                  aria-hidden="true"
                />{" "}
                {destination.title}
              </Link>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
