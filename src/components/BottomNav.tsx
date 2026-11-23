import { useEffect, useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  ChevronRight,
  Compass,
  Flame,
  Home,
  Map,
  Notebook,
  ShoppingBag,
  Sparkles,
  User as UserIcon,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth-context";
import { QuickCreate } from "@/components/QuickCreate";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { supabase } from "@/integrations/supabase/client";

const explorerPrefixes = ["/map", "/destinations", "/activities", "/deals", "/marketplace"];

export function BottomNav() {
  const { user } = useAuth();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => setHydrated(true), []);
  const hiddenOn = ["/auth", "/forgot-password", "/reset-password", "/verify-email", "/onboarding", "/beta"];

  const { data: profile } = useQuery({
    queryKey: ["bottom-nav-profile", user?.id],
    enabled: !!user,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await supabase
        .from("profiles")
        .select("username")
        .eq("id", user!.id)
        .maybeSingle();
      return data ?? null;
    },
  });

  if (hiddenOn.some((path) => pathname.startsWith(path))) return null;

  const profilePath = user
    ? profile?.username
      ? `/profile/${profile.username}`
      : "/settings/profile"
    : "/auth";
  const explorerActive = explorerPrefixes.some((prefix) => pathname.startsWith(prefix));

  return (
    <nav
      aria-label="Navigation principale"
      className="mobile-bottom-nav fixed inset-x-0 bottom-0 z-40 lg:hidden"
      data-hydrated={hydrated ? "true" : "false"}
    >
      <div className="mobile-bottom-nav-inner grid grid-cols-[1fr_1fr_56px_1fr_1fr] items-center border-t border-border/70 bg-card/96 px-1.5 pt-1 shadow-[0_-10px_35px_-24px_rgba(3,28,43,.45)] backdrop-blur-xl">
        <NavItem to="/" label="Accueil" Icon={Home} exact tourId="home-mobile" />
        <MobileExplorer active={explorerActive} pathname={pathname} />

        <div data-tour="quick-create-mobile" className="relative flex justify-center">
          <QuickCreate compact />
        </div>

        <NavItem
          to={user ? "/trips" : "/auth"}
          label="Mes voyages"
          Icon={Notebook}
          activePrefixes={["/trips", "/intelligence", "/ai-trip", "/ai-pro", "/match"]}
          tourId="travel-mobile"
        />

        <NavItem to={profilePath} label="Profil" Icon={UserIcon} activePrefixes={["/profile"]} tourId="profile-mobile" />
      </div>
    </nav>
  );
}

function MobileExplorer({ active, pathname }: { active: boolean; pathname: string }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <button
          type="button"
          aria-label="Explorer"
          aria-current={active ? "location" : undefined}
          data-tour="explorer-mobile"
          className={`relative flex min-h-[52px] w-full touch-manipulation select-none flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-xs font-semibold leading-none transition active:bg-secondary/70 ${
            active ? "text-primary [&_.nav-dot]:scale-100 [&_svg]:stroke-[2.4]" : "text-muted-foreground"
          }`}
        >
          <Map className="h-[21px] w-[21px] transition" />
          <span className="max-w-full truncate">Explorer</span>
          <span className="nav-dot absolute bottom-0.5 h-1 w-1 scale-0 rounded-full bg-primary transition" />
        </button>
      </SheetTrigger>

      <SheetContent side="bottom" className="max-h-[88dvh] overflow-y-auto rounded-t-3xl border-border/70 bg-card/95 px-0 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pt-4 shadow-elevated backdrop-blur-2xl">
        <SheetHeader className="px-5 pb-2 text-left">
          <SheetTitle>Explorer GlobeLink</SheetTitle>
          <SheetDescription>
            Consulte la carte, les destinations et les activités.
          </SheetDescription>
        </SheetHeader>

        <div className="grid gap-2 px-4 pb-4">
          <ExplorerLink
            to="/map"
            Icon={Map}
            title="Carte"
            description="Hôtels, restaurants et lieux"
            active={pathname.startsWith("/map")}
          />
          <ExplorerLink
            to="/destinations"
            Icon={Compass}
            title="Destinations"
            description="Découvrir les destinations GlobeLink"
            active={pathname.startsWith("/destinations")}
          />
          <ExplorerLink
            to="/activities"
            Icon={Sparkles}
            title="Activités"
            description="Trouver des expériences et activités"
            active={pathname.startsWith("/activities")}
          />
          <ExplorerLink
            to="/deals"
            Icon={Flame}
            title="Sélection du moment"
            description="Voir les lieux et activités sélectionnés"
            active={pathname.startsWith("/deals")}
          />
          <ExplorerLink
            to="/marketplace"
            Icon={ShoppingBag}
            title="Marketplace"
            description="Guides, itinéraires et produits voyage"
            active={pathname.startsWith("/marketplace")}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ExplorerLink({
  to,
  Icon,
  title,
  description,
  active,
}: {
  to: string;
  Icon: typeof Home;
  title: string;
  description: string;
  active: boolean;
}) {
  return (
    <SheetClose asChild>
      <Link
        aria-current={active ? "page" : undefined}
        to={to as any}
        preload="intent"
        className={`flex min-h-[64px] items-center gap-3 rounded-2xl border px-3.5 py-2.5 transition active:scale-[0.99] ${
          active
            ? "border-primary/30 bg-primary/10 text-foreground"
            : "border-border/70 bg-background/75 text-foreground active:bg-secondary/80"
        }`}
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-secondary text-primary">
          <Icon className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1 text-left">
          <span className="block truncate text-sm font-semibold">{title}</span>
          <span className="mt-0.5 block truncate text-xs font-medium text-muted-foreground">{description}</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      </Link>
    </SheetClose>
  );
}

function NavItem({
  to,
  label,
  Icon,
  exact,
  activePrefixes,
  tourId,
}: {
  to: string;
  label: string;
  Icon: typeof Home;
  exact?: boolean;
  activePrefixes?: string[];
  tourId?: string;
}) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const forcedActive = activePrefixes?.some((prefix) => pathname.startsWith(prefix)) ?? false;

  return (
    <Link
      to={to as any}
      preload="intent"
      aria-current={forcedActive ? "location" : undefined}
      data-tour={tourId}
      activeOptions={exact ? { exact: true } : undefined}
      activeProps={{ className: "!text-primary [&_.nav-dot]:scale-100 [&_svg]:stroke-[2.4]" }}
      className={`relative flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-xs font-semibold leading-none transition active:bg-secondary/70 ${
        forcedActive ? "text-primary [&_.nav-dot]:scale-100 [&_svg]:stroke-[2.4]" : "text-muted-foreground"
      }`}
    >
      <Icon className="h-[21px] w-[21px] transition" />
      <span className="max-w-full text-center leading-tight">{label}</span>
      <span className="nav-dot absolute bottom-0.5 h-1 w-1 scale-0 rounded-full bg-primary transition" />
    </Link>
  );
}
