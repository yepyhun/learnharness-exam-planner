# Exam Planner v4.5.0 — LearnHarness Community Plugin

Adaptive multi-exam planner, FSRS-6 practice triage engine, course-wide mock exam studio, and native AI agent integration for LearnHarness `v0.7.0+` with zero external runtime dependencies.

> [!IMPORTANT]
> **Language notice:** The plugin's UI labels and agent instructions are currently written in **Hungarian** by default. If you want to use it in English (or another language), ask your coding agent to translate the UI/prompt strings in `src/` and rebuild with `npm run build` before installing.

## What's Inside (v4.5.0)

### 1. Today Hub & FSRS-6 Smart Practice Triage
- **Exam-day retrievability (`R_exam`)**: Schedules topic practice with a two-layer FSRS-6 memory model that projects retention directly to each course's exam date instead of generic fixed intervals.
- **Anti-starvation new-material pacing**: Balances urgent recall reviews against untouched syllabus topics so new topics are never starved right before an exam.
- **Calibrated `1–10` confidence scale**: Every topic carries a labeled `1–10` readiness score (with lossless `v1 -> v2` migration from legacy 1–5 ratings) that feeds triage priority, progress tracking, and agent context.

### 2. Configurable Course-Wide Mock Exam Studio
- **Multi-topic interleaved mock exams**: Build realistic cross-topic exam simulations across any subset of a course's syllabus.
- **Presets, per-topic selection & strictness controls**: Choose quick presets or toggle individual topics, configure exam length and grading strictness, and inspect a live deduplicated question/topic preview before launching.
- **FSRS-safe session linking**: Course-wide mock sessions link back cleanly to the planner without distorting per-topic FSRS review intervals.

### 3. Sanitized & Budgeted Mistracker Integration
- **Blind re-testing of saved mistakes**: Reads weak spots and past errors from Mistracker, sanitizes and token-budgets them into `<saved_mistakes>` blocks, and feeds them into **1-topic Practice**, **Course Mock Practice**, and `exam_planner_get_context` so agents re-test weak areas without giving away answers.

### 4. Real Exam Question Bank & Indexed Course Sources
- **PDF & Markdown ingestion**: Import past exams, syllabi, and study guides (`.pdf`, `.md`, `.txt`) via LearnHarness document conversion or zero-AI line-by-line bulk paste, with an editable preview table before saving.
- **Indexed source & question retrieval**: Agents can search indexed course notes (`exam_planner_search_source`) and sample real exam questions (`exam_planner_sample_questions`) with deduplicated usage tracking and `showImageUri` support for visual questions.

### 5. Per-Turn Native Agent Tools
- **`exam_planner_get_context`**: Gives `prober`, `teacher`, and `practice` agents structured course, topic, syllabus, confidence, and budgeted `<saved_mistakes>` context (zero tools registered when the planner is empty).
- **`exam_planner_propose_progress`**: Available in both **Teacher** and **Practice** sessions, letting agents propose confidence and status updates via reload-safe inline approval cards.
- **`exam_planner_search_source` & `exam_planner_sample_questions`**: Ground AI tutoring and exam drilling directly in your indexed course sources and real question bank.

### 6. Adaptive Roadmap & Gamified Momentum Pill
- **Multi-exam GPS roadmap & What-If simulator**: Distributes daily topic quotas across overlapping exam dates with buffer days and an optional AI Roadmap Strategist.
- **Fair Momentum system & live sidebar card**: Tracks daily pace against a winnable exam-crunch baseline with fair credit across **Practice**, **Flashcards**, and **Image Occlusion**, a 1-line reality-check popover, 1-click stealth collapse, and an explicit day reset (`resetAtMs`).
- **Tier-up sound cues & custom sound packs**: Plays synthesized tier-up audio cues on momentum transitions, or automatically loads optional local custom audio files placed under `<plugin-data-dir>/sounds/<cue>.mp3|wav|ogg` (max `512 KB` each, cues: `very_behind`, `normal`, `accelerated`, `ultra`, `godlike`, `overcharge`). No audio files are bundled in git.

### 7. Cross-Plugin Sync, Portable Bundles & Safety
- **Flashcards & Image Occlusion sync**: Read-only FSRS-6 card-load and health soft-wiring across Flashcards and Image Occlusion, plus batch asset handoff metadata.
- **Portable course bundles & atomic storage**: Export/import full course bundles or JSON backups (`replace` / `merge`), backed by serialized mutations, atomic writes with Windows `EPERM`/`EBUSY` retry, and `.bak` recovery.
- **Zero external runtime dependencies**: Verified at build time (`scripts/build.mjs`) and by automated static security tests (`dist/main.js` has `0` `node:*` imports; `dist/backend.cjs` has `0` `fetch(` calls).

## Architectural Note

LearnHarness currently stores all propositions inside a single core Knowledge Graph. Exam Planner is built as an **update-safe community plugin layer** on top of that graph: it keeps courses, exam schedules, syllabi, question banks, momentum state, and approval-gated progress proposals in its own atomic plugin data directory while integrating cleanly with native LearnHarness agents and sessions without modifying host internals.

## Installation

1. Build the plugin locally (requires Node.js 22+):
   ```bash
   npm install
   npm run build
   ```
2. Install the built `dist/` bundle into your LearnHarness plugins directory using the included zero-dependency installer:
   ```bash
   node scripts/install-plugin-local.mjs "<path-to-learnharness-plugins-directory>"
   ```
   On Windows, the default plugins directory is `%APPDATA%\LearnHarness\data\plugins` (installs into `...\exam-planner\dist\` without touching `data/`).
3. Restart or reload LearnHarness and enable **Exam Planner** in Plugins.

## Development & Verification

```bash
npm run typecheck
npm run build
npm test
```

## License

- Plugin source code: MPL-2.0 (`LICENSE`)
- FSRS algorithm reference attribution (MIT): `FSRS-LICENSE.txt`
