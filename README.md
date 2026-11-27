# Exam Planner (Vizsgatervező) — LearnHarness Community Plugin

Course, syllabus, and exam-countdown planner for LearnHarness `v0.7.0+` with zero external runtime dependencies.

> **Architectural note (temporary workaround):** LearnHarness currently stores all propositions inside a single core Knowledge Graph (see upstream `#71` for physical multi-graph separation). This plugin is intentionally designed as an **update-safe temporary layer** on top of the existing single graph: it organizes courses, exam dates, daily pacing quotas, and syllabus items in its own atomic plugin storage, and links topics to existing sessions and `graph.propositions` without modifying host internals.

## Features
- **Courses & exam countdowns:** track multiple courses with exam dates, buffer days, and daily topic quotas.
- **Bulk syllabus paste:** paste numbered or plain multi-line topic lists with atomic cap validation.
- **Progress & linking:** link topics to LearnHarness sessions and `graph.propositions` (excluding synthetic argument nodes), plus launch focused study sessions.
- **Data safety:** serialized mutations, atomic writes with Windows `EPERM`/`EBUSY` retry, last-known-good `.bak` recovery, and validated JSON export/import (`replace` / `merge`).

## Development
```bash
npm run typecheck
npm run build
npm test
```

## License
MIT (`LICENSE`).
