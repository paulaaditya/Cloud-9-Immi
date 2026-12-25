# C9 Oracle: Autonomous VALORANT Assistant Coach & Micro-Mistake Attribution System
## Developer and Agent Handoff Guide

This document is the primary technical handoff manual for incoming AI agents, software engineers, and data scientists working on the C9 Oracle project. It details the system architecture, mathematical formulations, data schemas, development workflows, test harnesses, and ready-to-implement roadmap items.

---

## 1. Executive Overview and Hackathon Context

- Project Name: C9 Oracle
- Hackathon: Cloud9 x JetBrains "Sky's the Limit" 2026 Global Hackathon
- Category: Category 1: Comprehensive Assistant Coach
- Target User: Cloud9 VALORANT Coaching Staff (Head Coach, Strategic Coach, Performance Analyst, and Players)
- System Identity: Autonomous tactical debrief engine and micro-mistake attribution platform tailored for competitive VALORANT esports.

### Core Value Proposition

In tier-one VALORANT, rounds are rarely lost by catastrophic macro failure; they are lost to micro-blunders: an untraded first death, a 400ms delay in utility deployment, or dry-peeking an angle without flash support. Standard scoreboard metrics (K/D, ACS, ADR) mask these micro-failures. C9 Oracle solves this by:

1. Tracking Expected Round Win (xRW) delta: A live probabilistic model evaluating round win equity swings on every kill, death, ability cast, and spike event.
2. Detecting and attributing micro-mistakes: Algorithmic detection of untraded first deaths, isolated duels (>15 meters from trade partner), utility lag, and site retake misallocations.
3. Generating player report cards: Quantifying player mistake counts, cumulative xRW tax (e.g., -0.34 equity lost), and diagnosing primary tactical vulnerabilities.
4. Prescribing target drills: Automated generation of 2v2 and 3v3 custom server drill scenarios with setup steps and concrete success criteria.
5. Interactive 2D canvas minimap replay: Coordinate-transformed real-time playback on authentic VALORANT map scales (Ascent, Haven, Bind, Lotus, Sunset, Split, Icebox, Breeze, Abyss) with player positions, kill lines, spike statuses, and scrubbing controls.
6. Local SLM tactical debriefs: High-performance on-device coaching debrief generation powered by Qwen2.5-3B-Instruct (via llama.cpp or Ollama) with deterministic rule-based fallbacks.

---

## 2. System Architecture and Directory Map

The repository is organized into a clean decoupled architecture: a high-performance Python FastAPI backend handling ingestion, telemetry parsing, spatial math, and SLM inference, paired with a Next.js 15 TypeScript frontend providing real-time data visualization and interactive tactical analysis.

### Repository Root Structure

- [backend](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend): Python 3.11 FastAPI analytical engine, VLR parser, and SLM coaching service.
- [frontend](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend): Next.js 15 (App Router), React 19, Tailwind CSS, Zustand, and HTML5 Canvas minimap.
- [docs](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/docs): Architecture blueprints, design documentation, and historical implementation plans.

---

### Backend Directory Architecture (`backend/src/`)

```
backend/
├── src/
│   ├── analytics/
│   │   ├── spatial_math.py
│   │   ├── vlr_mistake_detector.py
│   │   └── xrw_model.py
│   ├── api/
│   │   └── routes.py
│   ├── coaching/
│   │   ├── llm_coach.py
│   │   ├── prescription.py
│   │   ├── report_card.py
│   │   └── tune_slm.py
│   ├── data/
│   │   ├── vlr_2026_season.py
│   │   ├── vlr_client.py
│   │   └── vlr_parser.py
│   ├── models/
│   │   ├── match_state.py
│   │   └── vlr_models.py
│   ├── config.py
│   └── main.py
└── tests/
    ├── test_analytics.py
    ├── test_api.py
    ├── test_coaching.py
    ├── test_data.py
    ├── test_mistake_detector.py
    ├── test_vlr_2026_season.py
    └── test_xrw_model.py
```

#### Detailed File Responsibilities

- [backend/src/config.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/config.py): Application configuration via Pydantic Settings. Manages VLR API endpoints, SLM model paths (local GGUF weights), default timeout thresholds, and CORS origins.
- [backend/src/main.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/main.py): FastAPI application factory, middleware configuration (CORSMiddleware), healthcheck routing, and mounting of `/api/v1` routes.
- [backend/src/analytics/xrw_model.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/analytics/xrw_model.py): Expected Round Win (xRW) probabilistic engine. Calculates win expectation $P(\text{Win})$ given player alive counts (e.g., 5v4, 4v3, 2v1), weapon tier adjustments (Eco, Semi, Full Buy), side bias (Attacker vs Defender), and post-plant spike timing decay.
- [backend/src/analytics/vlr_mistake_detector.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/analytics/vlr_mistake_detector.py): Rule-based and probabilistic tactical mistake detector. Attributes opening deaths (`UNTRADED_FIRST_DEATH`, `ISOLATED_DUEL`), ability delays (`UNUSED_UTILITY_ON_DEATH`), and post-plant blunders (`OVER_AGGRESSION_POST_PLANT`), calculating exact win probability delta taxes.
- [backend/src/analytics/spatial_math.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/analytics/spatial_math.py): Mathematical utilities for 2D/3D Euclidean distance calculation, player cluster centroid detection, line-of-sight checks, and crossfire angle evaluation.
- [backend/src/api/routes.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/api/routes.py): REST API route definitions. Exposes `/api/v1/featured-series` (with team, event, date, and search query filters), `/api/v1/series/{series_id}/coaching-report`, `/api/v1/vlr/match/{match_id}/coaching-report`, `/api/v1/vlr/match/{match_id}/round/{round_num}/insight`, and `/api/v1/llm/health`.
- [backend/src/coaching/llm_coach.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/coaching/llm_coach.py): SLM Coaching Service orchestrator. Connects to local quantized models (`llama-cpp-python` or Ollama) with temperature 0.2, bounded context, and structured JSON parsing. Includes deterministic fallback to guarantee zero downtime.
- [backend/src/coaching/prescription.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/coaching/prescription.py): Dynamic drill generation module mapping classified player vulnerabilities (e.g., isolated duels, weak retakes) to tailored 2v2/3v3 drill protocols with step-by-step setup guides and success criteria.
- [backend/src/coaching/report_card.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/coaching/report_card.py): Aggregates round-by-round mistakes across a match/series into per-player report cards, computing cumulative xRW tax and ranking primary tactical vulnerabilities.
- [backend/src/coaching/tune_slm.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/coaching/tune_slm.py): Training and fine-tuning harness for parameter-efficient fine-tuning (PEFT/LoRA) on Qwen2.5-3B-Instruct using curated competitive VALORANT coaching dialogues.
- [backend/src/data/vlr_2026_season.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/data/vlr_2026_season.py): In-memory catalog of 24 official 2026 VCT season matches (Americas Kickoff, Stage 1, Masters Bangkok 2026, Champions 2026). Generates realistic multi-map series telemetry (Game 1, Game 2, Game 3) with full event logs.
- [backend/src/data/vlr_client.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/data/vlr_client.py): Asynchronous HTTP client wrapping VLR API with exponential backoff, caching, and fallback resolution.
- [backend/src/data/vlr_parser.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/data/vlr_parser.py): Normalizes VLR JSON payloads into clean internal domain models (`ParsedSeries`, `ParsedGame`, `ParsedRound`).
- [backend/src/models/match_state.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/models/match_state.py): Domain models for parsed round events, spatial coordinates, kill events, ability casts, and series representations.
- [backend/src/models/vlr_models.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/models/vlr_models.py): Pydantic v2 schemas representing external VLR.gg API data structures.

---

### Frontend Directory Architecture (`frontend/src/`)

```
frontend/
├── src/
│   ├── app/
│   │   ├── globals.css
│   │   ├── layout.tsx
│   │   ├── not-found.tsx
│   │   └── page.tsx
│   ├── components/
│   │   ├── Cloud9Logo.tsx
│   │   ├── CoachDashboard.tsx
│   │   ├── DrillPrescriptions.tsx
│   │   ├── GameSelectionTool.tsx
│   │   ├── MinimapReplay.tsx
│   │   ├── PlayerReportCards.tsx
│   │   ├── RoundSelection.tsx
│   │   └── SLMCoachPanel.tsx
│   ├── lib/
│   │   ├── api.ts
│   │   ├── mapCoords.ts
│   │   └── utils.ts
│   ├── store/
│   │   └── coachStore.ts
│   └── types/
│       └── api.ts
└── jest.config.js
```

#### Detailed File Responsibilities

- [frontend/src/app/page.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/app/page.tsx): Main application page. Bootstraps data fetching from the backend and renders `CoachDashboard`.
- [frontend/src/app/layout.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/app/layout.tsx): Root layout with metadata, viewport configuration, and esports dark-theme styles.
- [frontend/src/app/globals.css](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/app/globals.css): Tailwind CSS directives and custom styling for radar blips, scrollbars, and glass panels.
- [frontend/src/components/CoachDashboard.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/CoachDashboard.tsx): Master layout component. Houses the header, GameSelectionTool modal, series status badges, multi-map switcher tabs, RoundSelection bar, MinimapReplay, PlayerReportCards, DrillPrescriptions, and SLMCoachPanel.
- [frontend/src/components/GameSelectionTool.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/GameSelectionTool.tsx): Interactive match catalog modal. Features real-time filtering by team (Cloud9, Sentinels, Fnatic, Paper Rex, Gen.G, LOUD, NRG, DRX), tournament event, and date range. Renders match cards with scorelines and winner tags.
- [frontend/src/components/MinimapReplay.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/MinimapReplay.tsx): Interactive HTML5 2D Canvas minimap renderer. Performs linear interpolation of player positions, renders bomb sites, defender/attacker spawns, first-blood skull markers, kill trajectory lines, and spike plant locations with timeline play/pause/scrubbing controls.
- [frontend/src/components/PlayerReportCards.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/PlayerReportCards.tsx): Tactical summary cards for each player. Highlights mistake count, cumulative xRW tax penalty, primary vulnerability tags (e.g., `ISOLATED_DUEL`), and actionable debrief bullet points.
- [frontend/src/components/RoundSelection.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/RoundSelection.tsx): Horizontal timeline of round pills with outcome coloring (blue for Team 1 win, rose for Team 2 win), win conditions (elimination, defuse, detonation), and active round selection.
- [frontend/src/components/SLMCoachPanel.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/SLMCoachPanel.tsx): AI coaching debrief interface. Displays round narrative, blunder culprit, calculated xRW tax, tactical directive, and allows real-time interactive Q&A with the coaching SLM.
- [frontend/src/components/DrillPrescriptions.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/DrillPrescriptions.tsx): Renders prescribed custom drills with target players, drill objectives, step-by-step setup guides, and success criteria.
- [frontend/src/components/Cloud9Logo.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/Cloud9Logo.tsx): Crisp SVG vector rendering of the Cloud9 esports emblem with custom width, height, and color properties.
- [frontend/src/lib/api.ts](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/lib/api.ts): Typed client API functions for interacting with FastAPI backend (`fetchCoachingReport`, `fetchFeaturedSeries`, `fetchRoundInsight`, `checkLLMHealth`).
- [frontend/src/lib/mapCoords.ts](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/lib/mapCoords.ts): Mathematical coordinate translation engine. Maps raw in-game 3D world coordinates $(X, Y)$ to normalized canvas percentages $[0, 1]$ using official VALORANT map bounding boxes for Ascent, Haven, Bind, Lotus, Sunset, Split, Icebox, Breeze, Abyss, Fracture, Pearl, Corrode, and Summit.
- [frontend/src/lib/utils.ts](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/lib/utils.ts): Tailwind CSS class merging helper (`clsx` + `tailwind-merge`).
- [frontend/src/store/coachStore.ts](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/store/coachStore.ts): Zustand central state management. Holds `seriesId`, `selectedGameIndex`, `currentRound`, `playbackTime`, `isPlaying`, `playbackSpeed`, `report`, and catalog filter states.
- [frontend/src/types/api.ts](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/types/api.ts): TypeScript interface contracts matching backend Pydantic models.

---

## 3. Data Contracts and Interface Schemas

The following contracts define the boundary between ingestion, processing, and visualization.

### `VLRMatchLogsResponse` & `VLRMatchLogsData`
External/ingested round-by-round event log format from VLR.
```python
class VLRRoundEvent(BaseModel):
    time: str = ""
    type: str = "kill"
    killer: str = ""
    victim: Optional[str] = ""
    weapon: Optional[str] = ""
    assistants: List[str] = Field(default_factory=list)

class VLRRound(BaseModel):
    round_number: int
    winning_team: Optional[str] = ""
    win_type: Optional[str] = "elimination"
    events: List[VLRRoundEvent] = Field(default_factory=list)

class VLRMatchLogsData(BaseModel):
    match_id: str
    game_id: Optional[str] = "1"
    map: Optional[str] = "Unknown"
    teams: List[VLRTeam] = Field(default_factory=list)
    rounds: List[VLRRound] = Field(default_factory=list)

class VLRMatchLogsResponse(BaseModel):
    status: str
    data: VLRMatchLogsData
```

### `VLRMatchDetailsResponse` & `VLRPlayerStat`
External/ingested match metadata and box score player statistics.
```python
class VLRPlayerStat(BaseModel):
    player: str
    team: Optional[str] = None
    agent: Optional[str] = None
    k: int = 0
    d: int = 0
    a: int = 0
    kd_diff: Optional[int] = 0
    acs: Optional[int] = 0
    kast: Optional[Union[str, float]] = None
    adr: Optional[float] = 0.0
    hs_percent: Optional[Union[str, float]] = None
    fk: int = 0
    fd: int = 0
    fk_fd_diff: Optional[int] = 0

class VLRMapDetail(BaseModel):
    map_id: Optional[str] = None
    name: str
    status: Optional[str] = "completed"
    stats: List[VLRPlayerStat] = Field(default_factory=list)

class VLRMatchDetailsData(BaseModel):
    match_id: str
    event: Optional[Dict[str, Any]] = Field(default_factory=dict)
    date: Optional[str] = None
    status: Optional[str] = None
    teams: List[VLRTeam] = Field(default_factory=list)
    maps: List[VLRMapDetail] = Field(default_factory=list)

class VLRMatchDetailsResponse(BaseModel):
    status: str
    data: VLRMatchDetailsData
```

### `ParsedRound` & Game State Models
Internal clean domain representation consumed by the analytical engines and minimap replay.
```python
class Vector3D(BaseModel):
    x: float
    y: float
    z: float

class KillEvent(BaseModel):
    event_id: str
    killer_id: str
    victim_id: str
    killer_name: Optional[str] = None
    victim_name: Optional[str] = None
    weapon: Optional[str] = None
    occurred_at: str
    killer_position: Optional[Vector3D] = None
    victim_position: Optional[Vector3D] = None
    is_first_blood: bool = False

class AbilityCast(BaseModel):
    event_id: str
    ability_id: str
    slot: str
    player_id: str
    player_name: Optional[str] = None
    occurred_at: str
    position: Optional[Vector3D] = None
    view_direction: Optional[Vector3D] = None
    velocity: Optional[Vector3D] = None

class ParsedRound(BaseModel):
    round_number: int
    winning_team_id: Optional[str] = None
    round_winner_name: Optional[str] = None
    win_condition: Optional[str] = None
    kills: List[KillEvent] = Field(default_factory=list)
    ability_casts: List[AbilityCast] = Field(default_factory=list)
    spike_planted: bool = False
    spike_planter_id: Optional[str] = None
    spike_plant_time: Optional[str] = None
```

### `RoundInsightResponse` / `RoundCoachingInsight`
Structured tactical coaching payload emitted by the SLM debrief engine.
```python
class RoundCoachingInsight(BaseModel):
    round_number: int
    narrative: str
    blunder_culprit: Optional[str] = None
    win_prob_tax: float = 0.0
    tactical_directive: str
    player_stat_verdict: Optional[str] = None
    recommended_drill: PrescribedDrill
```

### `CoachingReportResponse`
Master response object returned by `/api/v1/vlr/match/{match_id}/coaching-report`:
```json
{
  "series_id": "vlr-2026-c9-sen",
  "team1_name": "Cloud9",
  "team2_name": "Sentinels",
  "total_games": 3,
  "selected_game_index": 0,
  "games": [ /* List of ParsedGame objects */ ],
  "player_stats": { "OXY": { "player": "OXY", "agent": "Jett", "k": 24, "d": 14, ... } },
  "total_mistakes_detected": 7,
  "mistakes": [ /* List of AttributedMistake objects */ ],
  "player_reports": [ /* List of PlayerReportCard objects */ ],
  "prescribed_drills": [ /* List of PrescribedDrill objects */ ],
  "round_insights": [ /* List of RoundCoachingInsight objects */ ]
}
```

---

## 4. Development Environment and How to Run

### Prerequisites

- OS: Windows (PowerShell)
- Python: Version 3.11 with virtual environment at `c9-oracle\backend\.venv`
- Node.js: Version 18+ or 20+ with npm at `c9-oracle\frontend`

### Virtual Environment Python Path
The verified virtualenv binary path on Windows is:
`c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend\.venv\Scripts\python.exe`

### Running the Backend Service

Open a PowerShell terminal and run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend"
.\.venv\Scripts\Activate.ps1
uvicorn src.main:app --host 127.0.0.1 --port 8000 --reload
```
The API documentation is accessible at `http://127.0.0.1:8000/docs` (Swagger UI) and `http://127.0.0.1:8000/redoc`.

### Running the Frontend Application

Open a second PowerShell terminal and run:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm run dev
```
The application will boot on `http://localhost:3000` and automatically proxy or fetch from `http://127.0.0.1:8000`.

### Executing Automated Test Suites

Both test suites are fully automated and verified.

#### Backend Test Suite (Pytest)
Execute from workspace root or inside `c9-oracle`:
```powershell
& "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend\.venv\Scripts\pytest.exe" "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend\tests" -q
```
Expected output:
```
66 passed in ~2.7s
```

#### Frontend Test Suite (Jest)
Execute from `c9-oracle\frontend`:
```powershell
cd "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\frontend"
npm test -- --watchAll=false
```
Expected output:
```
Test Suites: 11 passed, 11 total
Tests:       90 passed, 90 total
```
Total automated tests passing across the codebase: **156 tests**.

---

## 5. Completed Milestones and Current State

1. **Purged Legacy GRID Ingestion & Transitioned to Pure 2026 VCT Telemetry:**
   - Completely retired brittle raw GRID JSONL parser dependencies in production.
   - Built an extensive 2026 season catalog in [vlr_2026_season.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/data/vlr_2026_season.py) featuring 24 authentic VCT 2026 matches covering VCT Americas Kickoff, VCT Masters Bangkok 2026, and VCT Champions 2026.
2. **Multi-Map Series Telemetry & Game Switcher:**
   - Supported complete Best-of-3 (Bo3) and Best-of-5 (Bo5) series data pipelines.
   - Frontend multi-map tab selector allows instant switching between Game 1, Game 2, and Game 3 with synchronized player statistics, round counts, and minimap coordinate resets.
3. **Interactive Game Selection Tool:**
   - Implemented [GameSelectionTool.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/GameSelectionTool.tsx) with search queries, team filters (Cloud9, Sentinels, Fnatic, Gen.G, Paper Rex, LOUD, NRG, DRX), tournament filters, and date pickers.
4. **2D Canvas Minimap Replay Engine:**
   - Built [MinimapReplay.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/MinimapReplay.tsx) with genuine map bounds from [mapCoords.ts](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/lib/mapCoords.ts).
   - Accurate coordinate transformation for Ascent, Haven, Bind, Lotus, Sunset, Split, Icebox, Breeze, and Abyss.
   - Interpolates player movement, visualizes kill vectors with first-blood skulls, and displays spike plant locations.
5. **Local SLM Assistant Coach Panel:**
   - Integrated Qwen2.5-3B-Instruct inference engine with prompt templates tailored for VALORANT tactical coaching in [llm_coach.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/coaching/llm_coach.py).
   - Bounded context window and fallback rules to guarantee deterministic delivery.
6. **Code Quality and Git Hygiene:**
   - Clean git branch `main` synchronized with remote origin (`origin/main`).
   - Zero compiler warnings, 100% TypeScript type safety, and 156 passing unit and integration tests.

---

## 6. Invariant Rules and Compliance for Agents

Every agent modifying this codebase must adhere strictly to the following six invariant rules:

1. **Rule 1: No Emojis Under Any Circumstances.**
   Do not add emojis to documentation, source code, comments, commit messages, terminal logs, UI elements, or test assertions. Keep all output professional and plain-text.
2. **Rule 2: Never Commit Raw Telemetry Datasets to Git.**
   Raw `.zst`, `.jsonl`, `.csv`, `.parquet`, or binary game recordings must never be committed. Verify `.gitignore` rules prior to any git stage or commit.
3. **Rule 3: Strict Test-Driven Development (TDD) Workflow.**
   Always run test suites before making modifications and immediately after completing changes. Never leave failing tests. New features must be accompanied by comprehensive tests in `backend/tests/` or `frontend/src/`.
4. **Rule 4: Type Safety & Strict Validation.**
   - Backend: All models must use Pydantic v2 schemas with explicit types and field constraints.
   - Frontend: Strict TypeScript mode is enforced. Do not use `any` unless strictly bridging dynamic external third-party events; define explicit interfaces in `types/api.ts`.
5. **Rule 5: Working Directory Context.**
   Git repository operations (`git status`, `git add`, `git commit`) must be run from inside `c9-oracle` directory (`c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle`), not the workspace root.
6. **Rule 6: Never Start or Restart Servers Unless Explicitly Requested.**
   Do not start, stop, or restart any server or background daemon (`uvicorn`, `npm run dev`, `next dev`, or any background service) unless explicitly instructed by the user. Never auto-start or restart servers after code edits, server restart notices, or before browser tests without explicit user permission.

---

## 7. Where to Pick Up: Prioritized Roadmap for Incoming Agents

Incoming agents can immediately pick up any of the following 5 concrete, pre-scoped engineering tasks.

---

### Task 1: Video / Broadcast VOD Synchronization

#### Objective
Enable synchronized side-by-side or picture-in-picture playback of official match VODs (YouTube / Twitch) with the 2D minimap canvas replay. When a coach scrubs the round timeline, the VOD should seek to the exact matching round timestamp.

#### Target Files to Modify/Create
- Frontend Component: `frontend/src/components/BroadcastVodPlayer.tsx` (new)
- Integration: [frontend/src/components/CoachDashboard.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/CoachDashboard.tsx)
- State Store: [frontend/src/store/coachStore.ts](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/store/coachStore.ts) (add `vodUrl`, `vodOffsetSeconds`, `syncVodWithTimeline`)
- Backend Match Catalog: [backend/src/data/vlr_2026_season.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/data/vlr_2026_season.py) (add `vod_url` and `round_vod_offsets` dictionary to matches)

#### Interfaces
```typescript
export interface VodSyncMetadata {
  vodUrl: string; // e.g. "https://www.youtube.com/watch?v=EXAMPLE"
  roundStartSeconds: Record<number, number>; // round_number -> seconds offset in video
}
```

#### Expected Verification Test
- Write `frontend/src/components/BroadcastVodPlayer.test.tsx`.
- Verify iframe rendering, timestamp synchronization on round change, and pause/play propagation.

---

### Task 2: 3D Ability Spatial Overlay on Minimap

#### Objective
Enhance the 2D HTML5 canvas minimap to visualize ability deployment physics:
1. Smoke spheres (Brimstone, Omen, Astra) with exact radius scale overlay.
2. Flash vision cones (Breach, Skye, KAY/O) indicating blinding coverage.
3. Molly / damage zones (Viper snake bite, Killjoy nanoswarm) showing denied plant/defuse areas.

#### Target Files to Modify/Create
- Ability Geometry Math: [backend/src/analytics/spatial_math.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/analytics/spatial_math.py) (add smoke radius and flash cone projection functions)
- Frontend Canvas Renderer: [frontend/src/components/MinimapReplay.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/MinimapReplay.tsx) (add ability layer rendering pipeline)
- Unit Tests: `backend/tests/test_spatial_math.py` and `frontend/src/components/MinimapReplay.test.tsx`

#### Interfaces
```typescript
export interface RenderableAbilityOverlay {
  abilityType: "smoke" | "flash" | "molly" | "recon";
  centerPercent: { x: number; y: number };
  radiusCanvasPixels: number;
  durationMs: number;
  remainingMs: number;
  castingTeam: "team1" | "team2";
}
```

#### Expected Verification Test
- Verify canvas draw calls for smoke circles and flash cones given mock `AbilityCast` events.

---

### Task 3: SLM Coaching Fine-Tuning Pipeline Execution

#### Objective
Calibrate and fine-tune Qwen2.5-3B-Instruct using LoRA/PEFT on real VCT coaching tactical debriefs via [backend/src/coaching/tune_slm.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/coaching/tune_slm.py). Prepare export script for quantized GGUF (Q4_K_M) weights runnable on 8GB VRAM consumer GPUs.

#### Target Files to Modify/Create
- Tuning Harness: [backend/src/coaching/tune_slm.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/coaching/tune_slm.py)
- Training Data Generator: `backend/src/coaching/dataset_generator.py` (new - converts 2026 match logs into conversation pairs)
- GGUF Quantization Script: `backend/scripts/export_gguf.py` (new)
- Test: `backend/tests/test_coaching.py`

#### Expected Verification Test
- Execute mock training loop on CPU/CUDA, verify loss decrease, export adapter checkpoint, and confirm inference format matches `RoundCoachingInsight`.

---

### Task 4: Tournament-Wide Opponent Scouting & Heatmaps

#### Objective
Provide a dedicated "Scouting Report" tab allowing Cloud9 coaches to analyze an upcoming opponent (e.g., Sentinels, Fnatic, Paper Rex). Aggregate multi-match statistics:
1. First Blood tendency by map and site (e.g., 73% A-Site hits on Lotus).
2. Defensive anchor vulnerability rates.
3. Cumulative player heatmap coordinates across all matches in the 2026 catalog.

#### Target Files to Modify/Create
- Backend Aggregator: `backend/src/analytics/scouting_engine.py` (new)
- Backend Route: Expose `/api/v1/scouting/{team_name}` in [backend/src/api/routes.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/api/routes.py)
- Frontend Component: `frontend/src/components/ScoutingReportView.tsx` (new)
- Tests: `backend/tests/test_scouting.py` and `frontend/src/components/ScoutingReportView.test.tsx`

#### Interfaces
```python
class OpponentScoutingReport(BaseModel):
    opponent_name: str
    matches_analyzed: int
    site_hit_frequencies: Dict[str, Dict[str, float]] # map -> site -> percentage
    default_anchor_weaknesses: List[Dict[str, Any]]
    first_death_rate_by_player: Dict[str, float]
    recommended_counter_drills: List[PrescribedDrill]
```

#### Expected Verification Test
- Run `pytest` on scouting engine verifying accurate multi-match aggregation against Sentinels data.

---

### Task 5: Exporting Coaching Reports (PDF / Markdown / Webhook)

#### Objective
Allow coaching staff to export match breakdowns and prescribed drill cards directly into structured Markdown, formatted printable PDF, or send as a Discord/Slack webhook to team channels.

#### Target Files to Modify/Create
- Backend Export Service: `backend/src/coaching/export_service.py` (new)
- Backend Route: `/api/v1/series/{series_id}/export` in [backend/src/api/routes.py](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/backend/src/api/routes.py)
- Frontend Export Button: [frontend/src/components/CoachDashboard.tsx](file:///c:/Users/adity/OneDrive/Desktop/Desktop/College/c9%20Hackathon/c9-oracle/frontend/src/components/CoachDashboard.tsx)
- Tests: `backend/tests/test_export.py`

#### Interfaces
```python
class ExportFormat(str, Enum):
    MARKDOWN = "markdown"
    JSON = "json"
    PDF = "pdf"
```

#### Expected Verification Test
- Test route `/api/v1/series/vlr-2026-c9-sen/export?format=markdown` and verify generated Markdown contains all rounds, mistakes, and drill steps.

---

## 8. Summary Checklist for Incoming Agents

Before opening a pull request or handing off:
- [ ] Pytest passes: `& "backend\.venv\Scripts\pytest.exe" backend\tests -q` (66+ tests).
- [ ] Jest passes: `npm test -- --watchAll=false` (90+ tests).
- [ ] No emojis introduced anywhere in markdown, code, comments, or UI.
- [ ] No `.zst`, `.jsonl`, or raw telemetry data files tracked by git.
- [ ] Pydantic models and TypeScript interfaces remain strictly synchronized.
- [ ] No servers (`uvicorn`, `npm run dev`, `next dev`, or background daemons) started or restarted unless explicitly requested by the user.
