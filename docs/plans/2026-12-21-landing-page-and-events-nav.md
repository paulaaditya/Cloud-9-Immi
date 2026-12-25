# Landing Page, Frosted Header Navigation, and Events Tournament Explorer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Cloud9-themed sales-style landing page at `/` with 3 alternating side-by-side explainer/screenshot sections (using real screenshots of a Cloud9 winning match), a persistent frosted-glass/liquid-glass header across all pages (`Home`, `Matches`, `Events`, `Stats`), and a tournament-logo-first `/events` explorer that drills into each event's matches.

**Architecture:** Extract a shared `SiteHeader` + `MatchPickerProvider` so the frosted-glass navigation bar (`Home`, `Matches`, `Events`, `Stats`) and `GameSelectionTool` modal work identically on `/`, `/coach`, `/events`, and `/stats/*`. Extend `backend/src/vlr/site.py` (`parse_vct_hub`) to extract official VLR tournament `logo_url`s for `/api/v1/events`, build `/events` (`EventsExplorer`) for tournament-to-match drill-down, and build `/` (`LandingPage`) using `liquid-glass` controls (`GlassTabs`, `GlassButton`) plus GSAP ScrollTrigger spatial entrances (`antigravity-design-expert`) while preserving the existing `#f0f9ff` / `#008cd4` / `#00aeef` / `#06142b` palette.

**Tech Stack:** Next.js 15 (React 19, TypeScript strict, Tailwind CSS 3.4), Zustand, `liquid-glass` (`@ui-sdk/core@0.1.0-beta.13`, `@ui-sdk/react@0.1.0-beta.13`), `gsap`, FastAPI + pytest, Jest + React Testing Library.

**Spec:** User request in conversation `4fddc878-7a55-41be-b103-9f086c9a76af`.

## Global Constraints

- **No emojis** anywhere in code, comments, UI copy, tests, docs, or commit messages.
- **No unsolicited server starts:** Do NOT start/restart backend (`8000`) or frontend (`3000`) servers unless explicitly instructed by the user; ask the user to start them (or grant permission) before capturing live screenshots for `frontend/public/screenshots/`.
- **Preserve current color palette and solids:** Keep `--background: #f0f9ff`, `--c9-blue: #008cd4`, `--c9-cyan: #00aeef`, `--c9-blue-dark: #006296`, `.c9-bg-ethereal`, `.glass-panel`, `.glass-card`, and `#06142b` replay surfaces.
- **Liquid Glass rules:** Install `liquid-glass` files verbatim into `src/components/liquid-glass/` and never edit files inside `src/components/liquid-glass/`.
- **Antigravity Design Expert rules:** Respect `prefers-reduced-motion: reduce`, use GPU-friendly transforms (`will-change: transform`), smooth `0.3s ease-out` transitions, and spatial depth without continuous `filter` / `box-shadow` animations.
- **Strict TDD & Types:** Write failing tests before implementation, enforce strict TypeScript interfaces (no untyped `any`) and Pydantic/typed Python, and run all git commands strictly inside `c9-oracle`.

---

### Task 1: Backend VLR Tournament Logos in `parse_vct_hub` and `/api/v1/events`

**Files:**
- Modify: `c9-oracle/backend/src/vlr/site.py:151-180`
- Test: `c9-oracle/backend/tests/test_vlr_site.py`
- Test: `c9-oracle/backend/tests/test_vlr_api_routes.py`

**Interfaces:**
- Produces: `VctEvent` dict from `site.parse_vct_hub()` and `GET /api/v1/events` containing `logo_url: Optional[str]` (normalized `https://...` URL from `<div class="event-item-thumb"><img src="...">`).

- [ ] **Step 1: Write the failing test in `backend/tests/test_vlr_site.py` and `backend/tests/test_vlr_api_routes.py`**

Add to `c9-oracle/backend/tests/test_vlr_site.py`:

```python
def test_hubs_extract_tournament_logos():
    events_2025 = site.parse_vct_hub(fixture_page(f"{B}/vct-2025"), 2025)
    assert events_2025
    assert all(
        isinstance(e.get("logo_url"), str) and e["logo_url"].startswith("https://")
        for e in events_2025
    )
```

Check `c9-oracle/backend/tests/test_vlr_api_routes.py` and add a route test confirming `/api/v1/events` includes `logo_url`:

```python
def test_events_endpoint_includes_logo_url(monkeypatch):
    async def fake_events():
        return [
            {
                "event_id": "2283",
                "slug": "valorant-champions-2025",
                "name": "Valorant Champions 2025",
                "year": 2025,
                "region": "International",
                "stage": "Champions",
                "status": "completed",
                "dates": "Sep 12-Oct 6",
                "logo_url": "https://owcdn.net/img/63067806d167d.png",
            }
        ]

    monkeypatch.setattr("src.vlr.site.get_vct_events", fake_events)
    client = TestClient(app)
    res = client.get("/api/v1/events")
    assert res.status_code == 200
    body = res.json()
    assert body[0]["logo_url"] == "https://owcdn.net/img/63067806d167d.png"
```

- [ ] **Step 2: Run tests to verify failure**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend"
& ".\.venv\Scripts\python.exe" -m pytest tests/test_vlr_site.py::test_hubs_extract_tournament_logos -v
```
Expected: FAIL because `e.get("logo_url")` is `None`.

- [ ] **Step 3: Implement `logo_url` extraction in `backend/src/vlr/site.py`**

In `c9-oracle/backend/src/vlr/site.py`, inside `parse_vct_hub`:

```python
def _normalize_logo_url(src: Optional[str]) -> Optional[str]:
    if not src:
        return None
    s = html_lib.unescape(src).strip()
    if not s:
        return None
    if s.startswith("//"):
        return f"https:{s}"
    if s.startswith("/"):
        return f"{VLR_BASE}{s}"
    if s.startswith("http://") or s.startswith("https://"):
        return s
    return None
```

Inside `parse_vct_hub`:

```python
        thumb = re.search(r'class="event-item-thumb"[^>]*>.*?<img[^>]+src="([^"]+)"', block, re.S)
        logo_url = _normalize_logo_url(thumb.group(1) if thumb else None)
        seen.add(href.group(1))
        out.append(
            {
                "event_id": href.group(1),
                "slug": href.group(2),
                "name": name,
                "year": year,
                "region": kind["region"],
                "stage": kind["stage"],
                "status": status.group(1) if status else "unknown",
                "dates": _text(dates.group(1)) if dates else "",
                "logo_url": logo_url,
            }
        )
```

- [ ] **Step 4: Run backend tests to verify pass**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend"
& ".\.venv\Scripts\python.exe" -m pytest tests/test_vlr_site.py tests/test_vlr_api_routes.py -v
```
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle"
git add backend/src/vlr/site.py backend/tests/test_vlr_site.py backend/tests/test_vlr_api_routes.py
git commit -m "feat: extract official tournament logo_url in VLR event hub parser"
```

---

### Task 2: Install `liquid-glass` Components, `gsap`, and Update Frontend API Types + Client

**Files:**
- Modify: `c9-oracle/frontend/package.json`
- Create (verbatim via `liquid-glass` assets/CLI): `c9-oracle/frontend/src/components/liquid-glass/*` (`button`, `tabs`, `card`, `badge` + engine files)
- Modify: `c9-oracle/frontend/jest.setup.ts`
- Modify: `c9-oracle/frontend/src/types/api.ts:199-219`
- Modify: `c9-oracle/frontend/src/lib/api.ts:1-60`
- Modify: `c9-oracle/frontend/src/lib/api.test.ts`

**Interfaces:**
- Produces: `VctEvent` (`logo_url?: string | null` added), `fetchEvents(): Promise<VctEvent[]>` in `src/lib/api.ts`.
- Produces: `@/components/liquid-glass` (`GlassButton`, `GlassTabs`, `GlassCard`, `GlassBadge`) and `gsap` package.

- [ ] **Step 1: Write the failing test in `frontend/src/lib/api.test.ts`**

Add a test for `fetchEvents()`:

```ts
  it("fetchEvents fetches GET /api/v1/events", async () => {
    const payload = [
      {
        event_id: "2283",
        name: "Valorant Champions 2025",
        year: 2025,
        region: "International",
        stage: "Champions",
        status: "completed",
        logo_url: "https://owcdn.net/img/63067806d167d.png",
      },
    ];
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(payload) } as Response)
    ) as jest.Mock;
    const res = await fetchEvents();
    expect(global.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/events$/));
    expect(res).toEqual(payload);
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm test -- src/lib/api.test.ts --watchAll=false
```
Expected: FAIL (`fetchEvents` is not exported).

- [ ] **Step 3: Install `liquid-glass` dependencies (`@ui-sdk/core`, `@ui-sdk/react`, `gsap`), copy `liquid-glass` files verbatim, and update `api.ts` / `types/api.ts` / `jest.setup.ts`**

1. Install packages in `c9-oracle/frontend`:
   ```powershell
   cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
   npm install @ui-sdk/core@0.1.0-beta.13 @ui-sdk/react@0.1.0-beta.13 gsap
   ```
2. Copy the `liquid-glass` component files (`index.ts`, `engine.ts`, `dom-snapshot.ts`, `glass-layer.tsx`, `glass-lens.tsx`, `glass-button.tsx`, `glass-tabs.tsx`, `glass-card.tsx`, `glass-badge.tsx`, `glass-gather.ts`, `glass-wave-model.ts`, `glass-wave-renderer.ts`, `glass-action-button.tsx`, `glass-button-group.tsx`, `glass-slide-to-confirm.tsx`, `glass-sweep.ts`) verbatim from `C:\Users\adity\.agents\skills\liquid-glass\assets\components\liquid-glass\` into `c9-oracle/frontend/src/components/liquid-glass/` (or run `npx shadcn@4.24.1 add https://liquidglass.onemorethink.dev/r/button.json https://liquidglass.onemorethink.dev/r/tabs.json https://liquidglass.onemorethink.dev/r/card.json https://liquidglass.onemorethink.dev/r/badge.json` — verify `src/components/liquid-glass/` receives exact unmodified files).
3. In `c9-oracle/frontend/jest.setup.ts`, add jsdom-safe `ResizeObserver`, `IntersectionObserver`, and `window.matchMedia` mocks if absent so `GlassTabs` / `GlassButton` render cleanly in Jest without WebGL2.
4. In `c9-oracle/frontend/src/types/api.ts`, update `VctEvent`:
   ```ts
   export interface VctEvent {
     event_id: string;
     slug?: string;
     name: string;
     year: number;
     region: string;
     stage: string;
     status: string;
     dates?: string;
     logo_url?: string | null;
   }
   ```
5. In `c9-oracle/frontend/src/lib/api.ts`, export `fetchEvents`:
   ```ts
   export async function fetchEvents(): Promise<VctEvent[]> {
     const res = await fetch(`${API_BASE_URL}/api/v1/events`);
     if (!res.ok) {
       throw new Error(`Failed to fetch events: ${res.status} ${res.statusText}`);
     }
     return res.json();
   }
   ```

- [ ] **Step 4: Run `api.test.ts` and `tsc --noEmit` to verify pass**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm test -- src/lib/api.test.ts --watchAll=false
npx tsc --noEmit
```
Expected: PASS and 0 TypeScript errors.

- [ ] **Step 5: Commit**

```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle"
git add frontend/package.json frontend/package-lock.json frontend/jest.setup.ts frontend/src/components/liquid-glass frontend/src/types/api.ts frontend/src/lib/api.ts frontend/src/lib/api.test.ts
git commit -m "feat: add liquid-glass components, gsap, and fetchEvents API client"
```

---

### Task 3: Shared Frosted-Glass `SiteHeader`, `MatchCatalogContext`, and Persistent Header Across All Pages

**Files:**
- Create: `c9-oracle/frontend/src/components/MatchCatalogProvider.tsx`
- Create: `c9-oracle/frontend/src/components/SiteHeader.tsx`
- Create: `c9-oracle/frontend/src/components/SiteHeader.test.tsx`
- Modify: `c9-oracle/frontend/src/app/layout.tsx`
- Modify: `c9-oracle/frontend/src/app/globals.css:17-25`
- Modify: `c9-oracle/frontend/src/components/AppShell.tsx`
- Modify: `c9-oracle/frontend/src/components/CoachDashboard.test.tsx`

**Interfaces:**
- Produces: `MatchCatalogProvider` wrapping `layout.tsx` children, exposing `useMatchCatalog()` (`series`, `seriesLoading`, `seriesError`, `isPickerOpen`, `openPicker`, `closePicker`, `selectMatch(id)`), rendering `<GameSelectionTool />` globally so **Matches** opens the game selector from any route.
- Produces: `SiteHeader` (`sticky top-0 z-40` frosted-glass bar with `backdrop-blur-xl`, Cloud9 logo Home link, `GlassTabs` navigation with `Home`, `Matches`, `Events`, `Stats` tabs, plus optional active-match pill & `series-score` when on `/coach`).

- [ ] **Step 1: Write the failing test in `frontend/src/components/SiteHeader.test.tsx`**

```tsx
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { SiteHeader } from "./SiteHeader";
import { MatchCatalogProvider } from "./MatchCatalogProvider";

const pushMock = jest.fn();
let pathnameMock = "/";

jest.mock("next/navigation", () => ({
  usePathname: () => pathnameMock,
  useRouter: () => ({ push: pushMock }),
}));

describe("SiteHeader", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pathnameMock = "/";
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
    ) as jest.Mock;
  });

  it("renders frosted header with Home, Matches, Events, and Stats tabs", () => {
    render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Home" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Matches" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Events" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Stats" })).toBeInTheDocument();
  });

  it("scrolls to top when Home is clicked on the landing page and routes home from subpages", () => {
    window.scrollTo = jest.fn();
    render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

    pathnameMock = "/stats";
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    expect(pushMock).toHaveBeenCalledWith("/");
  });

  it("opens GameSelectionTool when Matches tab is clicked and routes to /events and /stats", () => {
    render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("tab", { name: "Matches" }));
    expect(screen.getByRole("dialog", { name: /vct matches/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Events" }));
    expect(pushMock).toHaveBeenCalledWith("/events");

    fireEvent.click(screen.getByRole("tab", { name: "Stats" }));
    expect(pushMock).toHaveBeenCalledWith("/stats");
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm test -- src/components/SiteHeader.test.tsx --watchAll=false
```
Expected: FAIL because `SiteHeader` and `MatchCatalogProvider` do not exist yet.

- [ ] **Step 3: Implement `MatchCatalogProvider.tsx`, `SiteHeader.tsx`, and update `layout.tsx`, `globals.css`, `AppShell.tsx`, `CoachDashboard.test.tsx`**

1. **`MatchCatalogProvider.tsx`**:
   - Fetches `fetchFeaturedSeries()` once on mount, sets default Cloud9 match in `useCoachStore` if `selectedSeriesId` is empty.
   - Holds `isPickerOpen` state (`openPicker`, `closePicker`).
   - Renders `<GameSelectionTool isOpen={isPickerOpen} onClose={closePicker} matches={series} isLoading={seriesLoading} error={seriesError} selectedSeriesId={selectedSeriesId} onSelectMatch={selectMatch} />`.
   - `selectMatch(id)`: calls `setMatchId(id)`, `setGameIndex(0)`, `closePicker()`, and if `pathname !== "/coach"` calls `router.push("/coach")`.

2. **`SiteHeader.tsx`**:
   - Sticky/top frosted glass header (`sticky top-0 z-40 border-b border-sky-300/60 bg-white/65 backdrop-blur-xl shadow-[0_8px_32px_rgba(0,140,212,0.10)]`) with the subtle bottom `#00aeef` hairline gradient.
   - Left: Brand button/link (`<Cloud9Logo size={30} glow={false} showWatermark={false} />` + `CLOUD9 ORACLE`) that scrolls to top on `/` or navigates to `/`.
   - Center/Left-nav: `<GlassTabs>` with options:
     - `{ value: "home", label: "Home" }`
     - `{ value: "matches", label: "Matches" }`
     - `{ value: "events", label: "Events" }`
     - `{ value: "stats", label: "Stats" }`
     with `highlightClassName="bg-[#008cd4] text-white shadow-sm"` and active tab derived from `isPickerOpen ? "matches" : pathname.startsWith("/events") ? "events" : pathname.startsWith("/stats") ? "stats" : pathname.startsWith("/coach") ? "matches" : "home"` (ensure clicking an already-selected tab like `Home` on `/` or `Matches` on `/coach` still triggers scroll-to-top / opens picker via `onClick` or tab handler).
   - Right (on `/coach` or when `seriesScore` / `showMatchContext` is passed): active match button (`aria-label="Change Match"` showing `currentTeams`) + `series-score` pill, keeping the existing `/coach` ergonomics!

3. **`globals.css`**:
   - Remove `overflow: hidden; height: 100vh; width: 100vw;` from `body` (keep `overflow-x: hidden; min-height: 100vh;`) so `/` and `/events` scroll cleanly while `AppShell` keeps `h-screen w-screen overflow-hidden` for `/coach` and `/stats`.

4. **`layout.tsx`**:
   - Wrap `{children}` in `<MatchCatalogProvider>`.

5. **`AppShell.tsx`**:
   - Replace inline `<header>` and inline `fetchFeaturedSeries` / `<GameSelectionTool>` with `<SiteHeader showMatchControls={!isStats} seriesScore={seriesScore} />`, keeping `subHeader`, `<main>{children}</main>`, and `<AiSidebar />`.

6. **`CoachDashboard.test.tsx`**:
   - Wrap `CoachDashboardPage` renders in `<MatchCatalogProvider>` (or mock/include it) and update header nav assertion from `General Stats` link to the `Stats` tab (`screen.getByRole("tab", { name: "Stats" })`).

- [ ] **Step 4: Run frontend test suite and TypeScript check**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm test -- --watchAll=false
npx tsc --noEmit
```
Expected: All suites PASS and 0 TypeScript errors.

- [ ] **Step 5: Commit**

```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle"
git add frontend/src/components/MatchCatalogProvider.tsx frontend/src/components/SiteHeader.tsx frontend/src/components/SiteHeader.test.tsx frontend/src/app/layout.tsx frontend/src/app/globals.css frontend/src/components/AppShell.tsx frontend/src/components/CoachDashboard.test.tsx
git commit -m "feat: add persistent frosted-glass SiteHeader with Home, Matches, Events, and Stats tabs"
```

---

### Task 4: Events Tournament Explorer (`/events`: Events -> Tournament List with Logos -> Matches in Event)

**Files:**
- Create: `c9-oracle/frontend/src/components/EventsExplorer.tsx`
- Create: `c9-oracle/frontend/src/components/EventsExplorer.test.tsx`
- Create: `c9-oracle/frontend/src/app/events/page.tsx`

**Interfaces:**
- Consumes: `fetchEvents()` (`VctEvent[]`), `useMatchCatalog()` (`series`, `selectMatch`).
- Produces: `/events` route with `<SiteHeader />` (header stays on all pages), Season (`All`, `2026`, `2025`, `2024`, `2023`) & Region (`All`, `Americas`, `EMEA`, `Pacific`, `China`, `International`) filters, Tournament grid with official `logo_url`s (fallback badge on image error/missing), and Event Match List drill-down (with `Back to Tournaments`, `Cloud9 only` toggle, and match click -> `selectMatch` -> `/coach`).

- [ ] **Step 1: Write the failing test in `frontend/src/components/EventsExplorer.test.tsx`**

```tsx
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { EventsExplorer } from "./EventsExplorer";
import { MatchCatalogProvider } from "./MatchCatalogProvider";

const pushMock = jest.fn();
jest.mock("next/navigation", () => ({
  usePathname: () => "/events",
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => new URLSearchParams(),
}));

const EVENTS = [
  {
    event_id: "2501",
    name: "VCT 2025: Americas Stage 2",
    year: 2025,
    region: "Americas",
    stage: "Stage 2",
    status: "completed",
    dates: "Jul 19-Sep 1",
    logo_url: "https://owcdn.net/img/640f5ab71dfbb.png",
  },
  {
    event_id: "2283",
    name: "Valorant Champions 2025",
    year: 2025,
    region: "International",
    stage: "Champions",
    status: "completed",
    dates: "Sep 12-Oct 6",
    logo_url: "https://owcdn.net/img/63067806d167d.png",
  },
];

const MATCHES = [
  {
    series_id: "530911",
    teams: "NRG vs Cloud9",
    team1_name: "NRG",
    team2_name: "Cloud9",
    team1_score: 2,
    team2_score: 1,
    score: "2 - 1",
    winner: "NRG",
    event: "VCT 2025: Americas Stage 2",
    event_id: "2501",
    year: 2025,
    region: "Americas",
    stage: "Stage 2",
    round: "Playoffs - Lower Round 3",
    date: "2025-08-30",
    is_cloud9: true,
  },
];

describe("EventsExplorer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn((url: string | URL | Request) => {
      const s = url.toString();
      if (s.includes("/events")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(EVENTS) } as Response);
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(MATCHES) } as Response);
    }) as jest.Mock;
  });

  it("renders tournament cards with logos and filters by region", async () => {
    render(
      <MatchCatalogProvider>
        <EventsExplorer />
      </MatchCatalogProvider>
    );
    expect(await screen.findByText("VCT 2025: Americas Stage 2")).toBeInTheDocument();
    expect(screen.getByAltText("VCT 2025: Americas Stage 2 logo")).toHaveAttribute(
      "src",
      "https://owcdn.net/img/640f5ab71dfbb.png"
    );

    fireEvent.click(screen.getByRole("button", { name: "International" }));
    expect(screen.queryByText("VCT 2025: Americas Stage 2")).not.toBeInTheDocument();
    expect(screen.getByText("Valorant Champions 2025")).toBeInTheDocument();
  });

  it("opens an event's matches when clicked and allows returning to tournament list", async () => {
    render(
      <MatchCatalogProvider>
        <EventsExplorer />
      </MatchCatalogProvider>
    );
    fireEvent.click(await screen.findByRole("button", { name: /vct 2025: americas stage 2/i }));
    await waitFor(() => expect(screen.getByText("NRG")).toBeInTheDocument());
    expect(screen.getByText("Playoffs - Lower Round 3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /back to tournaments/i }));
    expect(screen.getByText("Valorant Champions 2025")).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm test -- src/components/EventsExplorer.test.tsx --watchAll=false
```
Expected: FAIL because `EventsExplorer` does not exist.

- [ ] **Step 3: Implement `EventsExplorer.tsx` and `src/app/events/page.tsx`**

- `EventsExplorer.tsx`:
  - Uses `.c9-bg-ethereal` backdrop + `<SiteHeader />` at top.
  - Fetches `fetchEvents()` and consumes `series` + `selectMatch` from `useMatchCatalog()`.
  - Supports Season dropdown/pills and Region filter buttons (`All`, `Americas`, `EMEA`, `Pacific`, `China`, `International`), plus search input.
  - Tournament grid: each `.glass-card` displays the tournament's official `logo_url` (with `onError` fallback monogram), name, dates, region/stage badge, status, and match count in that event.
  - Selecting a tournament switches to the event's match view showing the tournament logo + header, `Back to Tournaments` button, `Cloud9 only` toggle, and all matches belonging to that `event_id` (or matching `event_name`). Clicking a match calls `selectMatch(m.series_id)` which navigates to `/coach`.
- `src/app/events/page.tsx`: wraps `<EventsExplorer />` in `<Suspense>` (for `useSearchParams()`).

- [ ] **Step 4: Run tests and TypeScript check**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm test -- src/components/EventsExplorer.test.tsx --watchAll=false
npx tsc --noEmit
```
Expected: PASS and 0 TypeScript errors.

- [ ] **Step 5: Commit**

```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle"
git add frontend/src/components/EventsExplorer.tsx frontend/src/components/EventsExplorer.test.tsx frontend/src/app/events/page.tsx
git commit -m "feat: add /events tournament explorer with official logos and match drill-down"
```

---

### Task 5: Landing Page (`/`) with 3 Alternating Side-by-Side Sections & Real App Screenshots

**Files:**
- Create: `c9-oracle/frontend/src/components/LandingPage.tsx`
- Create: `c9-oracle/frontend/src/components/LandingPage.test.tsx`
- Modify: `c9-oracle/frontend/src/app/page.tsx`
- Create (captured from live app on a Cloud9 winning match):
  - `c9-oracle/frontend/public/screenshots/app-overview.png`
  - `c9-oracle/frontend/public/screenshots/ai-helper.png`
  - `c9-oracle/frontend/public/screenshots/replay-vod.png`

**Interfaces:**
- Consumes: `SiteHeader`, `GlassButton` from `@/components/liquid-glass`, `useMatchCatalog()` (`openPicker`), `gsap` + `ScrollTrigger` (guarded by `prefers-reduced-motion: reduce`).
- Produces: `/` landing page with `#top` anchor, frosted header, Cloud9 ethereal sky-blue & dark replay palette, sales-style concise copy, and 3 alternating side-by-side sections:
  1. **What the App Is** (Explainer Left, Screenshot Right: `/screenshots/app-overview.png`)
  2. **The AI Helper** (Screenshot Left, Explainer Right: `/screenshots/ai-helper.png`)
  3. **2D Replay with VOD Review** (Explainer Left, Screenshot Right: `/screenshots/replay-vod.png`)

- [ ] **Step 1: Write the failing test in `frontend/src/components/LandingPage.test.tsx`**

```tsx
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { LandingPage } from "./LandingPage";
import { MatchCatalogProvider } from "./MatchCatalogProvider";

const pushMock = jest.fn();
jest.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: pushMock }),
}));

describe("LandingPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
    ) as jest.Mock;
  });

  it("renders the persistent header and 3 alternating explainer sections with app screenshots", () => {
    render(
      <MatchCatalogProvider>
        <LandingPage />
      </MatchCatalogProvider>
    );

    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByTestId("section-what-it-is")).toBeInTheDocument();
    expect(screen.getByTestId("section-ai-helper")).toBeInTheDocument();
    expect(screen.getByTestId("section-replay-vod")).toBeInTheDocument();

    const s1 = screen.getByTestId("section-what-it-is");
    const s2 = screen.getByTestId("section-ai-helper");
    const s3 = screen.getByTestId("section-replay-vod");

    // Alternating order: text-first, media-first, text-first
    expect(s1.dataset.layout).toBe("text-left");
    expect(s2.dataset.layout).toBe("media-left");
    expect(s3.dataset.layout).toBe("text-left");

    expect(screen.getByAltText(/cloud9 oracle tactical workspace/i)).toHaveAttribute(
      "src",
      "/screenshots/app-overview.png"
    );
    expect(screen.getByAltText(/wingman ai coach assistant/i)).toHaveAttribute(
      "src",
      "/screenshots/ai-helper.png"
    );
    expect(screen.getByAltText(/2d replay and vod review/i)).toHaveAttribute(
      "src",
      "/screenshots/replay-vod.png"
    );
  });

  it("opens match selector from hero Browse Matches action", () => {
    render(
      <MatchCatalogProvider>
        <LandingPage />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: /browse matches/i }));
    expect(screen.getByRole("dialog", { name: /vct matches/i })).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm test -- src/components/LandingPage.test.tsx --watchAll=false
```
Expected: FAIL because `LandingPage` does not exist.

- [ ] **Step 3: Capture real screenshots of a Cloud9 winning match and implement `LandingPage.tsx` + `src/app/page.tsx`**

1. **Screenshot Capture (requires running servers — ask user before starting servers):**
   - Pick a Cloud9 winning match from the VLR catalog (e.g., `706374` `100 Thieves 0 - 2 Cloud9` or `706370` `Cloud9 2 - 0 KRÜ Esports` or `645491` `MIBR 0 - 2 Cloud9` in VCT 2026 Americas).
   - Once backend (`8000`) and frontend (`3000`) are running (started by user or with user's explicit go-ahead), open `/coach` with that Cloud9 winning match via the `browser` subagent:
     - Capture `frontend/public/screenshots/app-overview.png`: full tactical workspace showing Cloud9 leading/winning on the scoreboard + 2D replay map.
     - Capture `frontend/public/screenshots/ai-helper.png`: Wingman AI Coach sidebar open with a match summary / Point & Ask tactical breakdown on that C9 win.
     - Capture `frontend/public/screenshots/replay-vod.png`: Replay workspace switched to `VOD` mode showing the synced broadcast video + minimap overlay + round scrubber on that C9 win.
2. **`LandingPage.tsx`**:
   - Uses `.c9-bg-ethereal` backdrop with `<SiteHeader />` sticky at top and `<div id="top" />`.
   - Crisp Hero band with `Cloud9Logo`, headline, concise tagline, and `GlassButton` CTAs (`Browse Matches`, `Explore Events`, `Open Workspace`).
   - 3 concise sales-style alternating sections (`data-layout="text-left"` -> `"media-left"` -> `"text-left"`), framed with subtle spatial perspective (`antigravity-design-expert`), frosted glass cards (`.glass-panel-accent`), and GSAP ScrollTrigger staggered entrance (disabled under `prefers-reduced-motion: reduce`).
   - Replace `redirect("/coach")` in `src/app/page.tsx` with `LandingPage`.

- [ ] **Step 4: Run full frontend & backend test suites, `tsc --noEmit`, and `npm run build`**

Run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm test -- --watchAll=false
npx tsc --noEmit
npm run build
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend"
& ".\.venv\Scripts\python.exe" -m pytest -q
```
Expected: All frontend tests, TypeScript check, Next.js build, and backend tests PASS.

- [ ] **Step 5: Commit**

```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle"
git add frontend/src/components/LandingPage.tsx frontend/src/components/LandingPage.test.tsx frontend/src/app/page.tsx frontend/public/screenshots
git commit -m "feat: add Cloud9 Oracle landing page with 3 alternating showcase sections"
```

---

## Self-Review Checklist
1. **Spec coverage:**
   - Landing page at `/` -> Task 5
   - Standard header with frosted glass effects, Home button redirecting to top of page, Matches/Events/Stats tabs -> Task 2 & Task 3
   - Matches opens game selector -> Task 3
   - Events sorts through by tournament (Events -> Tournament list with logos -> Matches in event) -> Task 1 & Task 4
   - Stats takes to current stats page -> Task 3
   - Header stays on all pages -> Task 3, Task 4, Task 5
   - Maintain current colors/solids, 3 alternating side-by-side sections (What the app is, AI helper, Replay with VOD review), sales-style concise copy, actual screenshots of C9 winning -> Task 5
   - `/liquid-glass` and `/antigravity-design-expert` -> Task 2, Task 3, Task 5
2. **Placeholder scan:** No TBDs, TODOs, or missing code/test specifications.
3. **Type consistency:** `VctEvent.logo_url`, `fetchEvents()`, `useMatchCatalog()`, `SiteHeader`, `EventsExplorer`, `LandingPage` match across all tasks.
