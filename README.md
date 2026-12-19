# Exam Planner for LearnHarness — FSRS-6 Exam Countdown, Interleaved Mock Exams & Focus Tracker

> **Turn LearnHarness into a local-first exam command center** with two-layer FSRS-6 exam-day retrievability (`R_exam`), interleaved course-wide mock exams, a live 90px focus & pace momentum ring, 3-second study clip capture, an AI roadmap strategist, and 5 native AI tutor tools.

![Version](https://img.shields.io/badge/version-v4.11.0-2563eb)
![Tests](https://img.shields.io/badge/tests-543%20passing-16a34a)
![Runtime Dependencies](https://img.shields.io/badge/runtime%20deps-0-0d9488)
![LearnHarness](https://img.shields.io/badge/LearnHarness-v0.7.0%2B%20%7C%20v0.8.0%2B%20%7C%20v0.9.2%2B-6366f1)
![License](https://img.shields.io/badge/license-MPL--2.0-f59e0b)

> [!NOTE]
> **Language notice:** UI labels and AI tutor prompt strings currently ship in **Hungarian** by default. You can localize the plugin to English (or any other language) in a single pass by asking any coding agent to translate the UI/prompt strings in `src/` and running `npm run build`.

---

## Why Exam Planner?

LearnHarness stores learned propositions inside a single core Knowledge Graph, which is ideal for concept mastery but leaves a gap when preparing for real, high-stakes exam calendars: overlapping exam dates, untouched syllabus topics competing with spaced-repetition reviews, past-exam question banks, cross-topic mock exams, and daily pacing visibility.

**Exam Planner** bridges that gap as an **update-safe community plugin layer**. It keeps courses, exam countdowns, syllabi, question banks, indexed sources, study clips, and focus telemetry inside its own atomic plugin data directory — without mutating host internals — while injecting grounded context and approval-gated tools directly into LearnHarness's native `prober`, `teacher`, and `practice` agents.

---

## At a Glance

| Feature | Learning Science Principle | What It Does |
| :--- | :--- | :--- |
| **Today Hub, `R_exam` Triage & Cold Exam Check** | FSRS-6 Memory Modeling + Retrieval Gating | Projects retention (default `0.87` target) to each course's exam date, enforces Cold Exam Check readiness gating with a separate daily Cold Check cap, and balances urgent recalls against untouched topics with 1-click Sprint Mode. |
| **Live Focus & Pace Momentum Ring** | Attention Protection + Immediate Feedback | Combines a 90px daily pace ring with a 4/8/15/30-minute deep-focus milestone ladder and tab-switch tracking. |
| **Course-Wide Mock Exam Studio** | Interleaved Practice + Retrieval Testing | Launches multi-topic mock exams (`learner` or `strict` mode) with blind Mistracker mistake re-testing and FSRS-safe session linking. |
| **Study Clips & Pre-Exam Flipbook** | Elaborative Encoding + Rapid Review | Captures chat text, tables, math, Mermaid diagrams, and images in 3 seconds into course-organized keyboard-navigable review decks. |
| **AI Strategist & Roadmap Timeline** | Metacognitive Planning + Time-Boxed Pacing | Distributes multi-exam workloads with an interactive What-If daily minutes slider, live ETA preview, and approval-gated AI strategy overlays. |
| **Unified FSRS Card Load, Flashcards Freeze & Wobble Loop** | Cross-Modal Spaced Repetition + Error Routing | Read-only FSRS-6 sync across Flashcards and Image Occlusion with Tier 0 topic binding, wobbling-card tracking, and 1-click Freeze-to-Flashcards vs Targeted Practice routing. |
| **ExamBundle (`.zip`), Question Bank & Verified Sources** | Transfer-Appropriate Processing + Grounding | Atomic `.zip` course sharing/backup, past-exam rotation with TF-IDF concept ranking, verified PDF/Markdown citations with anti-placebo checks, searchable lazy Vision cache, and optional invisible course-level strict grounding. |
| **5 Native LearnHarness Agent Tools** | Scaffolded Tutoring + Human-in-the-Loop | Grounds `prober`, `teacher`, and `practice` sessions with 1-round `sourceId` anchors, adaptive `read_section` pagination, automatic course-folder chat placement (`v0.9.2+`), inline approval cards, and `amend_conclude` fidelity. |

---

## Architecture

```mermaid
flowchart LR
    UI["Plugin UI (Today Hub, Roadmap, Mock Studio, Flipbook, 90px Momentum Ring)"]
    Backend["Atomic Plugin Backend (ExamPlannerStore, MomentumEngine, BundleService)"]
    Storage["Local Plugin Data Directory (JSON + .bak Recovery, Indexed Sources, Clips)"]
    Host["LearnHarness Host (prober, teacher, practice Agents + amend_conclude)"]
    Tools["5 Native Agent Tools (get_context, sample_questions, search_source, read_section, propose_progress)"]
    Ext["Read-Only External Sync (Flashcards, Image Occlusion, Mistracker, Learning Paths)"]

    UI <--> Backend
    Backend <--> Storage
    Ext --> Backend
    Backend <--> Tools
    Tools <--> Host
```

---

## Key Capabilities in v4.11.0

### 1. Today Hub, FSRS-6 Exam-Day Retrievability (`R_exam`), Cold Exam Check Gate & Depth Guards
- **Exam-day retrievability (`R_exam`) & `0.87` default retention**: Schedules topic practice with a two-layer FSRS-6 memory model targeting `0.87` default exam-day retention (preserving existing custom retention settings) rather than generic fixed intervals.
- **Cold Exam Check readiness gate & separate daily cap**: Launches 1-topic Cold Check practice sessions (stripping Sprint mode and never sending `skipProbing`), enforces server-side confidence clamps (Teach `<= 6`, Cold Check `< 6h` `<= 6`, `>= 6h` unlocks `7-8`, yellow stays `understood` `6/10`, red forces `needs_review <= 5`), caps cold-check-only FSRS intervals to `<= 3` days, and budgets Cold Checks separately (`dailyColdCheckCap = 4`, `COLD_CHECK_UNIT_TEU = 0.15`).
- **Optional mandatory minimum vs deepening extras**: Supports per-topic minimum/deepening notes with prioritized `minimum -> notes -> extras` formatting inside the `8,000`-character prompt budget, defers extras during core/teach sessions, enforces a server clamp (`<= 5`) when `mandatoryMinimumVerified` is `false`, tracks the `deepeningDeferred` lifecycle (auto-clearing at `>= 8`), and preserves depth fields across JSON v2 backups and `.zip` ExamBundles.
- **Anti-starvation pacing & 1-click Sprint Mode**: Balances overdue recall sessions against untouched syllabus topics while filtering expired exams (`daysUntilExam < 0`), pairs calibrated `1-10` readiness scores with evidence badges, and toggles any course between `normal` and `sprint` pacing right from Today rows with strict isolation of `learningPace` from Practice, Prober, and Course Mock contexts.

### 2. Live Focus & Pace Momentum Ring
- **Co-hero left-sidebar widget**: Pairs a crisp `90px` zero-SVG luminous daily pace ring with a 5-tier Focus Block ladder and 4 progressive deep-focus milestone diamonds at **4, 8, 15, and 30 minutes** of uninterrupted work.
- **Tab-switch & away tracking**: Records genuine away intervals (`record-away`), handles idle gaps cleanly, and keeps the live focus clock ticking continuously — including while the AI streams — while freezing on pause or tab switch.
- **Fair daily pace & controls**: Credits progress across **Practice**, **Flashcards**, and **Image Occlusion** against a winnable exam-crunch baseline, with 1-click stealth collapse, explicit daily reset (`resetAtMs`), and optional synthesized or custom local tier-up audio cues (`<plugin-data-dir>/sounds/<cue>.mp3|wav|ogg`, max `512 KB`, cues: `very_behind`, `normal`, `accelerated`, `ultra`, `godlike`, `overcharge`).

### 3. Interleaved Course-Wide Mock Exam Studio
- **Multi-topic interleaved simulations**: Assemble cross-topic mock exams from any subset of a course's syllabus using quick presets (`weak_and_mistakes`, `all_studied`, `all_course`), per-topic checkboxes, and configurable length (`5`, `8`, or `12` questions) with a live deduplicated preview before launch.
- **`learner` and `strict` modes**: Switch between guided `learner` tutoring feedback and `strict` exam-simulation grading, backed by FSRS-safe session linking that tracks mock performance without distorting per-topic review intervals.
- **Sanitized Mistracker blind re-testing & cross-session recurrence**: Reads active or 14-day mistakes (`active_14d`, `active_only`, `off`) from Mistracker, tracks cross-session mistake recurrence across linked sessions, strips answers into token-budgeted `<saved_mistakes>` blocks, and injects them into 1-topic Practice, Course Mock Practice, and `exam_planner_get_context` for genuine blind re-testing.

### 4. Study Clips & Pre-Exam Flipbook
- **3-second capture from chat**: Save high-yield takeaways from any LearnHarness conversation via text-selection capture or a delegated hover bookmark button on images and Mermaid diagrams — preserving Markdown, GFM tables (including partial row selections with automatic header recovery), KaTeX math, Mermaid diagrams, and rasterized images, plus direct clipboard image paste.
- **Course-organized Flipbook deck**: Review saved clips topic-by-topic with keyboard navigation (`ArrowLeft` / `ArrowRight`), instant diacritic-insensitive search, weak-topic indicators, cross-course/topic reorganization, and 1-click jump back to the original chat message.

### 5. AI Strategist & Interactive Roadmap Timeline
- **Multi-exam GPS timeline**: Distributes daily topic quotas across overlapping exam dates using adaptive buffer days and per-course `minutesPerTEU` pace calibration.
- **Interactive What-If daily minutes slider**: Drag the persistent daily budget slider (up to `8h / 480 min` per day) to simulate schedule changes and inspect live ETA shifts on the SVG timeline without losing slider focus.
- **AI Strategist with 2-second verdict preview**: Generates structured effort-weight and priority strategy overlays and presents a scannable preview card (`Apply` / `Dismiss`) so you can verify the projected ETA impact before committing changes.

### 6. Unified FSRS Daily Card Load, Flashcards Freeze Bridge & Topic-Wobble Loop
- **Read-only cross-plugin FSRS-6 sync & Tier 0 binding**: Reads due counts, card health, and wobbling-card counters directly from LearnHarness **Flashcards** and **Image Occlusion** stores (matching host `isDue()` semantics) with deterministic Tier 0 topic binding (`freezeMeta.topicId`, `deck.meta.topicId`, `courseId`) and zero mutation of external plugin stores.
- **Flashcards Freeze bridge & 3-way tool-card routing**: Detects Flashcards plugin availability and surfaces 1-click **Freeze to Flashcards** directly on progress proposal cards for recall gaps, hides Freeze cleanly when Flashcards is unavailable, and routes `structural_error` gaps to **Targeted Practice** instead.
- **Expired-exam filtering & per-course breakdown**: Automatically excludes decks tied to expired exams from daily due totals and displays per-course card-load breakdowns alongside topic-level card health and batch asset handoff metadata.

### 7. Portable ExamBundle (`.zip`), Question Bank, Verified Sources & Lazy Vision Cache
- **Portable ExamBundle (`.zip`)**: Export and import complete courses — including syllabi, question banks, indexed sources, and optional `strictGrounding` settings — via chunked, pre-validated atomic `.zip` transfers (`merge` or `replace` mode) with zip-bomb guards and safe merge preservation.
- **Real Exam Question Bank**: Ingest past exams (`.pdf`, `.md`, `.txt`) via LearnHarness document conversion or zero-AI line-by-line bulk paste with an editable preview table, course-level TF-IDF top-tested concept ranking, and LRU/stratified question rotation.
- **Verified PDF/Markdown inline citations with anti-placebo guards**: Deterministically verifies inline citations against indexed PDFs and both paginated and unpaginated Markdown sources with 1-click page preview popovers. Reserves green `verified` chips strictly for verified multi-word quotes, styles quote-free or single-word references in a neutral `info` tone (`page_verified`), and enforces exact digit-sequence multiset/boundary parity (`/\d+/g`) so mismatched numbers never false-pass.
- **Searchable lazy Vision→Markdown cache & figure manifest**: Transcribes scanned or image-only PDF pages on demand into a local `.vision.json` cache with structured figure manifests (`UNLABELED_FIGURE` anti-hallucination guard). `exam_planner_search_source` searches Vision-cached pages alongside `.index.md` via a bounded 32-entry LRU cache with immediate `mtime` invalidation and zero overhead on PDFs without Vision cache.
- **Direct 1-round `sourceId` anchors & optional invisible strict grounding**: Launch prompts preserve `(#sourceId)` directly inside compact source anchors for single-round `exam_planner_read_section` reads, and an optional per-course `strictGrounding` checkbox injects bounded (`<= 1,600` chars) per-turn source references into `exam_planner_read_section` exclusively for bound chats with sources — adding zero chat UI clutter and zero bytes to non-strict chats.

### 8. Native LearnHarness Agent Tools & `amend_conclude` Support

All tools are registered per turn only when the planner has active courses or synced learning paths (zero tool overhead when empty):

| Tool Name | Scoped Agents | Purpose |
| :--- | :--- | :--- |
| `exam_planner_get_context` | `prober`, `teacher`, `practice` | Supplies active course, exam countdown, syllabus, confidence, and budgeted `<saved_mistakes>` context. |
| `exam_planner_propose_progress` | `teacher`, `practice` | Proposes calibrated `1-10` confidence and status updates via reload-safe inline approval cards. |
| `exam_planner_sample_questions` | `practice`, `teacher` | Rotates real exam questions with deduplicated LRU usage tracking and visual `showImageUri` support. |
| `exam_planner_search_source` | `prober`, `teacher`, `practice` | Searches indexed canonical course sources (including Vision-cached PDF pages) and returns concise chapter/page snippets. |
| `exam_planner_read_section` | `prober`, `teacher`, `practice` | Reads a targeted heading or page range (`pageStart..pageEnd`) with adaptive pagination (`12k`/`16k`/`20k` chars, UTF-16-safe `offsetChars`), figure manifests, and page-quality warnings. |

- **`amend_conclude` fidelity**: When a LearnHarness practice verdict is amended via `amend_conclude`, Exam Planner folds the corrected outcome cleanly into practice digests, readiness projections, and daily momentum pace without double-counting.
- **Automatic course-folder chat placement (`v0.9.2+`)**: Feature-detects LearnHarness `0.9.2+` folder placement across all session launchers so new study, practice, cold-check, and mock chats are organized under their course folder while degrading cleanly on older hosts.

---

## 30-Second Quick Start

Requires **Node.js 22+** and **LearnHarness `v0.7.0+`** (tested with `v0.7.0+` / `v0.8.0+` / `v0.9.2+`).

```bash
# 1. Clone and install dev dependencies (TypeScript + esbuild + tsx)
git clone https://github.com/yepyhun/learnharness-exam-planner.git
cd learnharness-exam-planner
npm install

# 2. Build the zero-dependency dist/ bundle
npm run build

# 3. Install into your LearnHarness plugins directory (preserves existing data/)
node scripts/install-plugin-local.mjs "<path-to-learnharness-plugins-directory>"

# 4. Verify with typecheck and the full automated test suite
npm run typecheck
npm test
```

> [!TIP]
> On Windows, the default LearnHarness plugins directory is `%APPDATA%\LearnHarness\data\plugins`. The installer copies `dist/` into `...\exam-planner\dist\` atomically without touching your existing `data/` folder. Restart or reload LearnHarness and enable **Exam Planner** in Plugins.

---

## Engineering Guarantees

- **Local-first & zero telemetry**: All state, clips, question banks, sources, and focus telemetry stay on your machine inside the plugin data directory. No analytics, no cloud sync, no external API calls.
- **Zero external runtime dependencies**: `"dependencies": {}` in `package.json`, enforced at build time by `scripts/build.mjs` and verified by static security checks (`dist/main.js` contains `0` `node:*` imports; `dist/backend.cjs` contains `0` `fetch(` calls).
- **Atomic, crash-resilient persistence**: Serialized store transactions, atomic temp-file writes with Windows `EPERM`/`EBUSY` retry handling, `.bak` recovery, and stale temp-file sweeps.
- **543 automated tests**: `543` passing tests across `46` test files (`0` failures) covering FSRS-6 scheduling, Cold Exam Check gating, Flashcards Freeze & wobble feedback, minimum/deepening depth guards, verified PDF/Markdown citations & anti-placebo checks, searchable Vision cache, adaptive `read_section` pagination, optional strict-grounding isolation, transactional storage, `.zip` bundle safety, study clips, momentum state transitions, agent tool scoping, and host compatibility.
- **FSRS-6 attribution**: Portions of `src/fsrs-practice.ts` are adapted from [`ts-fsrs@5.2.3`](https://github.com/open-spaced-repetition/ts-fsrs) (MIT License, see `FSRS-LICENSE.txt`).

---

## LearnHarness Community Plugin Suite

| Plugin | What It Does |
| :--- | :--- |
| **Exam Planner** *(this repo)* | Adaptive FSRS-6 multi-exam planner, interleaved mock exam studio, live focus ring, study clips flipbook & AI strategist |
| [Hover Glossary](https://github.com/yepyhun/learnharness-hover-glossary) | Language-agnostic inline concept highlights, hover definitions, detail drawers & side-chat jump |
| [Image Occlusion](https://github.com/yepyhun/learnharness-image-occlusion) | FSRS-6 SVG image occlusion decks for diagrams, anatomy & visual recall |
| [Math Verifier](https://github.com/yepyhun/learnharness-math-verifier) | Zero-dependency pure AST math & physics verifier with 9D SI/angle unit conversion & CODATA 2022 constants |

---

## License

- **Plugin source code**: [MPL-2.0](LICENSE)
- **FSRS-6 algorithm attribution**: MIT (`FSRS-LICENSE.txt`)
