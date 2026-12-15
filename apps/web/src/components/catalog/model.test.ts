import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: () => {}, cacheTag: () => {} }));
vi.mock("@/lib/supabase/public", () => ({ createPublicClient: () => ({}) }));

const { parseCatalogFilters } = await import("@/lib/data/catalog");
const model = await import("./model");
type Row = import("./model").CatalogCardRow;

const NOW = Date.parse("2026-10-12T10:00:00Z");

function row(patch: Partial<Row> = {}): Row {
  return {
    id: "t1",
    short_code: "GP3M",
    name: "Grand Prix de la ville",
    status: "published",
    sport_slug: "petanque",
    starts_at: "2026-10-24T12:30:00Z",
    registration_closes_at: "2026-10-24T11:30:00Z",
    address: null,
    city: "Aubagne",
    postcode: "13400",
    lat: 43.29,
    lng: 5.57,
    team_format: "doublette",
    category: "all",
    eligibility: "open",
    registration_mode: "both",
    max_teams: 64,
    fee_cents: 1000,
    fee_per: "team",
    prize_text: null,
    format: "single_elimination",
    club_name: "Boule Aubagnaise",
    club_slug: "boule-aubagnaise",
    active_teams: 23,
    waitlist_teams: 0,
    distance_km: null,
    ...patch,
  };
}

describe("filter options", () => {
  it("offers only the formats and categories of the selected sport", () => {
    const petanque = model.formatOptions("petanque");
    expect(petanque).toContain("melee_rotation");
    expect(model.formatOptions(null)).toEqual(petanque);
    expect(model.categoryOptions("petanque")).not.toContain("all");
  });
  it("ignores a sport that is not offered (football switched off)", () => {
    expect(model.formatOptions("football")).toEqual(model.formatOptions(null));
  });
  it("keeps the current value even if the sport does not offer it", () => {
    expect(model.formatOptions("petanque", "round_robin")).toContain("round_robin");
  });
  it("falls back to every sport for an unknown sport", () => {
    expect(model.formatOptions("curling")).toEqual(model.formatOptions(null));
  });
});

describe("active filters", () => {
  const f = parseCatalogFilters({ quand: "weekend", rayon: "30", format: "swiss", ouverture: "licencies", places: "1", tri: "distance", vue: "carte" }, "petanque");

  it("lists one removable chip per filter, without the sport (SportBar)", () => {
    const chips = model.activeChips(f);
    expect(chips.map((c) => c.key)).toEqual(["when", "radius", "format", "eligibility", "places", "sort"]);
    const when = chips.find((c) => c.key === "when")!;
    expect(when.label).toBe("Ce week-end");
    expect(when.href).toBe("/concours?rayon=30&format=swiss&ouverture=licencies&places=1&vue=carte&tri=distance");
    expect(chips.every((c) => !c.href.includes("sport="))).toBe(true);
    expect(model.panelFilterCount(f)).toBe(5);
  });

  it("clears everything but keeps the view", () => {
    expect(model.clearAllHref(f)).toBe("/concours?vue=carte");
    expect(model.clearAllHref({ ...f, view: "list" })).toBe("/concours");
  });

  it("drops distance filters without a starting point", () => {
    const e = model.effectiveFilters(f, false);
    expect(e.radiusKm).toBeNull();
    expect(e.sort).toBe("date");
    expect(model.effectiveFilters(f, true)).toBe(f);
  });

  it("widens the radius step by step", () => {
    expect(model.widerRadius(30)).toBe(50);
    expect(model.widerRadius(200)).toBeNull();
    expect(model.widerRadius(null)).toBeNull();
  });

  it("pages keep the filters", () => {
    expect(model.pageHref({ ...f, view: "list" }, 2)).toBe("/concours?quand=weekend&rayon=30&format=swiss&ouverture=licencies&places=1&tri=distance&page=2");
    expect(model.parsePage("3", 4)).toBe(3);
    expect(model.parsePage("99", 4)).toBe(4);
    expect(model.parsePage("abc", 4)).toBe(1);
    expect(model.parsePage(undefined, 4)).toBe(1);
  });

  it("counts results", () => {
    expect(model.countLabel(0, false)).toBe("Aucun concours");
    expect(model.countLabel(1, false)).toBe("1 concours");
    expect(model.countLabel(12, false)).toBe("12 concours");
    expect(model.countLabel(50, true)).toBe("Plus de 50 concours");
  });
});

describe("card", () => {
  it("shows places left and the registration shortcut while open", () => {
    const c = model.toCardModel(row(), NOW);
    expect(c.window).toBe("open");
    expect(model.placesInfo(c)).toEqual({ text: "23 / 64 équipes · 41 places", fill: 23 / 64, full: false });
    expect(model.cardAction(c)).toEqual({ href: "/c/GP3M/inscription", label: "S'inscrire", kind: "register" });
    expect(model.statusBadge(c).tone).toBe("accent");
    expect(model.placesInfo(model.toCardModel(row({ active_teams: 63 }), NOW)).text).toBe("63 / 64 équipes · 1 place");
  });

  it("full with a waiting list", () => {
    const c = model.toCardModel(row({ active_teams: 64, waitlist_teams: 3, waitlist_enabled: true }), NOW);
    expect(c.window).toBe("waitlist");
    expect(model.placesInfo(c)).toEqual({ text: "Complet · liste d'attente · 3 en attente", fill: 1, full: true });
    expect(model.cardAction(c)?.label).toBe("Liste d'attente");
  });

  it("full without a waiting list: no shortcut", () => {
    const c = model.toCardModel(row({ active_teams: 64, waitlist_enabled: false }), NOW);
    expect(c.window).toBe("full");
    expect(model.placesInfo(c).text).toBe("Complet");
    expect(model.cardAction(c)).toBeNull();
  });

  it("closed, on-site only and live tournaments", () => {
    expect(model.cardAction(model.toCardModel(row({ registration_closes_at: "2026-10-01T00:00:00Z" }), NOW))).toBeNull();
    const onsite = model.toCardModel(row({ registration_mode: "onsite" }), NOW);
    expect(onsite.window).toBe("onsite_only");
    expect(model.statusBadge(onsite).label).toBe("Inscriptions sur place");
    const live = model.toCardModel(row({ status: "live", active_teams: 32, max_teams: 32 }), NOW);
    expect(model.cardAction(live)).toEqual({ href: "/c/GP3M", label: "Suivre en direct", kind: "live" });
    expect(model.placesInfo(live).text).toBe("32 / 32 équipes");
    expect(model.statusBadge(live).tone).toBe("live");
  });

  it("no limit of teams", () => {
    expect(model.placesInfo(model.toCardModel(row({ max_teams: null }), NOW))).toEqual({ text: "23 équipes inscrites", fill: null, full: false });
  });

  it("never says « Inscriptions ouvertes » once the tournament date has passed (catalog row)", () => {
    const later = Date.parse("2026-10-24T12:30:00Z") + 60_000;
    for (const patch of [{}, { registration_closes_at: null }, { registration_closes_at: "2026-10-30T00:00:00Z" }, { active_teams: 64 }]) {
      const c = model.toCardModel(row(patch), later);
      expect(c.window).toBe("closed");
      expect(model.statusBadge(c).label).toBe("Inscriptions closes");
      expect(model.cardAction(c)).toBeNull();
      expect(model.placesInfo(c).text).not.toContain("places");
    }
  });
});

describe("home feed and club page cards: same rule as the catalog", () => {
  type Home = import("@/lib/data/tournaments").TournamentCard;
  const home = (patch: Partial<Home> = {}): Home => ({
    id: "t2",
    short_code: "GP3M",
    name: "Grand Prix de la ville",
    status: "published",
    sport_slug: "petanque",
    starts_at: "2026-10-24T12:30:00Z",
    registration_closes_at: "2026-10-24T11:30:00Z",
    registration_mode: "both",
    waitlist_enabled: true,
    city: "Aubagne",
    lat: null,
    lng: null,
    team_format: "triplette",
    max_teams: 16,
    fee_cents: 0,
    fee_per: "team",
    prize_text: null,
    eligibility: "licensed",
    club: { name: "Club", slug: "club" },
    teamCount: 4,
    waitlistTeams: 0,
    distanceKm: 12.4,
    ...patch,
  });
  /** The feed card and the catalog card of the same tournament, at the same time. */
  const both = (h: Partial<Home>, r: Partial<Row>, now: number) => [model.toCardModel(home(h), now), model.toCardModel(row(r), now)];

  it("open: same badge and shortcut as the catalog", () => {
    const [feed, catalog] = both({}, {}, NOW);
    expect(feed).toMatchObject({ window: "open", activeTeams: 4, clubName: "Club", distanceKm: 12.4, competitionFormat: null });
    expect(model.statusBadge(feed)).toEqual(model.statusBadge(catalog!));
    expect(model.statusBadge(feed)).toEqual({ tone: "accent", label: "Inscriptions ouvertes" });
    expect(model.cardAction(feed)?.kind).toBe("register");
  });

  it("past (GP3M seen after its date): « Inscriptions closes », like the catalog", () => {
    const after = Date.parse("2026-10-25T08:00:00Z");
    const [feed, catalog] = both({}, {}, after);
    expect(model.statusBadge(feed)).toEqual({ tone: "neutral", label: "Inscriptions closes" });
    expect(model.statusBadge(feed)).toEqual(model.statusBadge(catalog!));
    expect(model.cardAction(feed)).toBeNull();
    // No closing time at all: the start time closes registrations.
    const started = model.toCardModel(home({ registration_closes_at: null }), Date.parse("2026-10-24T12:31:00Z"));
    expect(model.statusBadge(started).label).toBe("Inscriptions closes");
  });

  it("full: waiting list or « Complet », counting only the teams that hold a place", () => {
    const wait = model.toCardModel(home({ teamCount: 16, waitlistTeams: 2 }), NOW);
    expect(model.statusBadge(wait)).toEqual({ tone: "warning", label: "Liste d'attente" });
    expect(model.placesInfo(wait).text).toBe("Complet · liste d'attente · 2 en attente");
    const full = model.toCardModel(home({ teamCount: 16, waitlist_enabled: false }), NOW);
    expect(model.statusBadge(full).label).toBe("Complet");
    expect(model.cardAction(full)).toBeNull();
  });

  it("without the current time, never claims « Inscriptions ouvertes »", () => {
    const c = model.toCardModel(home());
    expect(c.window).toBeNull();
    expect(model.statusBadge(c).label).not.toBe("Inscriptions ouvertes");
    expect(model.cardAction(c)).toBeNull();
  });

  it("one badge for every list: draft, live and other statuses", () => {
    expect(model.tournamentBadge("draft", "closed")).toEqual({ tone: "warning", label: "Brouillon" });
    expect(model.tournamentBadge("live", "closed")).toEqual({ tone: "live", label: "En cours" });
    expect(model.tournamentBadge("registration_closed", "closed").label).toBe("Inscriptions closes");
    expect(model.tournamentBadge("published", "closed").label).toBe("Inscriptions closes");
  });
});

describe("dates", () => {
  it("formats the date the French way", () => {
    expect(model.whenLabel("2026-10-24T12:30:00Z")).toBe("sam. 24 oct. · 14 h 30");
  });
});

describe("map", () => {
  it("groups tournaments held at the same place and lists the others apart", () => {
    const rows = [
      row({ id: "a", short_code: "AAAA" }),
      row({ id: "b", short_code: "BBBB", lat: 43.29001, lng: 5.57001 }),
      row({ id: "c", short_code: "CCCC", sport_slug: "football", lat: 45.76, lng: 4.84, city: "Lyon" }),
      row({ id: "d", short_code: "DDDD", lat: null, lng: null }),
    ];
    const { points, withoutPosition } = model.mapPoints(rows);
    expect(withoutPosition.map((r) => r.id)).toEqual(["d"]);
    expect(points).toHaveLength(2);
    expect(points[0]!.items.map((i) => i.code)).toEqual(["AAAA", "BBBB"]);
    expect(points[0]!.items[0]).toMatchObject({ href: "/concours/AAAA", when: "sam. 24 oct. · 14 h 30 · Aubagne" });
    expect(points[0]!.accentToken).toBe("petanque");
    expect(points[1]!.accentToken).toBe("football");
  });
});
