# Exam Planner (Vizsgatervező) v2.0.0 — LearnHarness Community Plugin

AI-integrated course, syllabus, and exam-countdown planner for LearnHarness `v0.7.0+` with zero external runtime dependencies.

> **Architectural note (temporary workaround):** LearnHarness currently stores all propositions inside a single core Knowledge Graph (see upstream `#71` for physical multi-graph separation). This plugin is intentionally designed as an **update-safe layer** on top of the existing single graph: it organizes courses, exam dates, daily pacing quotas, syllabus items, and approval-gated progress proposals in its own atomic plugin storage, and integrates with native LearnHarness agents, sessions, and `graph.propositions` without modifying host internals.

## Features (v2.0.0)
- **Courses & exam countdowns:** track multiple courses with exam dates, buffer days, daily topic quotas, and live study/practice summaries.
- **AI PDF / syllabus extraction (with mandatory preview):** upload `.pdf`, `.md`, or `.txt` files (via `ctx.documents.toMarkdown`) or paste raw text, extract structured topics using your configured LearnHarness API model (`purpose: "user"`, preserving configured thinking levels, excluding `claude-code`), edit/approve in a preview table, or use zero-AI line-by-line bulk paste.
- **1-click Teach & Practice launch:** start focused teaching or practice sessions directly from any topic with `graphContext.propositions` preloaded, opening prompt handover, and automatic topic linking.
- **Per-turn native agent integration:** `exam_planner_get_context` for `prober`/`teacher`/`practice` (zero tools when planner is empty; 1-line binding hint in linked chats; full uncropped notes & `graph.propositions`), plus `exam_planner_propose_progress` (`teacher`/`practice` only) with reload-safe inline approval cards.
- **Live progress signals:** real-time session activity (`messageCount`, `busy`, teach/practice counts, unique proposition coverage, pending proposals) refreshed via SSE events.
- **Data safety & v1 compatibility:** 100% backward-compatible with v1 `exam-planner.json` + `.bak`, serialized mutations, atomic writes with Windows `EPERM`/`EBUSY` retry, fail-closed `version > 1` guard, and validated JSON export/import (`replace` / `merge`).

## Development
```bash
npm run typecheck
npm run build
npm test
```

## License
MIT (`LICENSE`).
