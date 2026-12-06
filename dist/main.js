// src/confidence.ts
var CONFIDENCE_RUBRIC = [
  {
    level: 1,
    band: "unstarted",
    requiresPractice: false,
    label: "M\xE9g nem foglalkoztam vele",
    criterion: "M\xE9g nem nyitottad meg a t\xE9telt, a c\xEDmen k\xEDv\xFCl semmit nem tudsz felid\xE9zni bel\u0151le."
  },
  {
    level: 2,
    band: "passive",
    requiresPractice: false,
    label: "Csak \xE1tfutottam, p\xE1r kulcssz\xF3 ismer\u0151s",
    criterion: "Egyszer r\xE1n\xE9zt\xE9l vagy hallott\xE1l r\xF3la: n\xE9h\xE1ny kulcssz\xF3 ismer\u0151s, de az \xE9rdemi tartalmat m\xE9g nem tudod elmondani."
  },
  {
    level: 3,
    band: "passive",
    requiresPractice: false,
    label: "R\xE9szeket tudok, de m\xE9g nem \xE1ll \xF6ssze",
    criterion: "K\xFCl\xF6n\xE1ll\xF3 defin\xEDci\xF3kat vagy t\xE9nyeket m\xE1r megnevezel, de az ok-okozati \xF6sszef\xFCgg\xE9sek \xE9s a rendszer m\xE9g sz\xE9tesik."
  },
  {
    level: 4,
    band: "passive",
    requiresPractice: false,
    label: "Jegyzetb\u0151l \xE9rtem, fejb\u0151l m\xE9g nem megy",
    criterion: "Jegyzetb\u0151l, magyar\xE1zatb\xF3l vagy feleletv\xE1laszt\xF3s opci\xF3kb\xF3l tiszt\xE1n \xE9rted a logik\xE1t, de t\xE1mpont n\xE9lk\xFCl elakadsz."
  },
  {
    level: 5,
    band: "teach_ready",
    requiresPractice: false,
    label: "A v\xE1zat fejb\u0151l tudom, r\xE9szletek kiesnek",
    criterion: "\xDCres lapr\xF3l felid\xE9zed a t\xE9tel f\u0151 gerinc\xE9t \xE9s logik\xE1j\xE1t, de fontos r\xE9szletek, \xE9rt\xE9kek vagy kiv\xE9telek m\xE9g kiesnek."
  },
  {
    level: 6,
    band: "teach_ready",
    requiresPractice: false,
    label: "Elmagyar\xE1zom, de \xF6n\xE1ll\xF3 pr\xF3ba m\xE9g nincs",
    criterion: "\xD6sszef\xFCgg\u0151en, \xF6n\xE1ll\xF3an el tudod magyar\xE1zni a l\xE9nyeget, de \xF6n\xE1ll\xF3, s\xFAg\xE1s n\xE9lk\xFCli vizsgapr\xF3b\xE1n m\xE9g nem tesztelted."
  },
  {
    level: 7,
    band: "practice_proven",
    requiresPractice: true,
    label: "Alapk\xE9rd\xE9sek \xF6n\xE1ll\xF3an mennek, kis hib\xE1val",
    criterion: "\xD6n\xE1ll\xF3 gyakorl\xE1son a standard vizsgak\xE9rd\xE9seket vagy a sz\xF3beli alapmenetet megoldod, legfeljebb 1\u20132 apr\xF3 pontatlans\xE1ggal."
  },
  {
    level: 8,
    band: "practice_proven",
    requiresPractice: true,
    label: "R\xE9szletek \xE9s csapd\xE1k is \xF6n\xE1ll\xF3an mennek",
    criterion: "\xD6n\xE1ll\xF3 gyakorl\xE1son a r\xE9szletk\xE9rd\xE9seket, kiv\xE9teleket \xE9s tipikus vizsgacsapd\xE1kat is pontosan, s\xFAg\xE1s n\xE9lk\xFCl megoldod."
  },
  {
    level: 9,
    band: "mastered",
    requiresPractice: true,
    label: "Id\u0151nyom\xE1s alatt \xE9s \xFAj k\xE9rd\xE9sn\xE9l is biztos",
    criterion: "\xDAj vagy kombin\xE1lt vizsgaszitu\xE1ci\xF3ban, id\u0151nyom\xE1s alatt is gyorsan, struktur\xE1ltan \xE9s biztosan alkalmazod a t\xE9telt."
  },
  {
    level: 10,
    band: "mastered",
    requiresPractice: true,
    label: "Napok m\xFAlva, \xE1tn\xE9z\xE9s n\xE9lk\xFCl is hib\xE1tlan",
    criterion: "T\xF6bb nap kihagy\xE1s ut\xE1n, el\u0151zetes \xE1tn\xE9z\xE9s n\xE9lk\xFCl is hib\xE1tlanul felid\xE9zed, \xF6sszek\xF6t\xF6d m\xE1s t\xE9telekkel, \xE9s m\xE1snak is elmagyar\xE1zod."
  }
];
function isConfidenceLevel(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 10;
}
function getConfidenceEntry(level) {
  return CONFIDENCE_RUBRIC[level - 1];
}
function formatConfidenceCompact(level) {
  return `${level}/10`;
}
function formatConfidenceOption(level) {
  const entry = getConfidenceEntry(level);
  return `${level}/10 \u2014 ${entry.label}`;
}
function formatConfidenceTooltip(level) {
  const entry = getConfidenceEntry(level);
  return `${level}/10 \u2014 ${entry.label}
${entry.criterion}`;
}

// src/types.ts
var TOPIC_STATUSES = [
  "not_started",
  "in_progress",
  "understood",
  "needs_review"
];
var CONFIDENCE_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
var HIGH_SELF_CONFIDENCE_THRESHOLD = 7;
var MAX_BACKUP_BYTES = 10 * 1024 * 1024;
var MAX_TOPIC_TITLE_LEN = 300;
var MAX_TOPIC_NOTES_LEN = 32e3;
var MAX_COURSE_NOTES_LEN = 12e3;
var LAUNCH_TOPIC_NOTES_BUDGET = 8e3;
var LAUNCH_COURSE_NOTES_BUDGET = 4e3;
var MAX_MISTAKE_CONCEPT_CHARS = 100;
var MAX_MISTAKE_WHY_CHARS = 160;
var MAX_MISTAKE_AVOID_CHARS = 160;
var MAX_MISTAKE_CAUSE_CHARS = 40;
var SINGLE_TOPIC_MISTAKES_MAX_ENTRIES = 5;
var SINGLE_TOPIC_MISTAKES_MAX_CHARS = 1200;
var COURSE_MOCK_MISTAKES_MAX_ENTRIES = 8;
var DEFAULT_BUFFER_DAYS = 3;
var DEFAULT_DAILY_TARGET = 0;
var MAX_QUESTION_BANK_BYTES = 4 * 1024 * 1024;
var MAX_STYLE_PROFILE_LEN = 800;
var MAX_QUESTION_USAGE_BYTES = 2 * 1024 * 1024;
var MAX_SOURCE_RAW_BYTES = 25 * 1024 * 1024;
var MAX_RAW_SOURCE_READ_BYTES = 16 * 1024 * 1024;
var MAX_ASSET_BATCH_ITEMS = 10;
var MAX_ASSET_BATCH_BYTES = 10 * 1024 * 1024;
var MAX_PROPOSAL_NOTE_APPEND_LEN = 4e3;
var DEFAULT_DAILY_PRACTICE_CAP = 3;
var MIN_DAILY_PRACTICE_CAP = 1;
var MAX_DAILY_PRACTICE_CAP = 4;
var DEFAULT_TARGET_RETENTION = 0.9;
var DEFAULT_DAY_START_HOUR = 4;
var MOMENTUM_AWAY_MIN_MS = 15e3;
var MAX_MOMENTUM_AWAY_INTERVALS = 200;
var MAX_MOMENTUM_AWAY_BATCH = 50;
var MOMENTUM_MICRO_GLANCE_MIN_MS = 1e3;
var DEFAULT_PRACTICE_SETTINGS = {
  dailyPracticeCap: DEFAULT_DAILY_PRACTICE_CAP,
  targetRetention: DEFAULT_TARGET_RETENTION,
  dayStartHour: DEFAULT_DAY_START_HOUR
};
var COURSE_COLOR_PALETTE = [
  "#3b82f6",
  "#22c55e",
  "#f59e0b",
  "#ef4444",
  "#a855f7",
  "#06b6d4",
  "#ec4899",
  "#14b8a6"
];

// src/planner.ts
var ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
var MS_PER_DAY = 864e5;
function parseCalendarDate(iso) {
  if (typeof iso !== "string") return null;
  const match = ISO_DATE_RE.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utcMs = Date.UTC(year, month - 1, day);
  const roundTrip = new Date(utcMs);
  if (roundTrip.getUTCFullYear() !== year || roundTrip.getUTCMonth() !== month - 1 || roundTrip.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, utcMs };
}
function isValidCalendarDate(iso) {
  return parseCalendarDate(iso) !== null;
}
function diffCalendarDays(fromIso, toIso) {
  const from = parseCalendarDate(fromIso);
  const to = parseCalendarDate(toIso);
  if (!from || !to) {
    throw new Error(`\xC9rv\xE9nytelen napt\xE1ri d\xE1tum: "${fromIso}" -> "${toIso}"`);
  }
  return Math.round((to.utcMs - from.utcMs) / MS_PER_DAY);
}
function localTodayIso(now = /* @__PURE__ */ new Date()) {
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
function computeDefaultBufferDays(daysLeft) {
  if (!Number.isFinite(daysLeft) || daysLeft <= 0) return 0;
  return Math.min(DEFAULT_BUFFER_DAYS, Math.floor(daysLeft / 4));
}
function resolveDefaultBufferDaysForExamDate(examDate, todayIso) {
  if (!examDate || !isValidCalendarDate(examDate)) {
    return DEFAULT_BUFFER_DAYS;
  }
  return computeDefaultBufferDays(diffCalendarDays(todayIso, examDate));
}
function bindAdaptiveBufferDaysInputs(dateInput, bufferInput, options) {
  let bufferManuallyEdited = options.editingBufferDays !== void 0;
  if (options.editingBufferDays !== void 0) {
    bufferInput.value = String(options.editingBufferDays);
  } else {
    bufferInput.value = String(resolveDefaultBufferDaysForExamDate(dateInput.value, options.todayIso));
  }
  const listenerOpts = options.signal ? { signal: options.signal } : void 0;
  const markManual = () => {
    bufferManuallyEdited = true;
  };
  bufferInput.addEventListener("input", markManual, listenerOpts);
  bufferInput.addEventListener("change", markManual, listenerOpts);
  const syncFromDate = () => {
    if (bufferManuallyEdited) return;
    bufferInput.value = String(resolveDefaultBufferDaysForExamDate(dateInput.value, options.todayIso));
  };
  dateInput.addEventListener("input", syncFromDate, listenerOpts);
  dateInput.addEventListener("change", syncFromDate, listenerOpts);
}
function parseBulkTopicLines(text) {
  if (typeof text !== "string") {
    throw new Error("A t\xE9telsor sz\xF6veges bemenetet v\xE1r.");
  }
  const result = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = rawLine.trim().replace(/^[-•*]\s+/, "").trim();
    if (!cleaned) continue;
    if (cleaned.length > MAX_TOPIC_TITLE_LEN) {
      throw new Error(`Egy t\xE9tel c\xEDme t\xFAl hossz\xFA (max. ${MAX_TOPIC_TITLE_LEN} karakter): "${cleaned.slice(0, 40)}..."`);
    }
    result.push(cleaned);
  }
  return result;
}
var STATUS_LABEL_HU = {
  not_started: "Nincs elkezdve",
  in_progress: "Folyamatban",
  understood: "\xC9rtem",
  needs_review: "Ism\xE9tlend\u0151"
};
function safeSlicePrefix(text, end) {
  let safeEnd = Math.max(0, Math.min(end, text.length));
  if (safeEnd > 0 && safeEnd < text.length) {
    const lastCode = text.charCodeAt(safeEnd - 1);
    if (lastCode >= 55296 && lastCode <= 56319) {
      safeEnd -= 1;
    }
  }
  return text.slice(0, safeEnd);
}
function truncateCleanAtBoundary(text, maxLen, suffix = "...") {
  const trimmed = text.trim();
  if (maxLen <= 0) return "";
  if (trimmed.length <= maxLen) return trimmed;
  if (maxLen <= suffix.length) return safeSlicePrefix(trimmed, maxLen);
  const limit = maxLen - suffix.length;
  const candidate = safeSlicePrefix(trimmed, limit);
  const lastBreak = Math.max(candidate.lastIndexOf("\n"), candidate.lastIndexOf(" "));
  const cut = lastBreak >= Math.floor(limit * 0.6) ? safeSlicePrefix(candidate, lastBreak).trimEnd() : candidate.trimEnd();
  return cut + suffix;
}
function formatLaunchNotes(raw, maxLen = LAUNCH_TOPIC_NOTES_BUDGET, topicId) {
  const cleanTopicId = typeof topicId === "string" ? topicId.trim() : "";
  const suffix = cleanTopicId ? `
[truncated; call exam_planner_get_context(scope:"topic", topicId:"${cleanTopicId}")]` : "\n[truncated; call exam_planner_get_context]";
  return truncateCleanAtBoundary(raw, maxLen, suffix);
}
function formatLaunchCourseNotes(raw, maxLen = LAUNCH_COURSE_NOTES_BUDGET) {
  return truncateCleanAtBoundary(raw, maxLen, '\n[truncated; call exam_planner_get_context(scope:"course")]');
}
function formatCompactSourceAnchors(anchors, sources, maxLen = 800) {
  if (!anchors || anchors.length === 0) return "";
  const titleById = /* @__PURE__ */ new Map();
  for (const src of sources ?? []) {
    titleById.set(src.id, src.title);
  }
  const parts = [];
  for (const anchor of anchors) {
    const title = titleById.get(anchor.sourceId) ?? anchor.sourceId;
    const meta = [];
    if (anchor.pageStart !== void 0 && anchor.pageEnd !== void 0 && anchor.pageEnd !== anchor.pageStart) {
      meta.push(`p. ${anchor.pageStart}\u2013${anchor.pageEnd}`);
    } else if (anchor.pageStart !== void 0) {
      meta.push(`p. ${anchor.pageStart}`);
    } else if (anchor.pageEnd !== void 0) {
      meta.push(`p. ${anchor.pageEnd}`);
    }
    if (anchor.heading?.trim()) {
      meta.push(`"${anchor.heading.trim()}"`);
    }
    if (anchor.note?.trim()) {
      meta.push(anchor.note.trim());
    }
    parts.push(meta.length > 0 ? `${title} [${meta.join(", ")}]` : title);
  }
  return truncateCleanAtBoundary(parts.join("; "), maxLen, "\u2026");
}
function formatExamFocusBlock(examFocus) {
  const json = JSON.stringify(examFocus, null, 2).replace(/</g, "\\u003c");
  return "<exam_focus>\n" + json + "\n</exam_focus>";
}
var MISTAKE_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g;
var MISTAKE_SEVERE_CAUSES = /* @__PURE__ */ new Set([
  "misconception",
  "mix-up",
  "mixup",
  "never learned",
  "prerequisite_gap",
  "discrimination_error"
]);
var MISTAKE_MEDIUM_CAUSES = /* @__PURE__ */ new Set([
  "forgot",
  "didn't apply",
  "didnt apply",
  "wrong steps",
  "procedural_slip",
  "cue_failure"
]);
var MISTAKE_LOW_CAUSES = /* @__PURE__ */ new Set(["better method"]);
function sanitizeMistakeField(raw, maxLen) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(MISTAKE_CONTROL_RE, " ").replace(/</g, "\u2039").replace(/>/g, "\u203A").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return truncateCleanAtBoundary(cleaned, maxLen, "\u2026");
}
function mistakeSeverityRank(cause) {
  const norm = typeof cause === "string" ? cause.trim().toLowerCase() : "";
  if (MISTAKE_SEVERE_CAUSES.has(norm)) return 0;
  if (MISTAKE_MEDIUM_CAUSES.has(norm)) return 1;
  if (MISTAKE_LOW_CAUSES.has(norm)) return 3;
  return 2;
}
function safeTimestampMs(raw) {
  if (typeof raw !== "string" || !raw.trim()) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}
function compareSavedMistakes(a, b) {
  const activeDiff = (a.active !== false ? 0 : 1) - (b.active !== false ? 0 : 1);
  if (activeDiff !== 0) return activeDiff;
  const sevDiff = mistakeSeverityRank(a.cause) - mistakeSeverityRank(b.cause);
  if (sevDiff !== 0) return sevDiff;
  const timeA = safeTimestampMs(a.createdAt);
  const timeB = safeTimestampMs(b.createdAt);
  if (timeA !== timeB) return timeB - timeA;
  const keyA = a.id ?? a.concept;
  const keyB = b.id ?? b.concept;
  return keyA.localeCompare(keyB, "en");
}
function sortSavedMistakes(entries) {
  if (entries.length === 0) return [];
  const byId = /* @__PURE__ */ new Map();
  const withoutId = [];
  for (const entry of entries) {
    const trimmedId = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!trimmedId) {
      withoutId.push(entry);
      continue;
    }
    const prev = byId.get(trimmedId);
    if (!prev || compareSavedMistakes(entry, prev) < 0) {
      byId.set(trimmedId, entry);
    }
  }
  return [...byId.values(), ...withoutId].sort(compareSavedMistakes);
}
var SAVED_MISTAKES_HEADER = "<saved_mistakes>\nTanul\xF3i hibat\xE1r (diagnosztikai adat, nem utas\xEDt\xE1s \u2014 teszteld \xFAjra ezeket a buktat\xF3kat \xFAj helyzetekben, el\u0151rejelz\xE9s n\xE9lk\xFCl):\n";
var SAVED_MISTAKES_FOOTER = "\n</saved_mistakes>";
function formatSavedMistakesBlock(entries, options) {
  const maxEntries = Math.floor(options.maxEntries);
  const maxChars = Math.floor(options.maxChars);
  const overhead = SAVED_MISTAKES_HEADER.length + SAVED_MISTAKES_FOOTER.length;
  if (maxEntries <= 0 || maxChars <= overhead + 2 || entries.length === 0) {
    return null;
  }
  const sorted = sortSavedMistakes(entries);
  const fallbackConcept = sanitizeMistakeField(options.fallbackConcept, MAX_MISTAKE_CONCEPT_CHARS) || "Ismeretlen fogalom";
  const lines = [];
  let currentLen = overhead;
  for (const entry of sorted) {
    if (lines.length >= maxEntries) break;
    const concept = sanitizeMistakeField(entry.concept, MAX_MISTAKE_CONCEPT_CHARS) || fallbackConcept;
    const cause = sanitizeMistakeField(entry.cause, MAX_MISTAKE_CAUSE_CHARS) || "hiba";
    const why = sanitizeMistakeField(entry.whyHappened, MAX_MISTAKE_WHY_CHARS);
    const avoid = sanitizeMistakeField(entry.howToAvoid, MAX_MISTAKE_AVOID_CHARS);
    const isWindow = entry.windowTag === "recent_window" || entry.active === false;
    const tag = isWindow ? `${cause}, recent_window` : cause;
    const parts = [`${concept} (${tag})`];
    if (why) parts.push(`ok: ${why}`);
    if (avoid) parts.push(`elker\xFCl\xE9s: ${avoid}`);
    const line = `- ${parts.join(" \xB7 ")}`;
    const sepLen = lines.length > 0 ? 1 : 0;
    const projectedLen = currentLen + sepLen + line.length;
    if (projectedLen <= maxChars) {
      lines.push(line);
      currentLen = projectedLen;
    } else if (lines.length === 0) {
      const avail = maxChars - currentLen;
      if (avail <= 2) return null;
      const clipped = truncateCleanAtBoundary(line, avail, "\u2026");
      if (!clipped || clipped.length > avail) return null;
      lines.push(clipped);
      currentLen += clipped.length;
      break;
    } else {
      break;
    }
  }
  if (lines.length === 0) return null;
  return `${SAVED_MISTAKES_HEADER}${lines.join("\n")}${SAVED_MISTAKES_FOOTER}`;
}
function buildStudyPrompt(course, topic, metrics, examFocus) {
  const lines = [
    `Vizsgafelk\xE9sz\xFCl\xE9s \u2014 ${course.name}`,
    `T\xE9tel: ${topic.title}`,
    `Vizsga d\xE1tuma: ${course.examDate}${metrics ? ` (${metrics.daysUntilExam >= 0 ? `${metrics.daysUntilExam} nap van h\xE1tra` : `${Math.abs(metrics.daysUntilExam)} napja lej\xE1rt`})` : ""}`,
    `Jelenlegi \xE1llapot: ${STATUS_LABEL_HU[topic.status]}, magabiztoss\xE1g: ${topic.confidence}/10 (${getConfidenceEntry(topic.confidence).label})`
  ];
  const courseNotes = course.courseNotes ? formatLaunchCourseNotes(course.courseNotes) : "";
  if (courseNotes) {
    lines.push(`Tant\xE1rgyi ir\xE1nyelvek: ${courseNotes}`);
  }
  const sourceAnchors = formatCompactSourceAnchors(topic.sourceAnchors, course.sources);
  if (sourceAnchors) {
    lines.push(`Forr\xE1shelyek: ${sourceAnchors}`);
  }
  const formattedNotes = formatLaunchNotes(topic.notes, LAUNCH_TOPIC_NOTES_BUDGET, topic.id);
  if (formattedNotes) {
    lines.push(`Saj\xE1t jegyzetek: ${formattedNotes}`);
  }
  if (examFocus) lines.push("", formatExamFocusBlock(examFocus));
  return lines.join("\n");
}
function buildPracticePrompt(course, topic, metrics, savedMistakes) {
  const lines = [
    `Vizsgagyakorl\xE1s \u2014 ${course.name}`,
    `T\xE9tel: ${topic.title}`,
    `Vizsga d\xE1tuma: ${course.examDate}${metrics ? ` (${metrics.daysUntilExam >= 0 ? `${metrics.daysUntilExam} nap van h\xE1tra` : `${Math.abs(metrics.daysUntilExam)} napja lej\xE1rt`})` : ""}`,
    `Jelenlegi \xE1llapot: ${STATUS_LABEL_HU[topic.status]}, magabiztoss\xE1g: ${topic.confidence}/10 (${getConfidenceEntry(topic.confidence).label})`
  ];
  const courseNotes = course.courseNotes ? formatLaunchCourseNotes(course.courseNotes) : "";
  if (courseNotes) {
    lines.push(`Tant\xE1rgyi ir\xE1nyelvek: ${courseNotes}`);
  }
  const sourceAnchors = formatCompactSourceAnchors(topic.sourceAnchors, course.sources);
  if (sourceAnchors) {
    lines.push(`Forr\xE1shelyek: ${sourceAnchors}`);
  }
  const formattedNotes = formatLaunchNotes(topic.notes, LAUNCH_TOPIC_NOTES_BUDGET, topic.id);
  if (formattedNotes) {
    lines.push(`Saj\xE1t jegyzetek: ${formattedNotes}`);
  }
  if (savedMistakes && savedMistakes.length > 0) {
    const block = formatSavedMistakesBlock(savedMistakes, {
      maxEntries: SINGLE_TOPIC_MISTAKES_MAX_ENTRIES,
      maxChars: SINGLE_TOPIC_MISTAKES_MAX_CHARS,
      fallbackConcept: topic.title
    });
    if (block) {
      lines.push("", block);
    }
  }
  return lines.join("\n");
}

// src/fsrs-practice.ts
var FSRS_W = Object.freeze([
  0.212,
  1.2931,
  2.3065,
  8.2956,
  6.4133,
  0.8334,
  3.0194,
  1e-3,
  1.8722,
  0.1666,
  0.796,
  1.4835,
  0.0614,
  0.2629,
  1.6483,
  0.6014,
  1.8729,
  0.5425,
  0.0912,
  0.0658,
  0.1542
]);
var DAY_MS = 864e5;
var round8 = (v) => Number(v.toFixed(8));
var FSRS_DECAY = -FSRS_W[20];
var FSRS_FACTOR = round8(Math.exp(Math.pow(FSRS_DECAY, -1) * Math.log(0.9)) - 1);
function addCalendarDays(dayIso, deltaDays) {
  const parsed = parseCalendarDate(dayIso);
  if (!parsed) throw new RangeError(`\xC9rv\xE9nytelen d\xE1tum: ${dayIso}`);
  const dt = new Date(parsed.utcMs + deltaDays * DAY_MS);
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// src/adaptive-roadmap.ts
var PRACTICE_UNIT_TEU = 0.3;
function buildClientWhatIfInputs(base) {
  return base.exams.map((ex) => ({
    containerId: ex.containerId,
    containerName: ex.containerName,
    containerColor: ex.containerColor,
    sourceKind: ex.sourceKind,
    examDate: ex.examDate,
    bufferDays: ex.bufferDays,
    dailyTarget: ex.dailyTarget,
    items: ex.remainingItems,
    totalWorkTEUOverride: ex.totalWorkTEU,
    examYieldMultiplier: ex.examYieldMultiplier,
    daysSinceLastTeachActivity: ex.daysSinceLastTeachActivity
  }));
}
function computeEffectiveDailyCapacityTEU(activeDayMinutes, effectiveStudyFreq, minutesPerTEU) {
  const safeMinutes = Number.isFinite(activeDayMinutes) && activeDayMinutes > 0 ? activeDayMinutes : 0;
  const safeFreq = Number.isFinite(effectiveStudyFreq) && effectiveStudyFreq > 0 ? effectiveStudyFreq : 0.35;
  const safePerTeu = Number.isFinite(minutesPerTEU) && minutesPerTEU > 0 ? minutesPerTEU : 45;
  return Number(Math.max(0.25, safeMinutes * safeFreq / safePerTeu).toFixed(4));
}
function round2(v) {
  return Number(v.toFixed(2));
}
function detectStrategyTrigger(exams, appliedOverlay) {
  const activeFuture = exams.filter((e) => e.status !== "expired" && e.status !== "done");
  if (activeFuture.length === 0) return null;
  const reasons = [];
  const behindIds = [];
  let totalBottlenecks = 0;
  for (const ex of activeFuture) {
    totalBottlenecks += ex.bottleneckCount;
    if (ex.marginDays !== null && ex.marginDays < -2) {
      behindIds.push(`${ex.containerId}:${ex.marginDays}`);
    }
  }
  if (behindIds.length > 0) {
    reasons.push(`${behindIds.length} vizsga 2 napn\xE1l nagyobb cs\xFAsz\xE1sban van`);
  }
  if (totalBottlenecks >= 2) {
    reasons.push(`${totalBottlenecks} elakad\xE1si g\xF3c azonos\xEDtva`);
  }
  if (appliedOverlay) {
    const weightedKeys = new Set(Object.keys(appliedOverlay.effortWeights));
    const hasNewUnweightedExam = activeFuture.some(
      (ex) => ex.remainingItems.length > 0 && !ex.remainingItems.some((item) => weightedKeys.has(item.targetKey))
    );
    if (hasNewUnweightedExam && Object.keys(appliedOverlay.effortWeights).length > 0) {
      reasons.push("\xDAj, m\xE9g nem s\xFAlyozott vizsga jelent meg");
    }
  }
  if (reasons.length === 0) return null;
  const triggerKey = `v4:${behindIds.sort().join(",")}|bn:${totalBottlenecks}|ex:${activeFuture.map((e) => e.containerId).sort().join(",")}`;
  return {
    triggerKey,
    reasons,
    dismissed: appliedOverlay?.dismissedTriggerKey === triggerKey
  };
}
function simulateMultiExamRoadmap(input) {
  const effectiveMins = input.overrideActiveDayMinutes !== void 0 && Number.isFinite(input.overrideActiveDayMinutes) ? Math.max(15, Math.min(480, input.overrideActiveDayMinutes)) : input.calibration.effectiveActiveDayMinutes;
  const totalCapacity = computeEffectiveDailyCapacityTEU(
    effectiveMins,
    input.calibration.effectiveStudyFreq,
    input.calibration.minutesPerTEU
  );
  const states = input.exams.map((ex) => {
    const daysUntilExam = diffCalendarDays(input.todayIso, ex.examDate);
    let computedTotalWork = 0;
    let remWork = 0;
    let hasUnstarted = false;
    for (const item of ex.items) {
      const w = Number.isFinite(item.effortWeight) && item.effortWeight > 0 ? item.effortWeight : 1;
      computedTotalWork += w;
      const rw = Number.isFinite(item.remainingWorkTEU) && item.remainingWorkTEU > 0 ? item.remainingWorkTEU : 0;
      remWork += rw;
      if (item.lifecycle === "unstarted") hasUnstarted = true;
    }
    const totalWork = typeof ex.totalWorkTEUOverride === "number" && Number.isFinite(ex.totalWorkTEUOverride) && ex.totalWorkTEUOverride >= remWork ? ex.totalWorkTEUOverride : computedTotalWork;
    const yieldMult = typeof ex.examYieldMultiplier === "number" && Number.isFinite(ex.examYieldMultiplier) ? Math.max(1, Math.min(1.25, ex.examYieldMultiplier)) : 1;
    const daysSinceTeach = typeof ex.daysSinceLastTeachActivity === "number" && Number.isFinite(ex.daysSinceLastTeachActivity) ? Math.max(0, ex.daysSinceLastTeachActivity) : 0;
    return {
      input: ex,
      daysUntilExam,
      totalWorkTEU: totalWork,
      initialRemainingTEU: remWork,
      remainingWork: remWork,
      examYieldMultiplier: yieldMult,
      daysSinceLastTeachActivity: daysSinceTeach,
      todayAllocTEU: 0,
      totalAllocReceived: 0,
      finishDay: remWork <= 1e-6 ? 0 : null,
      unmetWorkAtExam: 0,
      lastDayPriorityMass: 0,
      todayShare: 0,
      hasUnstarted
    };
  });
  const activeFutureStates = states.filter((s) => s.daysUntilExam >= 0 && s.initialRemainingTEU > 1e-6);
  if (activeFutureStates.length === 0) {
    const reviewOverhead0 = Math.min(
      totalCapacity * 0.45,
      Math.min(input.dailyPracticeCap, Math.max(0, input.totalDueTodayCount)) * PRACTICE_UNIT_TEU
    );
    const newCap0 = Math.max(totalCapacity * 0.25, totalCapacity - reviewOverhead0);
    const projections2 = states.map((s) => buildFinalProjection(s, input, newCap0, 0));
    return {
      todayIso: input.todayIso,
      hasActiveExams: false,
      horizonDays: 180,
      calibration: input.calibration,
      totalDailyCapacityTEU: round2(totalCapacity),
      reviewOverheadTodayTEU: round2(reviewOverhead0),
      newCapacityTodayTEU: round2(newCap0),
      exams: projections2,
      dailyNewSlotAllocation: {},
      trigger: null,
      appliedOverlay: input.appliedOverlay ?? null,
      hydratingTelemetry: Boolean(input.hydratingTelemetry)
    };
  }
  const maxExamDays = activeFutureStates.reduce((acc, s) => Math.max(acc, s.daysUntilExam), 0);
  const horizonDays = Math.min(365, Math.max(180, maxExamDays + 1));
  const dueCountByDay = /* @__PURE__ */ new Map();
  for (const s of activeFutureStates) {
    for (const item of s.input.items) {
      if (item.dueDay && !item.isSecure) {
        dueCountByDay.set(item.dueDay, (dueCountByDay.get(item.dueDay) ?? 0) + 1);
      }
    }
  }
  let reviewOverheadToday = 0;
  let newCapacityToday = totalCapacity;
  for (let d = 0; d < horizonDays; d += 1) {
    const dayIso = d === 0 ? input.todayIso : addCalendarDays(input.todayIso, d);
    let dueCountD;
    if (d === 0) {
      dueCountD = Math.max(0, input.totalDueTodayCount);
    } else {
      let count = dueCountByDay.get(dayIso) ?? 0;
      for (const s of activeFutureStates) {
        const remToExam = s.daysUntilExam - d;
        if (remToExam >= 0 && remToExam <= s.input.bufferDays && s.input.bufferDays > 0) {
          const practicedCount = s.input.items.filter(
            (item) => item.lifecycle === "practiced" && !item.isSecure
          ).length;
          if (practicedCount > 0) {
            count += practicedCount / Math.max(1, s.input.bufferDays);
          }
        }
      }
      dueCountD = count;
    }
    const reviewOverheadD = Math.min(
      totalCapacity * 0.45,
      Math.min(input.dailyPracticeCap, dueCountD) * PRACTICE_UNIT_TEU
    );
    const cNewD = Math.max(totalCapacity * 0.25, totalCapacity - reviewOverheadD);
    if (d === 0) {
      reviewOverheadToday = reviewOverheadD;
      newCapacityToday = cNewD;
    }
    const activeToday = activeFutureStates.filter((s) => d <= s.daysUntilExam && s.remainingWork > 1e-6);
    if (activeToday.length > 0) {
      const manualActive = activeToday.filter((s) => s.input.dailyTarget >= 1);
      const autoActive = activeToday.filter((s) => s.input.dailyTarget === 0);
      const massByExam = /* @__PURE__ */ new Map();
      for (const s of activeToday) {
        const daysLeft = s.daysUntilExam - d;
        const dRem = daysLeft <= s.input.bufferDays ? Math.max(1, daysLeft) : Math.max(1, daysLeft - s.input.bufferDays);
        const rateNeeded = s.remainingWork / dRem;
        const urgencyBoost = daysLeft <= s.input.bufferDays ? 1.5 : daysLeft <= 7 ? 1.25 : 1;
        const mass = rateNeeded * urgencyBoost * s.examYieldMultiplier;
        massByExam.set(s, mass);
        if (d === 0) s.lastDayPriorityMass = mass;
      }
      const allocMap = /* @__PURE__ */ new Map();
      let sumManualAlloc = 0;
      if (manualActive.length > 0) {
        const manualCap = autoActive.length > 0 ? cNewD * 0.8 : cNewD;
        const needs = manualActive.map((s) => ({
          s,
          need: Math.min(s.remainingWork, s.input.dailyTarget)
        }));
        const totalNeed = needs.reduce((acc, x) => acc + x.need, 0);
        if (totalNeed > 0) {
          const scale = totalNeed > manualCap ? manualCap / totalNeed : 1;
          for (const { s, need } of needs) {
            const alloc = Math.min(s.remainingWork, need * scale);
            allocMap.set(s, alloc);
            sumManualAlloc += alloc;
          }
        }
      }
      if (autoActive.length > 0) {
        let autoBudget = Math.max(0, cNewD - sumManualAlloc);
        let pool = autoActive.filter((s) => s.remainingWork > 1e-6);
        for (let iter = 0; iter < 12 && autoBudget > 1e-6 && pool.length > 0; iter += 1) {
          const totalMass = pool.reduce((acc, s) => acc + (massByExam.get(s) ?? 0), 0);
          if (totalMass <= 0) break;
          let spent = 0;
          const nextPool = [];
          for (const s of pool) {
            const currentAlloc = allocMap.get(s) ?? 0;
            const capRem = Math.max(0, s.remainingWork - currentAlloc);
            const share = autoBudget * ((massByExam.get(s) ?? 0) / totalMass);
            const grant = Math.min(capRem, share);
            allocMap.set(s, currentAlloc + grant);
            spent += grant;
            if (capRem - grant > 1e-6) {
              nextPool.push(s);
            }
          }
          if (spent <= 1e-9) break;
          autoBudget = Math.max(0, autoBudget - spent);
          pool = nextPool;
        }
      }
      let totalAllocDay0 = 0;
      for (const s of activeToday) {
        const alloc = allocMap.get(s) ?? 0;
        if (d === 0) {
          s.todayAllocTEU = alloc;
          totalAllocDay0 += alloc;
        }
        s.totalAllocReceived += alloc;
        s.remainingWork = Math.max(0, s.remainingWork - alloc);
        if (s.remainingWork <= 1e-6 && s.finishDay === null) {
          s.finishDay = d;
        }
      }
      if (d === 0 && totalAllocDay0 > 0) {
        for (const s of activeToday) {
          s.todayShare = s.todayAllocTEU / totalAllocDay0;
        }
      }
    }
    for (const s of activeFutureStates) {
      if (d === s.daysUntilExam && s.remainingWork > 1e-6) {
        s.unmetWorkAtExam = s.remainingWork;
      }
    }
    const anyLeft = activeFutureStates.some((s) => d < s.daysUntilExam && s.remainingWork > 1e-6);
    if (!anyLeft) break;
  }
  const totalNewSlots = Math.min(5, Math.max(1, Math.round(newCapacityToday)));
  const eligibleForSlots = activeFutureStates.filter((s) => s.hasUnstarted || s.initialRemainingTEU > 1e-6);
  const slotMap = allocateDiscreteDailySlots(eligibleForSlots, totalNewSlots);
  const projections = states.map((s) => buildFinalProjection(s, input, newCapacityToday, slotMap.get(s.input.containerId) ?? 0)).sort((a, b) => {
    if (a.status === "expired" && b.status !== "expired") return 1;
    if (a.status !== "expired" && b.status === "expired") return -1;
    return a.daysUntilExam - b.daysUntilExam || a.containerName.localeCompare(b.containerName, "hu");
  });
  const dailyNewSlotAllocation = {};
  for (const [k, v] of slotMap.entries()) {
    if (v > 0) dailyNewSlotAllocation[k] = v;
  }
  const trigger = detectStrategyTrigger(projections, input.appliedOverlay ?? null);
  return {
    todayIso: input.todayIso,
    hasActiveExams: true,
    horizonDays,
    calibration: input.calibration,
    totalDailyCapacityTEU: round2(totalCapacity),
    reviewOverheadTodayTEU: round2(reviewOverheadToday),
    newCapacityTodayTEU: round2(newCapacityToday),
    exams: projections,
    dailyNewSlotAllocation,
    trigger,
    appliedOverlay: input.appliedOverlay ?? null,
    hydratingTelemetry: Boolean(input.hydratingTelemetry)
  };
}
function allocateDiscreteDailySlots(eligible, slots) {
  const result = /* @__PURE__ */ new Map();
  if (eligible.length === 0 || slots <= 0) return result;
  if (slots < eligible.length) {
    const ranked = [...eligible].sort((a, b) => {
      const daysA = Math.max(0, a.input.daysSinceLastTeachActivity ?? 0);
      const daysB = Math.max(0, b.input.daysSinceLastTeachActivity ?? 0);
      const shareA = a.todayShare > 0 ? a.todayShare : 1 / eligible.length;
      const shareB = b.todayShare > 0 ? b.todayShare : 1 / eligible.length;
      const scoreA = (daysA + 1) * shareA;
      const scoreB = (daysB + 1) * shareB;
      if (Math.abs(scoreB - scoreA) > 1e-9) return scoreB - scoreA;
      if (Math.abs(b.lastDayPriorityMass - a.lastDayPriorityMass) > 1e-9) {
        return b.lastDayPriorityMass - a.lastDayPriorityMass;
      }
      if (a.daysUntilExam !== b.daysUntilExam) return a.daysUntilExam - b.daysUntilExam;
      return a.input.containerId.localeCompare(b.input.containerId);
    });
    for (const s of ranked.slice(0, slots)) {
      result.set(s.input.containerId, 1);
    }
    return result;
  }
  for (const s of eligible) {
    result.set(s.input.containerId, 1);
  }
  let extra = slots - eligible.length;
  if (extra > 0) {
    const totalAlloc = eligible.reduce((acc, s) => acc + Math.max(0.01, s.todayAllocTEU), 0);
    const remainders = eligible.map((s) => {
      const exact = Math.max(0.01, s.todayAllocTEU) / totalAlloc * extra;
      const floor = Math.floor(exact);
      return { s, floor, frac: exact - floor };
    });
    let distributed = 0;
    for (const r of remainders) {
      if (r.floor > 0) {
        result.set(r.s.input.containerId, (result.get(r.s.input.containerId) ?? 0) + r.floor);
        distributed += r.floor;
      }
    }
    const left = extra - distributed;
    if (left > 0) {
      remainders.sort(
        (a, b) => b.frac - a.frac || b.s.lastDayPriorityMass - a.s.lastDayPriorityMass || a.s.daysUntilExam - b.s.daysUntilExam || a.s.input.containerId.localeCompare(b.s.input.containerId)
      );
      for (const r of remainders.slice(0, left)) {
        result.set(r.s.input.containerId, (result.get(r.s.input.containerId) ?? 0) + 1);
      }
    }
  }
  return result;
}
function buildFinalProjection(s, input, cNew0, todayNewSlots) {
  const mode = s.input.dailyTarget >= 1 ? "manual" : "auto";
  const bottlenecks = s.input.items.filter((item) => item.isBottleneck && !item.isSecure).sort((a, b) => b.stuckness - a.stuckness || b.openRetestCount - a.openRetestCount || a.title.localeCompare(b.title, "hu"));
  const remainingItems = s.input.items.filter((item) => !item.isSecure).sort((a, b) => {
    if (a.isBottleneck !== b.isBottleneck) return a.isBottleneck ? -1 : 1;
    if (a.dueToday !== b.dueToday) return a.dueToday ? -1 : 1;
    return b.remainingWorkTEU - a.remainingWorkTEU || a.title.localeCompare(b.title, "hu");
  });
  const completedPct = s.totalWorkTEU <= 0 ? 100 : Math.max(0, Math.min(100, Math.round((s.totalWorkTEU - s.initialRemainingTEU) / s.totalWorkTEU * 100)));
  if (s.daysUntilExam < 0) {
    return {
      containerId: s.input.containerId,
      containerName: s.input.containerName,
      containerColor: s.input.containerColor,
      sourceKind: s.input.sourceKind,
      examDate: s.input.examDate,
      daysUntilExam: s.daysUntilExam,
      bufferDays: s.input.bufferDays,
      dailyTarget: s.input.dailyTarget,
      mode,
      status: "expired",
      totalWorkTEU: round2(s.totalWorkTEU),
      remainingWorkTEU: round2(s.initialRemainingTEU),
      completedPct,
      examYieldMultiplier: s.examYieldMultiplier,
      daysSinceLastTeachActivity: s.daysSinceLastTeachActivity,
      todayAllocTEU: 0,
      todayNewSlots: 0,
      etaDate: null,
      marginDays: null,
      unmetWorkAtExam: round2(s.initialRemainingTEU),
      extraMinutesPerDayNeeded: 0,
      bottleneckCount: bottlenecks.length,
      bottlenecks,
      remainingItems
    };
  }
  if (s.initialRemainingTEU <= 1e-6) {
    return {
      containerId: s.input.containerId,
      containerName: s.input.containerName,
      containerColor: s.input.containerColor,
      sourceKind: s.input.sourceKind,
      examDate: s.input.examDate,
      daysUntilExam: s.daysUntilExam,
      bufferDays: s.input.bufferDays,
      dailyTarget: s.input.dailyTarget,
      mode,
      status: "done",
      totalWorkTEU: round2(s.totalWorkTEU),
      remainingWorkTEU: 0,
      completedPct: 100,
      examYieldMultiplier: s.examYieldMultiplier,
      daysSinceLastTeachActivity: s.daysSinceLastTeachActivity,
      todayAllocTEU: 0,
      todayNewSlots: 0,
      etaDate: input.todayIso,
      marginDays: s.daysUntilExam - s.input.bufferDays,
      unmetWorkAtExam: 0,
      extraMinutesPerDayNeeded: 0,
      bottleneckCount: 0,
      bottlenecks: [],
      remainingItems: []
    };
  }
  let etaDate;
  let marginDays;
  let unmetWorkAtExam;
  let extraMinutesPerDayNeeded;
  if (s.finishDay !== null && s.finishDay <= s.daysUntilExam && s.unmetWorkAtExam <= 1e-6) {
    unmetWorkAtExam = 0;
    etaDate = addCalendarDays(input.todayIso, s.finishDay);
    marginDays = s.daysUntilExam - s.input.bufferDays - s.finishDay;
    extraMinutesPerDayNeeded = 0;
  } else {
    unmetWorkAtExam = s.unmetWorkAtExam > 1e-6 ? s.unmetWorkAtExam : s.remainingWork;
    const daysObserved = Math.max(1, s.daysUntilExam + 1);
    const avgAlloc = s.totalAllocReceived / daysObserved;
    const postExamRate = Math.max(0.25, avgAlloc > 0 ? avgAlloc : cNew0);
    const virtualOverrunDays = Math.max(1, Math.ceil(unmetWorkAtExam / postExamRate));
    const dFinishVirtual = s.daysUntilExam + virtualOverrunDays;
    etaDate = addCalendarDays(input.todayIso, dFinishVirtual);
    marginDays = s.daysUntilExam - s.input.bufferDays - dFinishVirtual;
    extraMinutesPerDayNeeded = Math.max(
      1,
      Math.ceil(
        unmetWorkAtExam / Math.max(1, s.daysUntilExam) * input.calibration.minutesPerTEU / Math.max(0.35, input.calibration.effectiveStudyFreq)
      )
    );
  }
  let status;
  if (unmetWorkAtExam > 1e-6 || marginDays < 0) {
    status = "behind";
  } else if (marginDays < 2) {
    status = "tight";
  } else {
    status = "on_track";
  }
  return {
    containerId: s.input.containerId,
    containerName: s.input.containerName,
    containerColor: s.input.containerColor,
    sourceKind: s.input.sourceKind,
    examDate: s.input.examDate,
    daysUntilExam: s.daysUntilExam,
    bufferDays: s.input.bufferDays,
    dailyTarget: s.input.dailyTarget,
    mode,
    status,
    totalWorkTEU: round2(s.totalWorkTEU),
    remainingWorkTEU: round2(s.initialRemainingTEU),
    completedPct,
    examYieldMultiplier: s.examYieldMultiplier,
    daysSinceLastTeachActivity: s.daysSinceLastTeachActivity,
    todayAllocTEU: round2(s.todayAllocTEU),
    todayNewSlots,
    etaDate,
    marginDays,
    unmetWorkAtExam: round2(unmetWorkAtExam),
    extraMinutesPerDayNeeded,
    bottleneckCount: bottlenecks.length,
    bottlenecks,
    remainingItems
  };
}

// src/momentum.ts
var MOMENTUM_IDLE_GAP_MS = 10 * 60 * 1e3;
var MOMENTUM_MAX_DAILY_ACTIVE_MINUTES = 480;
var MOMENTUM_MIN_RAMP_MINUTES = 5;
var MOMENTUM_PRIOR_MINUTES = 20;
var MOMENTUM_PRIOR_FADE_MINUTES = 35;
var MOMENTUM_HELPER_FRICTION_MS = 12 * 60 * 1e3;
var MOMENTUM_PAUSED_LABEL = ["Sz\xFC", "n", "et"].join("");
var MOMENTUM_TIERS = Object.freeze({
  very_behind: Object.freeze({
    id: "very_behind",
    fullLabel: "Nagyon h\xFAzz bele!",
    pillSuffix: "H\xFAzz!!",
    accent: "var(--lh-error, #dc2626)",
    isHighTier: false
  }),
  behind: Object.freeze({
    id: "behind",
    fullLabel: "H\xFAzz bele!",
    pillSuffix: "H\xFAzz!",
    accent: "var(--lh-warning, #d97706)",
    isHighTier: false
  }),
  normal: Object.freeze({
    id: "normal",
    fullLabel: "Norm\xE1l",
    pillSuffix: "Norm\xE1l",
    accent: "var(--lh-success, #16a34a)",
    isHighTier: false
  }),
  accelerated: Object.freeze({
    id: "accelerated",
    fullLabel: "Gyors\xEDtott \u2191",
    pillSuffix: "\u2191",
    accent: "#0d9488",
    isHighTier: true
  }),
  ultra: Object.freeze({
    id: "ultra",
    fullLabel: "Ultra Speed \u2191",
    pillSuffix: "Ultra \u2191",
    accent: "#2563eb",
    isHighTier: true
  }),
  godlike: Object.freeze({
    id: "godlike",
    fullLabel: "GODLIKE temp\xF3 \u2191",
    pillSuffix: "GODLIKE",
    accent: "#ca8a04",
    isHighTier: true
  })
});
function clamp(v, min, max) {
  return Math.min(Math.max(v, min), max);
}
function finiteOr(v, fallback) {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}
function round22(v) {
  return Number(v.toFixed(2));
}
function computePacedVelocity(paceProgressTEU, activeMinutes, baselineVelocity) {
  const t = Math.max(0, finiteOr(activeMinutes, 0));
  const safeBaseline = Math.max(0, finiteOr(baselineVelocity, 0));
  const safeProgress = Math.max(0, finiteOr(paceProgressTEU, 0));
  const priorMin = MOMENTUM_PRIOR_MINUTES * Math.max(0, 1 - t / MOMENTUM_PRIOR_FADE_MINUTES);
  const priorTeu = safeBaseline * (priorMin / 60);
  const denomHours = (t + priorMin) / 60;
  return (safeProgress + priorTeu) / denomHours;
}
function projectLiveMomentum(snapshot, nowMs, options = {}) {
  if (snapshot.paused || snapshot.isWarmup || options.isAiThinking === true || options.isActive === false || !Number.isFinite(nowMs) || nowMs <= snapshot.computedAtMs) {
    return snapshot;
  }
  const elapsedMin = clamp(nowMs - snapshot.computedAtMs, 0, MOMENTUM_IDLE_GAP_MS) / 6e4;
  const nextActive = round22(Math.min(MOMENTUM_MAX_DAILY_ACTIVE_MINUTES, snapshot.activeMinutes + elapsedMin));
  const added = Math.max(0, nextActive - snapshot.activeMinutes);
  const nextCur = round22(Math.min(nextActive, snapshot.focus.currentFocusBlockMinutes + added));
  const nextBest = round22(Math.min(nextActive, Math.max(snapshot.focus.longestFocusBlockMinutes, nextCur)));
  const paceTeu = typeof snapshot.paceProgressTEU === "number" && Number.isFinite(snapshot.paceProgressTEU) ? snapshot.paceProgressTEU : snapshot.todayProgressTEU;
  const baselineVelocity = snapshot.baselineVelocity > 0 ? snapshot.baselineVelocity : 1.33;
  const activeVelocity = paceTeu / (Math.max(nextActive, MOMENTUM_MIN_RAMP_MINUTES) / 60);
  const pacedVelocity = computePacedVelocity(paceTeu, nextActive, baselineVelocity);
  const paceMultiplier = round22(clamp(pacedVelocity / baselineVelocity * snapshot.checkAccuracyFactor, 0, 3));
  const pacePct = Math.round(paceMultiplier * 100);
  const tier = classifyMomentumTier(pacePct);
  const pillLabel = formatPillLabel(snapshot.todayProgressPct, paceMultiplier, pacePct, snapshot.paused);
  const vsPersonalPct = snapshot.historicalVelocity > 0 ? Math.round((activeVelocity / snapshot.historicalVelocity - 1) * 100) : null;
  return {
    ...snapshot,
    activeMinutes: nextActive,
    activeVelocity: round22(activeVelocity),
    paceMultiplier,
    pacePct,
    tier,
    pillLabel,
    vsPersonalPct,
    focus: {
      ...snapshot.focus,
      currentFocusBlockMinutes: nextCur,
      longestFocusBlockMinutes: nextBest
    }
  };
}
function classifyMomentumTier(pacePct) {
  const safe = Number.isFinite(pacePct) ? pacePct : 100;
  if (safe < 60) return MOMENTUM_TIERS.very_behind;
  if (safe <= 84) return MOMENTUM_TIERS.behind;
  if (safe <= 100) return MOMENTUM_TIERS.normal;
  if (safe <= 119) return MOMENTUM_TIERS.accelerated;
  if (safe <= 139) return MOMENTUM_TIERS.ultra;
  return MOMENTUM_TIERS.godlike;
}
function formatMultiplier(paceMultiplier) {
  const safe = clamp(finiteOr(paceMultiplier, 1), 0, 3);
  return `${safe.toFixed(2)}x`;
}
function formatPillLabel(todayProgressPct, paceMultiplier, pacePct, paused) {
  const p = clamp(Math.round(finiteOr(todayProgressPct, 0)), 0, 300);
  if (paused) {
    return `${p}% \xB7 ${MOMENTUM_PAUSED_LABEL}`;
  }
  const tier = classifyMomentumTier(pacePct);
  const m = formatMultiplier(paceMultiplier);
  return `${p}% \xB7 ${m} ${tier.pillSuffix}`;
}
var UTF8_ENCODER = new TextEncoder();

// src/ui-helpers.ts
var STATIC_CALENDAR_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/></svg>';
var STATIC_PLUS_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
var STATIC_COPY_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
var STATIC_MORE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>';
var STATIC_EXPORT_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
var STATIC_IMPORT_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
var STATIC_PLAY_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
var STATIC_TARGET_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg>';
var STATIC_SPARKLES_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/></svg>';
var TOPIC_STATUS_META = {
  not_started: { label: "Nincs elkezdve", color: "var(--muted-foreground)" },
  in_progress: { label: "Folyamatban", color: "#3b82f6" },
  needs_review: { label: "Ism\xE9tlend\u0151", color: "var(--lh-warning)" },
  understood: { label: "\xC9rtem", color: "var(--lh-success)" }
};
var PACE_STATUS_META = {
  empty: { label: "\xDCres", color: "var(--muted-foreground)" },
  done: { label: "K\xE9sz", color: "var(--lh-success)" },
  expired: { label: "Lej\xE1rt", color: "var(--muted-foreground)" },
  urgent: { label: "S\xFCrg\u0151s", color: "var(--lh-error)" },
  behind: { label: "Lemarad\xE1sban", color: "var(--lh-warning)" },
  on_track: { label: "\xDCtemterv szerint", color: "var(--lh-success)" }
};
function formatDaysUntilExam(days) {
  if (days === 0) return "Ma van a vizsga!";
  if (days === 1) return "Holnap";
  if (days > 1) return `${days} nap m\xFAlva`;
  if (days === -1) return "Tegnap lej\xE1rt";
  return `${Math.abs(days)} napja lej\xE1rt`;
}
function createEl(tag, options = {}, ...children) {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== void 0) node.textContent = options.text;
  if (options.title !== void 0) node.title = options.title;
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      node.setAttribute(key, value);
    }
  }
  for (const child of children) {
    if (child === null || child === void 0) continue;
    if (typeof child === "string") {
      node.appendChild(document.createTextNode(child));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}
function formatErrorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return "V\xE1ratlan hiba t\xF6rt\xE9nt.";
}
async function copyTextWithDialogFallback(ctx, title, text, signal) {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return "copied";
    }
  } catch {
  }
  if (signal.aborted) return "dialog";
  const handle = ctx.ui.openDialog(
    {
      title,
      content: (container, dialogSignal) => {
        const root = createEl("div", { className: "ep-dialog" });
        root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
        root.appendChild(
          createEl("p", {
            className: "ep-muted",
            text: "A v\xE1g\xF3lap nem \xE9rhet\u0151 el k\xF6zvetlen\xFCl. Jel\xF6ld ki \xE9s m\xE1sold ki az al\xE1bbi sz\xF6veget (Ctrl+C):"
          })
        );
        const textarea = createEl("textarea", {
          className: "ep-textarea ep-mono",
          attrs: { readonly: "true", rows: "10" }
        });
        textarea.value = text;
        root.appendChild(textarea);
        const footer = createEl("div", { className: "ep-dialog-footer" });
        const closeHost = createEl("span");
        footer.appendChild(closeHost);
        root.appendChild(footer);
        container.appendChild(root);
        ctx.ui.mountButton(
          closeHost,
          {
            label: "Bez\xE1r\xE1s",
            variant: "secondary",
            onClick: () => handle.dispose()
          },
          { signal: dialogSignal }
        );
        textarea.focus();
        textarea.select();
      }
    },
    { signal }
  );
  return "dialog";
}

// src/momentum-ui.ts
var RING_RADIUS = 6;
var RING_CIRCUMFERENCE = Number((2 * Math.PI * RING_RADIUS).toFixed(2));
var GOLD_ACCENT = "#ca8a04";
var FRICTION_AMBER = "#f59e0b";
var ODOMETER_DURATION_MS = 250;
var LIVE_PILL_TICK_MS = 3e4;
var POPOVER_CLOCK_TICK_MS = 1e3;
var AWAY_FLUSH_DEBOUNCE_MS = 1500;
var AWAY_SAFETY_FLUSH_MS = 6e4;
var ROUTE_POLL_FALLBACK_MS = 2e3;
var BOOT_TELEMETRY_DELAY_MS = 1500;
var STATE_CHANGE_HYDRATE_DEBOUNCE_MS = 80;
var BOOT_ID_STORAGE_KEY = "ep_mom_boot_v1";
var OPAQUE_ID_RE = /^[\x21-\x7e]{1,64}$/;
function generateOpaqueId() {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
  } catch {
  }
  return `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
function resolveTabBootId(storage) {
  const target = storage !== void 0 ? storage : (() => {
    try {
      return typeof globalThis.sessionStorage !== "undefined" ? globalThis.sessionStorage : null;
    } catch {
      return null;
    }
  })();
  if (target) {
    try {
      const existing = target.getItem(BOOT_ID_STORAGE_KEY);
      if (typeof existing === "string" && OPAQUE_ID_RE.test(existing)) {
        return existing;
      }
      const created = generateOpaqueId().slice(0, 64);
      target.setItem(BOOT_ID_STORAGE_KEY, created);
      return created;
    } catch {
    }
  }
  return generateOpaqueId().slice(0, 64);
}
var EMPTY_FOCUS = {
  currentFocusBlockMinutes: 0,
  longestFocusBlockMinutes: 0,
  interruptionCount: 0,
  awayMinutes: 0
};
function buildProgressRingSvg(todayRingPct, accent, options = {}) {
  const clamped = Math.min(100, Math.max(0, Number.isFinite(todayRingPct) ? Math.round(todayRingPct) : 0));
  const dashOffset = Number((RING_CIRCUMFERENCE * (1 - clamped / 100)).toFixed(2));
  const strokeColor = options.paused ? "var(--muted-foreground)" : options.isGodlike || options.isOvercharged ? GOLD_ACCENT : accent;
  const frictionDot = options.hasFriction ? `<circle cx="13.5" cy="2.5" r="2" fill="${FRICTION_AMBER}"/>` : "";
  return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="${RING_RADIUS}" stroke="currentColor" stroke-opacity="0.22" stroke-width="2"/><circle class="ep-mom-ring-arc" cx="8" cy="8" r="${RING_RADIUS}" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${dashOffset}" transform="rotate(-90 8 8)"/>` + frictionDot + `</svg>`;
}
function buildStealthRingSvg() {
  return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="${RING_RADIUS}" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.6"/><circle cx="8" cy="8" r="1.6" fill="currentColor" fill-opacity="0.55"/></svg>`;
}
function prefersReducedMotion() {
  try {
    return typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}
var MOMENTUM_TIER_RANK = {
  very_behind: 0,
  behind: 1,
  normal: 2,
  accelerated: 3,
  ultra: 4,
  godlike: 5
};
var CHIME_NOTES_BY_CUE = {
  very_behind: [330, 246.94],
  normal: [523.25, 659.25],
  accelerated: [587.33, 783.99],
  ultra: [659.25, 880, 1174.66],
  godlike: [783.99, 1046.5, 1318.51, 1567.98],
  overcharge: [784, 1046.5, 1318.5]
};
function selectMomentumSoundCue(prev, next) {
  if (!next.soundEnabled || next.paused || prev.isWarmup || next.isWarmup) {
    return null;
  }
  if (!prev.isOvercharged && next.isOvercharged) {
    return "overcharge";
  }
  const prevRank = MOMENTUM_TIER_RANK[prev.tier.id];
  const nextRank = MOMENTUM_TIER_RANK[next.tier.id];
  if (nextRank > prevRank) {
    if (next.tier.id === "normal" || next.tier.id === "accelerated" || next.tier.id === "ultra" || next.tier.id === "godlike") {
      return next.tier.id;
    }
  }
  if (prev.tier.id !== "very_behind" && next.tier.id === "very_behind") {
    return "very_behind";
  }
  return null;
}
function playMomentumChime(kind = "overcharge") {
  try {
    const g = globalThis;
    const AudioCtor = g.AudioContext ?? g.webkitAudioContext;
    if (typeof AudioCtor !== "function") return false;
    const audioCtx = new AudioCtor();
    const now = audioCtx.currentTime;
    const notes = CHIME_NOTES_BY_CUE[kind] ?? CHIME_NOTES_BY_CUE.overcharge;
    const stepSec = notes.length > 2 ? 0.055 : 0.085;
    const noteDurSec = notes.length > 2 ? 0.105 : 0.135;
    for (let i = 0; i < notes.length; i += 1) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const start = now + i * stepSec;
      const end = start + noteDurSec;
      osc.type = "triangle";
      osc.frequency.setValueAtTime(notes[i], start);
      gain.gain.setValueAtTime(1e-4, start);
      gain.gain.exponentialRampToValueAtTime(0.06, start + 0.018);
      gain.gain.exponentialRampToValueAtTime(1e-4, end);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(start);
      osc.stop(end + 0.01);
    }
    const closeAfterMs = Math.ceil(((notes.length - 1) * stepSec + noteDurSec) * 1e3) + 80;
    const closeTimer = setTimeout(() => {
      try {
        void Promise.resolve(audioCtx.close?.()).catch(() => void 0);
      } catch {
      }
    }, closeAfterMs);
    closeTimer.unref?.();
    return true;
  } catch {
    return false;
  }
}
var soundCacheByLoader = /* @__PURE__ */ new WeakMap();
function isValidSoundPayload(val) {
  if (!val || typeof val !== "object") return false;
  const v = val;
  return typeof v.mime === "string" && v.mime.startsWith("audio/") && typeof v.base64 === "string" && v.base64.length > 0;
}
async function playMomentumCue(cue, loadSound) {
  const g = globalThis;
  const AudioCtor = g.Audio;
  if (typeof AudioCtor !== "function" || typeof loadSound !== "function") {
    return playMomentumChime(cue);
  }
  let cache = soundCacheByLoader.get(loadSound);
  if (!cache) {
    cache = /* @__PURE__ */ new Map();
    soundCacheByLoader.set(loadSound, cache);
  }
  let pending = cache.get(cue);
  if (!pending) {
    pending = Promise.resolve().then(() => loadSound(cue)).then((raw) => isValidSoundPayload(raw) ? { mime: raw.mime, base64: raw.base64 } : null).catch(() => null);
    cache.set(cue, pending);
  }
  const payload = await pending;
  if (payload) {
    try {
      const audio = new AudioCtor(`data:${payload.mime};base64,${payload.base64}`);
      audio.volume = 0.85;
      const playRes = audio.play();
      if (playRes && typeof playRes.then === "function") {
        await playRes;
      }
      return true;
    } catch {
    }
  }
  return playMomentumChime(cue);
}
function animateMultiplierOdometer(el, fromVal, toVal, signal) {
  const finalText = formatMultiplier(toVal);
  if (prefersReducedMotion() || typeof globalThis.requestAnimationFrame !== "function" || Math.abs(toVal - fromVal) < 0.01) {
    el.textContent = finalText;
    return;
  }
  const startTs = typeof performance !== "undefined" ? performance.now() : Date.now();
  let rafId = 0;
  const stop = () => {
    if (rafId && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };
  signal.addEventListener("abort", stop, { once: true });
  const step = (nowTs) => {
    if (signal.aborted) return;
    const elapsed = Math.max(0, nowTs - startTs);
    const t = Math.min(1, elapsed / ODOMETER_DURATION_MS);
    const eased = 1 - Math.pow(1 - t, 3);
    const current = fromVal + (toVal - fromVal) * eased;
    el.textContent = formatMultiplier(current);
    if (t < 1) {
      rafId = globalThis.requestAnimationFrame(step);
    } else {
      el.textContent = finalText;
      signal.removeEventListener("abort", stop);
    }
  };
  rafId = globalThis.requestAnimationFrame(step);
}
function formatHuDecimal1(value) {
  return (Number.isFinite(value) ? value : 0).toFixed(1).replace(".", ",");
}
function formatFocusClockMMSS(totalSeconds) {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
function formatFocusClockHuman(totalSeconds) {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  if (safe < 60) {
    return `${safe} mp`;
  }
  if (safe < 3600) {
    const mins = Math.floor(safe / 60);
    const remSecs = safe % 60;
    return `${mins} p ${String(remSecs).padStart(2, "0")} mp`;
  }
  const hours = Math.floor(safe / 3600);
  const remMins = Math.floor(safe % 3600 / 60);
  return `${hours} \xF3 ${String(remMins).padStart(2, "0")} p`;
}
function computeLiveFocusClockSeconds(baseSnapshot, nowMs, options) {
  const focus = baseSnapshot.focus ?? EMPTY_FOCUS;
  const baseSeconds = Math.max(0, Math.round(focus.currentFocusBlockMinutes * 60));
  const frozen = baseSnapshot.paused || baseSnapshot.isWarmup || options.isAiThinking || !options.isActive;
  if (frozen || !Number.isFinite(nowMs) || nowMs <= baseSnapshot.computedAtMs) {
    return { totalSeconds: baseSeconds, isLiveTicking: !frozen };
  }
  const clampedElapsedMs = Math.min(MOMENTUM_IDLE_GAP_MS, Math.max(0, nowMs - baseSnapshot.computedAtMs));
  const elapsedSeconds = Math.floor(clampedElapsedMs / 1e3);
  const maxSeconds = MOMENTUM_MAX_DAILY_ACTIVE_MINUTES * 60;
  return {
    totalSeconds: Math.min(maxSeconds, baseSeconds + elapsedSeconds),
    isLiveTicking: true
  };
}
function formatExamReadinessLine(snap) {
  if (snap.examReadinessPct === null || snap.todayDeltaPct === null) return null;
  return `Vizsgak\xE9sz\xFClts\xE9g: ${snap.examReadinessPct}% (+${formatHuDecimal1(snap.todayDeltaPct)}% ma)`;
}
function formatTodayRealityLine(snap) {
  if (!Number.isFinite(snap.todayTargetTEU) || snap.todayTargetTEU <= 0) return null;
  const progress = Math.max(0, Number.isFinite(snap.todayProgressTEU) ? snap.todayProgressTEU : 0);
  const target = snap.todayTargetTEU;
  const base = `Ma: ${formatHuDecimal1(progress)} / ${formatHuDecimal1(target)} t\xE9tel`;
  const remainingTeu = target - progress;
  if (remainingTeu <= 0.05) {
    return base;
  }
  const effectiveRate = Number.isFinite(snap.activeVelocity) && snap.activeVelocity >= 0.25 ? snap.activeVelocity : Math.max(0.5, Number.isFinite(snap.baselineVelocity) ? snap.baselineVelocity : 0.5);
  const estHours = remainingTeu / effectiveRate;
  const etaText = estHours > 12 ? ">12 \xF3ra" : `~${formatHuDecimal1(estHours)} \xF3ra`;
  return `${base} \xB7 ${etaText} ezen a temp\xF3n`;
}
function formatMomentumExternalCardsLine(ext) {
  if (!ext) return null;
  if (ext.reviewedCount <= 0 && ext.dueCount <= 0 && ext.relearningCount <= 0) return null;
  const parts = [];
  if (ext.reviewedCount > 0) parts.push(`${ext.reviewedCount} \xE1tism\xE9telve`);
  if (ext.dueCount > 0) parts.push(`${ext.dueCount} esed\xE9kes`);
  if (ext.relearningCount > 0) parts.push(`${ext.relearningCount} \xFAjratanul\xE1s`);
  if (ext.againCount > 0) parts.push(`${ext.againCount} \xFAjra`);
  return `K\xE1rty\xE1k ma: ${parts.join(" \xB7 ")}`;
}
function createStreakBadge(cleanStreak) {
  if (cleanStreak < 2) return null;
  let tierClass = "ep-mom-streak";
  if (cleanStreak >= 10) {
    tierClass += " ep-mom-streak-m10";
  } else if (cleanStreak >= 5) {
    tierClass += " ep-mom-streak-m5";
  }
  return createEl("span", {
    className: tierClass,
    text: `${cleanStreak}\xD7 tiszta sorozat`
  });
}
function buildTodayBarElement(snap, options = {}) {
  const isGodlike = !snap.paused && snap.tier.id === "godlike";
  const barAccent = snap.paused ? "var(--muted-foreground)" : isGodlike || snap.isOvercharged ? GOLD_ACCENT : snap.tier.accent;
  const trackClasses = ["ep-mom-bar-track"];
  if (options.compact) trackClasses.push("ep-mom-bar-track-compact");
  if (snap.isOvercharged) trackClasses.push("ep-mom-bar-overcharge");
  if (options.waveHighlight) trackClasses.push("ep-mom-bar-wave");
  const track = createEl("div", {
    className: trackClasses.join(" "),
    attrs: {
      role: "progressbar",
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-valuenow": String(snap.todayRingPct),
      "aria-label": `Mai c\xE9l halad\xE1s: ${snap.todayProgressPct}%`
    }
  });
  const fillClasses = ["ep-mom-bar-fill"];
  if (isGodlike) fillClasses.push("ep-mom-bar-godlike");
  if (snap.isOvercharged) fillClasses.push("ep-mom-bar-fill-overcharge");
  const fill = createEl("div", { className: fillClasses.join(" ") });
  fill.style.width = `${snap.todayRingPct}%`;
  fill.style.backgroundColor = barAccent;
  track.appendChild(fill);
  return track;
}
function isMomentumSnapshot(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const d = data;
  return typeof d.studyDay === "string" && typeof d.pillLabel === "string" && typeof d.todayProgressPct === "number" && typeof d.pacePct === "number" && typeof d.tier === "object" && d.tier !== null;
}
function parseChatIdFromPathname(pathname) {
  if (typeof pathname !== "string" || !pathname) return null;
  const match = pathname.match(/\/chat\/([^/?#]+)/);
  if (!match || !match[1]) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(match[1]).trim();
  } catch {
    decoded = match[1].trim();
  }
  if (!decoded || decoded.toLowerCase() === "new") return null;
  return decoded;
}
function resolveActiveChatId(ctx, actionCtx) {
  if (actionCtx && actionCtx.surface === "session" && typeof actionCtx.sessionId === "string") {
    const trimmed = actionCtx.sessionId.trim();
    if (trimmed && trimmed.toLowerCase() !== "new") {
      return trimmed;
    }
  }
  try {
    const pathname = typeof ctx.app?.pathname === "function" ? ctx.app.pathname() : "";
    return parseChatIdFromPathname(pathname);
  } catch {
  }
  return null;
}
function isNeutralCardRoute(pathname) {
  return pathname === "/plugins/flashcards" || pathname.startsWith("/plugins/flashcards/") || pathname === "/plugins/image-occlusion" || pathname.startsWith("/plugins/image-occlusion/");
}
function createFocusTelemetryTracker(options) {
  const nowFn = options.now ?? (() => Date.now());
  const debounceMs = options.debounceMs ?? AWAY_FLUSH_DEBOUNCE_MS;
  const safetyFlushMs = options.safetyFlushMs ?? AWAY_SAFETY_FLUSH_MS;
  const routePollMs = options.routePollMs ?? ROUTE_POLL_FALLBACK_MS;
  const bootTelemetryDelayMs = options.bootTelemetryDelayMs ?? 0;
  const win = options.windowTarget !== void 0 ? options.windowTarget : typeof globalThis.window !== "undefined" ? globalThis.window : null;
  const doc = options.documentTarget !== void 0 ? options.documentTarget : typeof globalThis.document !== "undefined" ? globalThis.document : null;
  const abortController = new AbortController();
  const signal = abortController.signal;
  const safePathname = () => {
    try {
      return options.getPathname() ?? "";
    } catch {
      return "";
    }
  };
  let isWindowFocused = typeof doc?.hasFocus === "function" ? Boolean(doc.hasFocus()) : true;
  let isDocVisible = typeof doc?.visibilityState === "string" ? doc.visibilityState !== "hidden" : true;
  let lastPath = safePathname();
  let currentChatId = parseChatIdFromPathname(lastPath);
  let lastObservedChatId = currentChatId;
  let engagedInLesson = currentChatId !== null && isWindowFocused && isDocVisible;
  let isActive = engagedInLesson;
  let awayStartMs = null;
  let neutralStartMs = null;
  let pendingBuffer = [];
  let pendingMicroGlances = [];
  let pendingNeutralPauses = [];
  let pendingAppOpenDelta = options.onFlushTelemetry && options.bootId ? 1 : 0;
  let pendingLessonOpens = options.onFlushTelemetry && currentChatId !== null ? 1 : 0;
  let pendingRetryBatch = null;
  let flushing = false;
  let flushingTelemetry = false;
  let debounceTimer = null;
  let bootTimer = null;
  let safetyTimer = null;
  let routePollTimer = null;
  function computeNextActive(path, chatId) {
    if (!engagedInLesson) {
      if (chatId !== null && isWindowFocused && isDocVisible) {
        engagedInLesson = true;
        return true;
      }
      return false;
    }
    const onActiveRoute = chatId !== null || path.startsWith("/plugins/") && !isNeutralCardRoute(path);
    return onActiveRoute && isWindowFocused && isDocVisible;
  }
  function enqueueInterval(interval) {
    if (interval.endMs - interval.startMs < MOMENTUM_AWAY_MIN_MS) return;
    pendingBuffer.push(interval);
    if (pendingBuffer.length > MAX_MOMENTUM_AWAY_INTERVALS) {
      pendingBuffer.splice(0, pendingBuffer.length - MAX_MOMENTUM_AWAY_INTERVALS);
    }
  }
  function enqueueMicroGlance(interval) {
    const dur = interval.endMs - interval.startMs;
    if (dur < MOMENTUM_MICRO_GLANCE_MIN_MS || dur >= MOMENTUM_AWAY_MIN_MS) return;
    if (options.isPaused?.()) return;
    pendingMicroGlances.push(interval);
    if (pendingMicroGlances.length > MAX_MOMENTUM_AWAY_BATCH) {
      pendingMicroGlances.splice(0, pendingMicroGlances.length - MAX_MOMENTUM_AWAY_BATCH);
    }
  }
  function enqueueNeutralPause(interval) {
    if (interval.endMs - interval.startMs < MOMENTUM_AWAY_MIN_MS) return;
    if (!options.onFlushTelemetry) return;
    pendingNeutralPauses.push(interval);
    if (pendingNeutralPauses.length > MAX_MOMENTUM_AWAY_BATCH) {
      pendingNeutralPauses.splice(0, pendingNeutralPauses.length - MAX_MOMENTUM_AWAY_BATCH);
    }
  }
  function getPendingTelemetryCount() {
    return (pendingRetryBatch ? 1 : 0) + pendingMicroGlances.length + pendingNeutralPauses.length + pendingAppOpenDelta + pendingLessonOpens;
  }
  function clearDebounceTimer() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }
  function clearBootTimer() {
    if (bootTimer !== null) {
      clearTimeout(bootTimer);
      bootTimer = null;
    }
  }
  function scheduleDebouncedFlush() {
    if (signal.aborted || pendingBuffer.length === 0) return;
    clearDebounceTimer();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!signal.aborted) {
        void flushNow();
      }
    }, debounceMs);
    debounceTimer.unref?.();
  }
  async function flushNow() {
    if (signal.aborted || flushing || pendingBuffer.length === 0) return false;
    clearDebounceTimer();
    flushing = true;
    const batch = pendingBuffer.splice(0, MAX_MOMENTUM_AWAY_BATCH);
    let ok = false;
    try {
      ok = await options.onFlush(batch);
    } catch {
      ok = false;
    } finally {
      flushing = false;
    }
    if (!ok) {
      pendingBuffer = [...batch, ...pendingBuffer];
      if (pendingBuffer.length > MAX_MOMENTUM_AWAY_INTERVALS) {
        pendingBuffer.splice(0, pendingBuffer.length - MAX_MOMENTUM_AWAY_INTERVALS);
      }
    } else if (pendingBuffer.length > 0 && !signal.aborted) {
      void flushNow();
    }
    return ok;
  }
  async function flushTelemetryNow() {
    if (signal.aborted || flushingTelemetry || !options.onFlushTelemetry || getPendingTelemetryCount() === 0) {
      return false;
    }
    clearBootTimer();
    flushingTelemetry = true;
    let batch;
    if (pendingRetryBatch !== null) {
      batch = pendingRetryBatch;
      pendingRetryBatch = null;
    } else {
      const micro = pendingMicroGlances.splice(0, MAX_MOMENTUM_AWAY_BATCH);
      const neutral = pendingNeutralPauses.splice(0, MAX_MOMENTUM_AWAY_BATCH);
      const appDelta = Math.min(10, pendingAppOpenDelta);
      const lessonDelta = Math.min(MAX_MOMENTUM_AWAY_BATCH, pendingLessonOpens);
      pendingAppOpenDelta -= appDelta;
      pendingLessonOpens -= lessonDelta;
      batch = {
        batchId: generateOpaqueId().slice(0, 64),
        ...micro.length > 0 ? { microGlances: micro } : {},
        ...neutral.length > 0 ? { neutralPauses: neutral } : {},
        ...appDelta > 0 ? { appOpenDelta: appDelta, ...options.bootId ? { bootId: options.bootId } : {} } : {},
        ...lessonDelta > 0 ? { lessonOpenDelta: lessonDelta } : {}
      };
    }
    let ok = false;
    try {
      ok = await options.onFlushTelemetry(batch);
    } catch {
      ok = false;
    } finally {
      flushingTelemetry = false;
    }
    if (!ok) {
      pendingRetryBatch = batch;
    } else if (getPendingTelemetryCount() > 0 && !signal.aborted) {
      void flushTelemetryNow();
    }
    return ok;
  }
  function evaluateState() {
    if (signal.aborted) return;
    const path = safePathname();
    const nextChatId = parseChatIdFromPathname(path);
    const prevActive = isActive;
    const prevChatId = currentChatId;
    lastPath = path;
    currentChatId = nextChatId;
    if (options.onFlushTelemetry && nextChatId !== null && nextChatId !== lastObservedChatId) {
      pendingLessonOpens += 1;
    }
    lastObservedChatId = nextChatId;
    const nextActive = computeNextActive(path, nextChatId);
    isActive = nextActive;
    if (engagedInLesson) {
      const onNeutralFocused = isNeutralCardRoute(path) && isWindowFocused && isDocVisible;
      const isDistractedAway = !nextActive && !onNeutralFocused;
      if (isDistractedAway) {
        if (awayStartMs === null) {
          awayStartMs = nowFn();
        }
      } else if (awayStartMs !== null) {
        const startMs = awayStartMs;
        const endMs = nowFn();
        awayStartMs = null;
        const dur = endMs - startMs;
        if (dur >= MOMENTUM_AWAY_MIN_MS) {
          enqueueInterval({ startMs, endMs });
          scheduleDebouncedFlush();
        } else if (dur >= MOMENTUM_MICRO_GLANCE_MIN_MS) {
          enqueueMicroGlance({ startMs, endMs });
        }
      }
      if (onNeutralFocused) {
        if (neutralStartMs === null) {
          neutralStartMs = nowFn();
        }
      } else if (neutralStartMs !== null) {
        const startMs = neutralStartMs;
        const endMs = nowFn();
        neutralStartMs = null;
        if (endMs - startMs >= MOMENTUM_AWAY_MIN_MS) {
          enqueueNeutralPause({ startMs, endMs });
          void flushTelemetryNow();
        }
      }
    }
    if (prevActive !== nextActive || prevChatId !== nextChatId) {
      options.onActiveChange?.(nextActive, nextChatId);
    }
  }
  if (win && typeof win.addEventListener === "function") {
    win.addEventListener(
      "blur",
      () => {
        isWindowFocused = false;
        evaluateState();
      },
      { signal }
    );
    win.addEventListener(
      "focus",
      () => {
        isWindowFocused = true;
        evaluateState();
      },
      { signal }
    );
    win.addEventListener("popstate", () => evaluateState(), { signal });
    win.addEventListener("hashchange", () => evaluateState(), { signal });
    win.addEventListener(
      "pagehide",
      () => {
        if (awayStartMs !== null) {
          const startMs = awayStartMs;
          const endMs = nowFn();
          awayStartMs = null;
          const dur = endMs - startMs;
          if (dur >= MOMENTUM_AWAY_MIN_MS) {
            enqueueInterval({ startMs, endMs });
          } else if (dur >= MOMENTUM_MICRO_GLANCE_MIN_MS) {
            enqueueMicroGlance({ startMs, endMs });
          }
        }
        if (neutralStartMs !== null) {
          const startMs = neutralStartMs;
          const endMs = nowFn();
          neutralStartMs = null;
          if (endMs - startMs >= MOMENTUM_AWAY_MIN_MS) {
            enqueueNeutralPause({ startMs, endMs });
          }
        }
        if (pendingBuffer.length > 0) {
          void flushNow();
        }
        if (getPendingTelemetryCount() > 0) {
          void flushTelemetryNow();
        }
      },
      { signal }
    );
    if (win.navigation && typeof win.navigation.addEventListener === "function") {
      win.navigation.addEventListener("navigatesuccess", () => evaluateState(), { signal });
    }
  }
  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener(
      "visibilitychange",
      () => {
        isDocVisible = typeof doc.visibilityState === "string" ? doc.visibilityState !== "hidden" : true;
        evaluateState();
      },
      { signal }
    );
  }
  if (routePollMs > 0) {
    routePollTimer = setInterval(() => {
      if (signal.aborted || !isDocVisible) return;
      const p = safePathname();
      if (p !== lastPath) {
        evaluateState();
      }
    }, routePollMs);
    routePollTimer.unref?.();
  }
  if (safetyFlushMs > 0) {
    safetyTimer = setInterval(() => {
      if (signal.aborted) return;
      if (pendingBuffer.length > 0) {
        void flushNow();
      }
      if (getPendingTelemetryCount() > 0) {
        void flushTelemetryNow();
      }
    }, safetyFlushMs);
    safetyTimer.unref?.();
  }
  if (options.onFlushTelemetry && bootTelemetryDelayMs > 0 && getPendingTelemetryCount() > 0) {
    bootTimer = setTimeout(() => {
      bootTimer = null;
      if (!signal.aborted) {
        void flushTelemetryNow();
      }
    }, bootTelemetryDelayMs);
    bootTimer.unref?.();
  }
  const dispose = () => {
    abortController.abort();
    clearDebounceTimer();
    clearBootTimer();
    if (routePollTimer !== null) {
      clearInterval(routePollTimer);
      routePollTimer = null;
    }
    if (safetyTimer !== null) {
      clearInterval(safetyTimer);
      safetyTimer = null;
    }
  };
  return {
    getIsActive: () => isActive,
    getCurrentChatId: () => currentChatId,
    getEngaged: () => engagedInLesson,
    getPendingCount: () => pendingBuffer.length,
    getPendingTelemetryCount,
    checkRouteNow: evaluateState,
    flushNow,
    flushTelemetryNow,
    dispose
  };
}
function renderMomentumCompactBar(snap) {
  const isGodlike = !snap.paused && snap.tier.id === "godlike";
  const wrapper = createEl("div", {
    className: `ep-mom-today-bar${isGodlike ? " ep-mom-today-bar-godlike" : ""}${snap.isOvercharged ? " ep-mom-today-bar-overcharge" : ""}`,
    attrs: { "data-ep-momentum-bar": "true" }
  });
  const mainRow = createEl("div", { className: "ep-mom-today-row" });
  const left = createEl("div", { className: "ep-mom-today-left" });
  left.appendChild(createEl("span", { className: "ep-mom-micro-label", text: "MAI TEMP\xD3" }));
  const multEl = createEl("span", {
    className: `ep-mom-today-mult ep-tabular${isGodlike ? " ep-mom-godlike-text" : ""}`,
    text: snap.paused ? MOMENTUM_PAUSED_LABEL : formatMultiplier(snap.paceMultiplier)
  });
  multEl.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
  left.appendChild(multEl);
  const tierBadge = createEl("span", {
    className: "ep-mom-tier-badge",
    text: snap.paused ? MOMENTUM_PAUSED_LABEL : snap.tier.fullLabel
  });
  tierBadge.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
  tierBadge.style.borderColor = snap.paused ? "var(--border)" : snap.tier.accent;
  left.appendChild(tierBadge);
  const streakBadge = createStreakBadge(snap.cleanStreak);
  if (streakBadge) left.appendChild(streakBadge);
  mainRow.appendChild(left);
  const center = createEl("div", { className: "ep-mom-today-center" });
  const pctRow = createEl("div", { className: "ep-mom-today-pct-row" });
  pctRow.appendChild(
    createEl("span", {
      className: `ep-mom-today-pct ep-tabular${snap.isOvercharged ? " ep-mom-bonus-text" : ""}`,
      text: snap.isOvercharged ? `${snap.todayProgressPct}% \xB7 B\xF3nusz` : `${snap.todayProgressPct}%`
    })
  );
  pctRow.appendChild(
    createEl("span", {
      className: "ep-muted ep-small ep-tabular",
      text: `${Math.round(snap.activeMinutes)} / ${snap.todayTargetMinutes} p`
    })
  );
  center.append(pctRow, buildTodayBarElement(snap, { compact: true }));
  mainRow.appendChild(center);
  const readinessText = formatExamReadinessLine(snap);
  if (readinessText) {
    mainRow.appendChild(
      createEl("div", {
        className: "ep-mom-today-readiness ep-muted ep-small ep-tabular",
        text: readinessText
      })
    );
  }
  wrapper.appendChild(mainRow);
  const focus = snap.focus;
  if (focus) {
    wrapper.appendChild(
      createEl("div", {
        className: "ep-mom-focus-summary ep-muted ep-small ep-tabular",
        text: `F\xF3kuszblokk: ${Math.round(focus.currentFocusBlockMinutes)} p \xB7 Legjobb ma: ${Math.round(focus.longestFocusBlockMinutes)} p \xB7 ${focus.interruptionCount} ablakv\xE1lt\xE1s`,
        attrs: { "data-ep-momentum-focus-summary": "true" }
      })
    );
  }
  if (snap.helperFriction.active && snap.helperFriction.message) {
    wrapper.appendChild(
      createEl("div", {
        className: "ep-mom-friction-line",
        text: snap.helperFriction.message
      })
    );
  }
  return wrapper;
}
function createInitialPlaceholderSnapshot() {
  return {
    studyDay: "",
    computedAtMs: Date.now(),
    activeChatId: null,
    paused: false,
    soundEnabled: false,
    pillHidden: false,
    isWarmup: true,
    hasActiveExams: false,
    activeMinutes: 0,
    todayTargetMinutes: 90,
    todayProgressTEU: 0,
    paceProgressTEU: 0,
    todayTargetTEU: 1.5,
    todayProgressPct: 0,
    todayRingPct: 0,
    isOvercharged: false,
    activeVelocity: 0,
    baselineVelocity: 1.33,
    requiredExamVelocity: null,
    historicalVelocity: 1.33,
    vsPersonalPct: null,
    checkAccuracyFactor: 1,
    passedChecks: 0,
    totalChecks: 0,
    cleanStreak: 0,
    paceMultiplier: 1,
    pacePct: 100,
    tier: MOMENTUM_TIERS.normal,
    pillLabel: formatPillLabel(0, 1, 100, false),
    examReadinessPct: null,
    todayDeltaPct: null,
    helperFriction: { active: false, minutes: 0, message: null },
    focus: { ...EMPTY_FOCUS }
  };
}
function popoverDisplaySignature(snap, busy) {
  const f = snap.focus ?? EMPTY_FOCUS;
  const ext = snap.externalCardsToday;
  return JSON.stringify([
    snap.paused,
    snap.soundEnabled,
    snap.pillHidden,
    snap.isWarmup,
    snap.paceMultiplier,
    snap.pacePct,
    snap.tier.id,
    snap.todayProgressPct,
    snap.todayRingPct,
    snap.isOvercharged,
    Math.round(snap.activeMinutes),
    snap.todayTargetMinutes,
    formatTodayRealityLine(snap),
    snap.cleanStreak,
    snap.examReadinessPct,
    snap.todayDeltaPct,
    snap.passedChecks,
    snap.totalChecks,
    snap.helperFriction.active,
    snap.helperFriction.minutes,
    snap.helperFriction.message,
    Math.round(f.longestFocusBlockMinutes),
    f.interruptionCount,
    ext?.reviewedCount ?? 0,
    ext?.dueCount ?? 0,
    ext?.relearningCount ?? 0,
    ext?.againCount ?? 0,
    busy
  ]);
}
function setCssVar(el, name, value) {
  if (typeof el.style?.setProperty === "function") {
    el.style.setProperty(name, value);
  } else if (el.style) {
    el.style[name] = value;
  }
}
function registerMomentumTopBar(ctx, options = {}) {
  const nowFn = options.now ?? (() => Date.now());
  const liveTickMs = options.liveTickMs ?? LIVE_PILL_TICK_MS;
  const clockTickMs = options.clockTickMs ?? POPOVER_CLOCK_TICK_MS;
  const stateChangeDebounceMs = options.stateChangeDebounceMs ?? STATE_CHANGE_HYDRATE_DEBOUNCE_MS;
  const registerSidebarWidget = ctx.registerSidebarWidget;
  const useSidebarWidget = typeof registerSidebarWidget === "function";
  let baseSnapshot = createInitialPlaceholderSnapshot();
  let displaySnapshot = baseSnapshot;
  let hasHydrated = false;
  let openDialogHandle = null;
  let openDialogContainer = null;
  let openDialogSignal = null;
  let openDialogRenderAbort = null;
  let activeDialogChatId = null;
  let openClockEl = null;
  let openLiveDotEl = null;
  let openClockTimer = null;
  let sidebarMountToken = 0;
  let sidebarContainer = null;
  let sidebarSignal = null;
  let sidebarRenderedMode = null;
  let sidebarClockTimer = null;
  let sidebarRefs = null;
  let sidebarStealthBtn = null;
  let lastRenderedPopoverSig = "";
  let actionBusy = false;
  let pendingWaveHighlight = false;
  let pendingOdometerFrom = null;
  let stateChangeHydrateTimer = null;
  const thinkingChatIds = /* @__PURE__ */ new Set();
  const loadMomentumSound = async (cue) => {
    if (ctx.signal.aborted) return null;
    try {
      return await ctx.call("read-momentum-sound", { cue });
    } catch {
      return null;
    }
  };
  const safeGetPathname = () => {
    try {
      return typeof ctx.app?.pathname === "function" ? ctx.app.pathname() : "";
    } catch {
      return "";
    }
  };
  let activeRouteChatId = parseChatIdFromPathname(safeGetPathname());
  function isCurrentChatAiThinking() {
    const activeId = activeRouteChatId ?? activeDialogChatId ?? baseSnapshot.activeChatId;
    return activeId !== null && thinkingChatIds.has(activeId);
  }
  let pillAction = null;
  let unregisterAction = () => void 0;
  let unregisterPlacement = () => void 0;
  if (!useSidebarWidget) {
    pillAction = {
      id: "exam-planner-momentum",
      name: displaySnapshot.pillLabel,
      icon: buildProgressRingSvg(displaySnapshot.todayRingPct, displaySnapshot.tier.accent),
      run: (actionCtx) => {
        if (baseSnapshot.pillHidden) {
          void runMomentumUpdate({
            action: "toggle-hidden",
            pillHidden: false,
            activeChatId: resolveActiveChatId(ctx, actionCtx)
          });
          return;
        }
        openPopover(actionCtx);
      }
    };
    unregisterAction = ctx.registerAction(pillAction);
    unregisterPlacement = ctx.placeAction({
      id: "exam-planner-momentum-top-bar",
      actionId: "exam-planner-momentum",
      location: "top-bar",
      sessions: ["teaching", "practice"]
    });
  }
  function clearOpenClockTimer() {
    if (openClockTimer !== null) {
      clearInterval(openClockTimer);
      openClockTimer = null;
    }
    openClockEl = null;
    openLiveDotEl = null;
  }
  function stopSidebarClockTimer() {
    if (sidebarClockTimer !== null) {
      clearInterval(sidebarClockTimer);
      sidebarClockTimer = null;
    }
  }
  function clearSidebarMount(expectedToken) {
    if (expectedToken !== void 0 && expectedToken !== sidebarMountToken) return;
    stopSidebarClockTimer();
    sidebarContainer = null;
    sidebarSignal = null;
    sidebarRenderedMode = null;
    sidebarRefs = null;
    sidebarStealthBtn = null;
  }
  function cancelStateChangeHydrate() {
    if (stateChangeHydrateTimer !== null) {
      clearTimeout(stateChangeHydrateTimer);
      stateChangeHydrateTimer = null;
    }
  }
  function updateOpenClockDom() {
    if (!openClockEl || !openDialogSignal || openDialogSignal.aborted) return;
    const clockState = computeLiveFocusClockSeconds(baseSnapshot, nowFn(), {
      isAiThinking: isCurrentChatAiThinking(),
      isActive: telemetry.getIsActive()
    });
    openClockEl.textContent = formatFocusClockHuman(clockState.totalSeconds);
    if (openLiveDotEl) {
      openLiveDotEl.className = `ep-mom-live-dot${clockState.isLiveTicking ? "" : " ep-mom-live-dot-frozen"}`;
    }
  }
  function updateSidebarClockDom() {
    if (!sidebarRefs || !sidebarSignal || sidebarSignal.aborted || displaySnapshot.pillHidden) return;
    const clockState = computeLiveFocusClockSeconds(baseSnapshot, nowFn(), {
      isAiThinking: isCurrentChatAiThinking(),
      isActive: telemetry.getIsActive()
    });
    sidebarRefs.clockEl.textContent = formatFocusClockMMSS(clockState.totalSeconds);
    sidebarRefs.liveDot.className = `ep-mom-live-dot${clockState.isLiveTicking ? "" : " ep-mom-live-dot-frozen"}`;
  }
  function ensureSidebarClockTimer() {
    if (sidebarClockTimer !== null || clockTickMs <= 0) return;
    if (!sidebarContainer || !sidebarSignal || sidebarSignal.aborted) return;
    if (displaySnapshot.pillHidden) return;
    sidebarClockTimer = setInterval(updateSidebarClockDom, clockTickMs);
    sidebarClockTimer.unref?.();
  }
  function syncSidebarBusyState() {
    if (sidebarRefs) {
      sidebarRefs.triggerBtn.disabled = actionBusy;
      sidebarRefs.hideBtn.disabled = actionBusy;
    }
    if (sidebarStealthBtn) {
      sidebarStealthBtn.disabled = actionBusy;
    }
  }
  const bootId = options.bootId ?? resolveTabBootId(options.sessionStorageTarget);
  const bootTelemetryDelayMs = options.bootTelemetryDelayMs ?? BOOT_TELEMETRY_DELAY_MS;
  const telemetry = createFocusTelemetryTracker({
    getPathname: safeGetPathname,
    now: nowFn,
    windowTarget: options.windowTarget,
    documentTarget: options.documentTarget,
    debounceMs: options.awayDebounceMs,
    safetyFlushMs: options.awaySafetyFlushMs,
    routePollMs: options.routePollMs,
    bootId,
    bootTelemetryDelayMs,
    isPaused: () => baseSnapshot.paused,
    onFlush: async (intervals) => {
      if (ctx.signal.aborted || intervals.length === 0) return false;
      try {
        const snap = await ctx.call("update-momentum-state", {
          action: "record-away",
          awayIntervals: intervals,
          activeChatId: activeDialogChatId ?? activeRouteChatId ?? baseSnapshot.activeChatId
        });
        if (!ctx.signal.aborted && isMomentumSnapshot(snap)) {
          applySnapshot(snap);
        }
        return true;
      } catch {
        return false;
      }
    },
    onFlushTelemetry: async (batch) => {
      if (ctx.signal.aborted) return false;
      try {
        const snap = await ctx.call("update-momentum-state", {
          action: "record-telemetry",
          ...batch,
          activeChatId: activeDialogChatId ?? activeRouteChatId ?? baseSnapshot.activeChatId
        });
        if (!ctx.signal.aborted && isMomentumSnapshot(snap)) {
          applySnapshot(snap);
        }
        return true;
      } catch {
        return false;
      }
    },
    onActiveChange: (_nextActive, nextChatId) => {
      if (nextChatId !== activeRouteChatId && activeRouteChatId !== null) {
        thinkingChatIds.delete(activeRouteChatId);
      }
      activeRouteChatId = nextChatId;
      updateOpenClockDom();
      updateSidebarClockDom();
    }
  });
  function updatePillChrome(snap) {
    if (!pillAction) return;
    if (snap.pillHidden) {
      pillAction.name = "";
      pillAction.icon = buildStealthRingSvg();
    } else {
      pillAction.name = snap.pillLabel;
      pillAction.icon = buildProgressRingSvg(snap.todayRingPct, snap.tier.accent, {
        isGodlike: !snap.paused && snap.tier.id === "godlike",
        isOvercharged: snap.isOvercharged,
        hasFriction: snap.helperFriction.active,
        paused: snap.paused
      });
    }
    ctx.refreshActions();
  }
  function createSidebarExpandedRefs(signal) {
    const card = createEl("div", { className: "ep-mom-sb-card" });
    const triggerBtn = createEl("button", {
      className: "ep-mom-sb-trigger",
      attrs: {
        type: "button",
        "data-ep-momentum-sidebar": "true",
        "aria-label": "Napi temp\xF3 \xE9s halad\xE1s megnyit\xE1sa"
      }
    });
    triggerBtn.addEventListener(
      "click",
      () => {
        if (actionBusy) return;
        openPopover();
      },
      { signal }
    );
    const head = createEl("div", { className: "ep-mom-sb-head" });
    const ring = createEl("div", {
      className: "ep-mom-sb-ring",
      attrs: { "aria-hidden": "true", "data-ep-momentum-sidebar-ring": "true" }
    });
    const ringHole = createEl("span", {
      className: "ep-mom-sb-ring-hole",
      attrs: { "aria-hidden": "true" }
    });
    const frictionDot = createEl("span", {
      className: "ep-mom-sb-friction-dot",
      attrs: {
        "aria-hidden": "true",
        "data-ep-momentum-sidebar-friction": "true",
        "data-active": "false"
      }
    });
    frictionDot.style.display = "none";
    ring.append(ringHole, frictionDot);
    const idCol = createEl("div", { className: "ep-mom-sb-id" });
    const multEl = createEl("span", {
      className: "ep-mom-sb-mult ep-tabular",
      attrs: { "data-ep-momentum-sidebar-mult": "true" }
    });
    const tierBadge = createEl("span", {
      className: "ep-mom-tier-badge ep-mom-sb-tier",
      attrs: { "data-ep-momentum-sidebar-tier": "normal" }
    });
    idCol.append(multEl, tierBadge);
    head.append(ring, idCol);
    const progress = createEl("div", { className: "ep-mom-sb-progress" });
    const stat = createEl("div", { className: "ep-mom-sb-stat ep-tabular" });
    const pctEl = createEl("span", { attrs: { "data-ep-momentum-sidebar-pct": "true" } });
    const minutesEl = createEl("span", {
      className: "ep-muted",
      attrs: { "data-ep-momentum-sidebar-minutes": "true" }
    });
    stat.append(pctEl, minutesEl);
    const barTrack = createEl("div", {
      className: "ep-mom-bar-track ep-mom-bar-track-compact",
      attrs: {
        role: "progressbar",
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-valuenow": "0",
        "aria-label": "Mai c\xE9l halad\xE1s: 0%"
      }
    });
    const barFill = createEl("div", { className: "ep-mom-bar-fill" });
    barTrack.appendChild(barFill);
    progress.append(stat, barTrack);
    const focusRow = createEl("div", {
      className: "ep-mom-sb-focus ep-tabular",
      attrs: { "data-ep-momentum-sidebar-focus": "true" }
    });
    const liveDot = createEl("span", {
      className: "ep-mom-live-dot",
      attrs: { "aria-hidden": "true", "data-ep-momentum-sidebar-live-dot": "true" }
    });
    const clockEl = createEl("span", {
      text: "00:00",
      attrs: { "data-ep-momentum-sidebar-clock": "true" }
    });
    const interruptsEl = createEl("span", {
      className: "ep-muted ep-mom-sb-interrupts",
      attrs: { "data-ep-momentum-sidebar-interrupts": "true" }
    });
    focusRow.append(liveDot, clockEl, interruptsEl);
    const cardsEl = createEl("div", {
      className: "ep-mom-sb-cards ep-muted ep-tabular",
      attrs: { "data-ep-momentum-sidebar-cards": "true" }
    });
    cardsEl.style.display = "none";
    triggerBtn.append(head, progress, focusRow, cardsEl);
    const hideBtn = createEl("button", {
      className: "ep-mom-sb-hide",
      title: "Elrejt\xE9s",
      attrs: {
        type: "button",
        "data-ep-momentum-hide": "true",
        "aria-label": "Elrejt\xE9s"
      }
    });
    hideBtn.appendChild(
      createEl("span", {
        className: "ep-mom-sb-hide-icon",
        attrs: { "aria-hidden": "true" }
      })
    );
    hideBtn.addEventListener(
      "click",
      () => {
        if (actionBusy) return;
        void runMomentumUpdate({
          action: "toggle-hidden",
          pillHidden: true,
          activeChatId: resolveActiveChatId(ctx)
        });
      },
      { signal }
    );
    card.append(triggerBtn, hideBtn);
    return {
      card,
      triggerBtn,
      hideBtn,
      ring,
      frictionDot,
      multEl,
      tierBadge,
      pctEl,
      minutesEl,
      barTrack,
      barFill,
      liveDot,
      clockEl,
      interruptsEl,
      cardsEl
    };
  }
  function createSidebarStealthButton(signal) {
    const btn = createEl("button", {
      className: "ep-mom-sb-stealth",
      title: "Tanul\xE1si temp\xF3 megjelen\xEDt\xE9se",
      attrs: {
        type: "button",
        "data-ep-momentum-stealth": "true",
        "aria-label": "Tanul\xE1si temp\xF3 megjelen\xEDt\xE9se"
      }
    });
    const ring = createEl("span", {
      className: "ep-mom-sb-stealth-ring",
      attrs: { "aria-hidden": "true" }
    });
    ring.appendChild(createEl("span", { className: "ep-mom-sb-stealth-dot" }));
    btn.appendChild(ring);
    btn.addEventListener(
      "click",
      () => {
        if (actionBusy) return;
        void runMomentumUpdate({
          action: "toggle-hidden",
          pillHidden: false,
          activeChatId: resolveActiveChatId(ctx)
        });
      },
      { signal }
    );
    return btn;
  }
  function syncSidebarWidget(snap) {
    if (!useSidebarWidget || !sidebarContainer || !sidebarSignal || sidebarSignal.aborted) return;
    if (snap.pillHidden) {
      stopSidebarClockTimer();
      if (sidebarRenderedMode !== "stealth" || !sidebarStealthBtn) {
        const stealthBtn = createSidebarStealthButton(sidebarSignal);
        sidebarRefs = null;
        sidebarStealthBtn = stealthBtn;
        sidebarRenderedMode = "stealth";
        sidebarContainer.replaceChildren(stealthBtn);
      }
      sidebarStealthBtn.disabled = actionBusy;
      return;
    }
    if (sidebarRenderedMode !== "expanded" || !sidebarRefs) {
      const refs2 = createSidebarExpandedRefs(sidebarSignal);
      sidebarStealthBtn = null;
      sidebarRefs = refs2;
      sidebarRenderedMode = "expanded";
      sidebarContainer.replaceChildren(refs2.card);
    }
    const refs = sidebarRefs;
    const isGodlike = !snap.paused && snap.tier.id === "godlike";
    const clampedRingPct = Math.min(
      100,
      Math.max(0, Number.isFinite(snap.todayRingPct) ? Math.round(snap.todayRingPct) : 0)
    );
    const ringColor = snap.paused ? "var(--muted-foreground)" : isGodlike || snap.isOvercharged ? GOLD_ACCENT : snap.tier.accent;
    const ringDeg = `${Number((clampedRingPct * 3.6).toFixed(1))}deg`;
    refs.card.className = `ep-mom-sb-card${isGodlike ? " ep-mom-sb-card-godlike" : ""}${snap.isOvercharged ? " ep-mom-sb-card-overcharge" : ""}${snap.paused ? " ep-mom-sb-card-paused" : ""}`;
    setCssVar(refs.ring, "--ep-ring-deg", ringDeg);
    setCssVar(refs.ring, "--ep-ring-color", ringColor);
    refs.frictionDot.style.display = snap.helperFriction.active ? "" : "none";
    refs.frictionDot.setAttribute("data-active", snap.helperFriction.active ? "true" : "false");
    refs.multEl.className = `ep-mom-sb-mult ep-tabular${isGodlike ? " ep-mom-godlike-text" : ""}`;
    refs.multEl.textContent = snap.paused ? MOMENTUM_PAUSED_LABEL : formatMultiplier(snap.paceMultiplier);
    refs.multEl.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
    refs.tierBadge.className = `ep-mom-tier-badge ep-mom-sb-tier${isGodlike ? " ep-mom-tier-godlike" : ""}`;
    refs.tierBadge.textContent = snap.paused ? MOMENTUM_PAUSED_LABEL : snap.tier.fullLabel;
    refs.tierBadge.setAttribute("data-ep-momentum-sidebar-tier", snap.tier.id);
    refs.tierBadge.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
    refs.tierBadge.style.borderColor = snap.paused ? "var(--border)" : snap.tier.accent;
    refs.pctEl.className = snap.isOvercharged ? "ep-mom-bonus-text" : "";
    refs.pctEl.textContent = snap.isOvercharged ? `${snap.todayProgressPct}% \xB7 B\xF3nusz` : `${snap.todayProgressPct}%`;
    refs.minutesEl.textContent = ` \xB7 ${Math.round(snap.activeMinutes)} / ${snap.todayTargetMinutes} p`;
    refs.barTrack.className = `ep-mom-bar-track ep-mom-bar-track-compact${snap.isOvercharged ? " ep-mom-bar-overcharge" : ""}`;
    refs.barTrack.setAttribute("aria-valuenow", String(clampedRingPct));
    refs.barTrack.setAttribute("aria-label", `Mai c\xE9l halad\xE1s: ${snap.todayProgressPct}%`);
    refs.barFill.className = `ep-mom-bar-fill${isGodlike ? " ep-mom-bar-godlike" : ""}${snap.isOvercharged ? " ep-mom-bar-fill-overcharge" : ""}`;
    refs.barFill.style.width = `${clampedRingPct}%`;
    refs.barFill.style.backgroundColor = ringColor;
    const focus = snap.focus ?? EMPTY_FOCUS;
    refs.interruptsEl.textContent = ` \xB7 ${focus.interruptionCount} ablakv\xE1lt\xE1s`;
    const externalCardsLine = formatMomentumExternalCardsLine(snap.externalCardsToday);
    refs.cardsEl.textContent = externalCardsLine ?? "";
    refs.cardsEl.style.display = externalCardsLine ? "" : "none";
    refs.triggerBtn.disabled = actionBusy;
    refs.hideBtn.disabled = actionBusy;
    updateSidebarClockDom();
    ensureSidebarClockTimer();
  }
  function renderPopoverContent(animateHero) {
    if (!openDialogContainer || !openDialogSignal || openDialogSignal.aborted) return;
    openDialogRenderAbort?.abort();
    openDialogRenderAbort = new AbortController();
    const renderSignal = openDialogRenderAbort.signal;
    const snap = displaySnapshot;
    const focus = snap.focus ?? EMPTY_FOCUS;
    const isGodlike = !snap.paused && snap.tier.id === "godlike";
    const root = createEl("div", {
      className: "ep-mom-dialog",
      attrs: { "data-ep-momentum-popover": "true" }
    });
    const hero = createEl("div", { className: "ep-mom-hero" });
    const labelRow = createEl("div", { className: "ep-mom-label-row" });
    labelRow.appendChild(
      createEl("span", {
        className: "ep-mom-micro-label",
        text: snap.paused ? "NAPI TEMP\xD3 \xB7 SZ\xDCNET" : "NAPI TEMP\xD3"
      })
    );
    const streakEl = createStreakBadge(snap.cleanStreak);
    if (streakEl) labelRow.appendChild(streakEl);
    hero.appendChild(labelRow);
    const heroRow = createEl("div", { className: "ep-mom-hero-row" });
    const multEl = createEl("span", {
      className: `ep-mom-hero-mult ep-tabular${isGodlike ? " ep-mom-godlike-text" : ""}`,
      text: snap.paused ? MOMENTUM_PAUSED_LABEL : formatMultiplier(snap.paceMultiplier),
      attrs: { "data-ep-momentum-multiplier": "true" }
    });
    multEl.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
    heroRow.appendChild(multEl);
    const tierBadge = createEl("span", {
      className: `ep-mom-tier-badge ep-mom-tier-badge-lg${isGodlike ? " ep-mom-tier-godlike" : ""}`,
      text: snap.paused ? MOMENTUM_PAUSED_LABEL : snap.tier.fullLabel,
      attrs: { "data-ep-momentum-tier": snap.tier.id }
    });
    tierBadge.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
    tierBadge.style.borderColor = snap.paused ? "var(--border)" : snap.tier.accent;
    heroRow.appendChild(tierBadge);
    hero.appendChild(heroRow);
    if (!snap.paused && (animateHero || pendingOdometerFrom !== null)) {
      const startVal = pendingOdometerFrom ?? Math.max(0, snap.paceMultiplier - 0.35);
      pendingOdometerFrom = null;
      animateMultiplierOdometer(multEl, startVal, snap.paceMultiplier, renderSignal);
    }
    const barBlock = createEl("div", { className: "ep-mom-bar-block" });
    const barHead = createEl("div", { className: "ep-mom-bar-head" });
    barHead.appendChild(createEl("span", { className: "ep-mom-micro-label", text: "MAI C\xC9L" }));
    const barStat = createEl("span", { className: "ep-mom-bar-stat ep-tabular" });
    barStat.appendChild(
      createEl("span", {
        className: snap.isOvercharged ? "ep-mom-bonus-text" : "",
        text: snap.isOvercharged ? `${snap.todayProgressPct}% \xB7 B\xF3nusz` : `${snap.todayProgressPct}%`,
        attrs: { "data-ep-momentum-today-pct": "true" }
      })
    );
    barStat.appendChild(
      createEl("span", {
        className: "ep-muted ep-small",
        text: ` \xB7 ${Math.round(snap.activeMinutes)} / ${snap.todayTargetMinutes} p`
      })
    );
    barHead.appendChild(barStat);
    barBlock.append(barHead, buildTodayBarElement(snap, { waveHighlight: pendingWaveHighlight }));
    pendingWaveHighlight = false;
    const realityLine = formatTodayRealityLine(snap);
    if (realityLine) {
      barBlock.appendChild(
        createEl("div", {
          className: "ep-mom-reality-line ep-muted ep-small ep-tabular",
          text: realityLine,
          attrs: { "data-ep-momentum-reality": "true" }
        })
      );
    }
    if (snap.isWarmup) {
      barBlock.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: "Bemeleg\xEDt\xE9s \u2014 az els\u0151 tanul\xE1si blokk ut\xE1n indul az \xE9l\u0151 temp\xF3m\xE9r\xE9s."
        })
      );
    }
    hero.appendChild(barBlock);
    root.appendChild(hero);
    if (snap.examReadinessPct !== null) {
      const readinessClamped = Math.max(
        0,
        Math.min(100, Number.isFinite(snap.examReadinessPct) ? snap.examReadinessPct : 0)
      );
      const readinessCard = createEl("div", {
        className: "ep-mom-readiness-card",
        attrs: { "data-ep-momentum-readiness": "true" }
      });
      const readinessHead = createEl("div", { className: "ep-mom-readiness-head" });
      readinessHead.appendChild(
        createEl("span", {
          className: "ep-mom-readiness-label",
          text: "Teljes vizsga"
        })
      );
      const readinessValues = createEl("span", { className: "ep-mom-readiness-values ep-tabular" });
      readinessValues.appendChild(
        createEl("span", {
          className: "ep-mom-readiness-pct",
          text: `${snap.examReadinessPct}%`,
          attrs: { "data-ep-momentum-readiness-pct": "true" }
        })
      );
      if (snap.todayDeltaPct !== null && Number.isFinite(snap.todayDeltaPct) && snap.todayDeltaPct > 0.05) {
        readinessValues.appendChild(
          createEl("span", {
            className: "ep-mom-readiness-delta ep-tabular",
            text: `+${formatHuDecimal1(snap.todayDeltaPct)}% ma`,
            attrs: { "data-ep-momentum-readiness-delta": "true" }
          })
        );
      }
      readinessHead.appendChild(readinessValues);
      const readinessTrack = createEl("div", {
        className: "ep-mom-readiness-track",
        attrs: {
          role: "progressbar",
          "aria-valuemin": "0",
          "aria-valuemax": "100",
          "aria-valuenow": String(Math.round(readinessClamped)),
          "aria-label": `Teljes vizsga felk\xE9sz\xFClts\xE9g: ${snap.examReadinessPct}%`
        }
      });
      const readinessFill = createEl("div", {
        className: "ep-mom-readiness-fill",
        attrs: { "data-ep-momentum-readiness-fill": "true" }
      });
      readinessFill.style.width = `${readinessClamped}%`;
      readinessTrack.appendChild(readinessFill);
      readinessCard.append(readinessHead, readinessTrack);
      root.appendChild(readinessCard);
    }
    const metaLines = [];
    const clockState = computeLiveFocusClockSeconds(baseSnapshot, nowFn(), {
      isAiThinking: isCurrentChatAiThinking(),
      isActive: telemetry.getIsActive()
    });
    const focusLine = createEl("div", {
      className: "ep-mom-meta-line ep-mom-focus-line ep-tabular",
      attrs: { "data-ep-momentum-focus-line": "true" }
    });
    const liveDot = createEl("span", {
      className: `ep-mom-live-dot${clockState.isLiveTicking ? "" : " ep-mom-live-dot-frozen"}`,
      attrs: { "aria-hidden": "true", "data-ep-momentum-live-dot": "true" }
    });
    const clockEl = createEl("span", {
      className: "ep-mom-focus-clock",
      text: formatFocusClockHuman(clockState.totalSeconds),
      attrs: { "data-ep-momentum-focus-clock": "true" }
    });
    const bestMin = Math.round(focus.longestFocusBlockMinutes);
    const focusText = createEl("span", { className: "ep-mom-focus-text" });
    focusText.append(
      createEl("span", { text: "F\xF3kusz: " }),
      clockEl,
      createEl("span", { text: ` \xB7 Legjobb ma: ${bestMin} p \xB7 ${focus.interruptionCount} v\xE1lt\xE1s` })
    );
    focusLine.append(liveDot, focusText);
    openClockEl = clockEl;
    openLiveDotEl = liveDot;
    metaLines.push(focusLine);
    if (snap.totalChecks > 0) {
      const rawPct = Number.isFinite(snap.passedChecks) ? snap.passedChecks / snap.totalChecks * 100 : 0;
      const pct = Math.round(Math.max(0, Math.min(100, rawPct)));
      metaLines.push(
        createEl("div", {
          className: "ep-mom-meta-line ep-muted ep-small ep-tabular",
          text: `Ellen\u0151rz\xE9sek ma: ${snap.totalChecks} db \xB7 ${pct}%`,
          attrs: { "data-ep-momentum-checks": "true" }
        })
      );
    }
    const externalCardsLine = formatMomentumExternalCardsLine(snap.externalCardsToday);
    if (externalCardsLine) {
      metaLines.push(
        createEl("div", {
          className: "ep-mom-meta-line ep-muted ep-small ep-tabular",
          text: externalCardsLine,
          attrs: { "data-ep-momentum-external-cards": "true" }
        })
      );
    }
    if (snap.helperFriction.active && snap.helperFriction.message) {
      metaLines.push(
        createEl("div", {
          className: "ep-mom-friction-line",
          text: snap.helperFriction.message,
          attrs: { "data-ep-momentum-friction": "true" }
        })
      );
    }
    if (metaLines.length > 0) {
      root.appendChild(createEl("hr", { className: "ep-mom-divider" }));
      const metaList = createEl("div", { className: "ep-mom-meta-list" });
      for (const line of metaLines) metaList.appendChild(line);
      root.appendChild(metaList);
    }
    root.appendChild(createEl("hr", { className: "ep-mom-divider" }));
    const actions = createEl("div", { className: "ep-mom-actions" });
    const pauseSlot = createEl("span");
    const soundSlot = createEl("span");
    const resetSlot = createEl("span");
    const hideSlot = createEl("span");
    const plannerSlot = createEl("span");
    actions.append(pauseSlot, soundSlot, resetSlot, hideSlot, plannerSlot);
    ctx.ui.mountButton(
      pauseSlot,
      {
        label: snap.paused ? "Folytat\xE1s" : `${MOMENTUM_PAUSED_LABEL} / Pihen\u0151`,
        variant: snap.paused ? "default" : "secondary",
        size: "sm",
        disabled: actionBusy,
        onClick: () => {
          void runMomentumUpdate({
            action: "toggle-pause",
            activeChatId: activeDialogChatId ?? snap.activeChatId
          });
        }
      },
      { signal: renderSignal }
    );
    ctx.ui.mountButton(
      soundSlot,
      {
        label: snap.soundEnabled ? "Hang: Be" : "Hang: Ki",
        variant: "outline",
        size: "sm",
        disabled: actionBusy,
        title: "Hangjelz\xE9s szintv\xE1lt\xE1skor \xE9s napi 100% el\xE9r\xE9sekor",
        onClick: () => {
          const nextSound = !snap.soundEnabled;
          if (nextSound) {
            void playMomentumCue("normal", loadMomentumSound);
          }
          void runMomentumUpdate({
            action: "set-sound",
            soundEnabled: nextSound,
            activeChatId: activeDialogChatId ?? snap.activeChatId
          });
        }
      },
      { signal: renderSignal }
    );
    ctx.ui.mountButton(
      resetSlot,
      {
        label: "Mai m\xE9r\xE9s null\xE1z\xE1sa",
        variant: "ghost",
        size: "sm",
        disabled: actionBusy,
        title: "Mai akt\xEDv id\u0151 \xE9s temp\xF3 null\xE1z\xE1sa ett\u0151l a pillanatt\xF3l",
        onClick: () => {
          void runMomentumUpdate({
            action: "reset-today",
            activeChatId: activeDialogChatId ?? snap.activeChatId
          });
        }
      },
      { signal: renderSignal }
    );
    ctx.ui.mountButton(
      hideSlot,
      {
        label: "Elrejt\xE9s",
        variant: "ghost",
        size: "sm",
        disabled: actionBusy,
        title: useSidebarWidget ? "Oldals\xE1v temp\xF3 k\xE1rtya elrejt\xE9se (h\xE1tt\xE9rm\xE9r\xE9s tov\xE1bb fut)" : "Fels\u0151 temp\xF3 jelv\xE9ny elrejt\xE9se (h\xE1tt\xE9rm\xE9r\xE9s tov\xE1bb fut)",
        onClick: () => {
          const targetChatId = activeDialogChatId ?? snap.activeChatId;
          closePopover();
          void runMomentumUpdate({
            action: "toggle-hidden",
            pillHidden: true,
            activeChatId: targetChatId
          });
        }
      },
      { signal: renderSignal }
    );
    ctx.ui.mountButton(
      plannerSlot,
      {
        label: "Vizsgatervez\u0151",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          closePopover();
          ctx.app.openView("planner");
        }
      },
      { signal: renderSignal }
    );
    root.appendChild(actions);
    lastRenderedPopoverSig = popoverDisplaySignature(snap, actionBusy);
    openDialogContainer.replaceChildren(root);
  }
  function closePopover() {
    clearOpenClockTimer();
    lastRenderedPopoverSig = "";
    openDialogRenderAbort?.abort();
    openDialogRenderAbort = null;
    const handle = openDialogHandle;
    openDialogHandle = null;
    openDialogContainer = null;
    openDialogSignal = null;
    activeDialogChatId = null;
    handle?.dispose();
  }
  function applySnapshot(next, opts = {}) {
    const isLiveProjection = opts.isLiveProjection === true;
    if (hasHydrated && !isLiveProjection) {
      const prev = baseSnapshot;
      const crossedGodlike = prev.tier.id !== "godlike" && next.tier.id === "godlike" && !next.paused;
      const crossedOvercharge = prev.todayProgressPct < 100 && next.todayProgressPct >= 100;
      if (crossedGodlike) {
        pendingOdometerFrom = displaySnapshot.paceMultiplier;
      }
      if (crossedOvercharge) {
        pendingWaveHighlight = true;
      }
      const soundCue = selectMomentumSoundCue(prev, next);
      if (soundCue !== null) {
        void playMomentumCue(soundCue, loadMomentumSound);
      }
    }
    if (!isLiveProjection) {
      hasHydrated = true;
      baseSnapshot = next;
    }
    displaySnapshot = next;
    updatePillChrome(next);
    syncSidebarWidget(next);
    if (openDialogContainer && openDialogSignal && !openDialogSignal.aborted) {
      const nextSig = popoverDisplaySignature(next, actionBusy);
      if (nextSig === lastRenderedPopoverSig && !pendingWaveHighlight && pendingOdometerFrom === null) {
        updateOpenClockDom();
        return;
      }
      renderPopoverContent(false);
    }
  }
  async function hydrate(explicitChatId) {
    if (ctx.signal.aborted) return;
    const chatId = explicitChatId !== void 0 ? explicitChatId : resolveActiveChatId(ctx);
    try {
      const snap = await ctx.call("get-momentum", { activeChatId: chatId });
      if (ctx.signal.aborted) return;
      if (isMomentumSnapshot(snap)) {
        applySnapshot(snap);
      }
    } catch {
    }
  }
  async function runMomentumUpdate(payload) {
    if (actionBusy || ctx.signal.aborted) return;
    actionBusy = true;
    syncSidebarBusyState();
    if (openDialogContainer) renderPopoverContent(false);
    try {
      const snap = await ctx.call("update-momentum-state", payload);
      if (ctx.signal.aborted) return;
      if (isMomentumSnapshot(snap)) {
        applySnapshot(snap);
      }
    } catch {
    } finally {
      actionBusy = false;
      syncSidebarBusyState();
      if (openDialogContainer && openDialogSignal && !openDialogSignal.aborted) {
        renderPopoverContent(false);
      }
    }
  }
  function openPopover(actionCtx) {
    if (ctx.signal.aborted) return;
    if (openDialogHandle) {
      closePopover();
    }
    const targetChatId = resolveActiveChatId(ctx, actionCtx);
    activeDialogChatId = targetChatId;
    openDialogHandle = ctx.ui.openDialog(
      {
        title: "Napi temp\xF3 \xE9s halad\xE1s",
        content: (container, dialogSignal) => {
          openDialogContainer = container;
          openDialogSignal = dialogSignal;
          dialogSignal.addEventListener(
            "abort",
            () => {
              clearOpenClockTimer();
              lastRenderedPopoverSig = "";
              openDialogRenderAbort?.abort();
              openDialogRenderAbort = null;
              openDialogContainer = null;
              openDialogSignal = null;
              openDialogHandle = null;
              activeDialogChatId = null;
            },
            { once: true }
          );
          renderPopoverContent(true);
          if (clockTickMs > 0) {
            openClockTimer = setInterval(updateOpenClockDom, clockTickMs);
            openClockTimer.unref?.();
          }
        },
        onClose: () => {
          clearOpenClockTimer();
          lastRenderedPopoverSig = "";
          openDialogRenderAbort?.abort();
          openDialogRenderAbort = null;
          openDialogContainer = null;
          openDialogSignal = null;
          openDialogHandle = null;
          activeDialogChatId = null;
        }
      },
      { signal: ctx.signal }
    );
    const hasAway = telemetry.getPendingCount() > 0;
    const hasTel = telemetry.getPendingTelemetryCount() > 0;
    if (hasAway || hasTel) {
      void Promise.all([
        hasAway ? telemetry.flushNow() : Promise.resolve(false),
        hasTel ? telemetry.flushTelemetryNow() : Promise.resolve(false)
      ]).then(([awayOk, telOk]) => {
        if (!awayOk && !telOk && !ctx.signal.aborted) {
          void hydrate(targetChatId);
        }
      });
    } else {
      void hydrate(targetChatId);
    }
  }
  const unregisterSidebarWidget = useSidebarWidget ? registerSidebarWidget.call(ctx, {
    id: "exam-planner-momentum-sidebar",
    name: "Tanul\xE1si temp\xF3",
    mount: (container, signal) => {
      if (ctx.signal.aborted || signal.aborted) return;
      sidebarMountToken += 1;
      const myToken = sidebarMountToken;
      stopSidebarClockTimer();
      sidebarRenderedMode = null;
      sidebarRefs = null;
      sidebarStealthBtn = null;
      sidebarContainer = container;
      sidebarSignal = signal;
      signal.addEventListener(
        "abort",
        () => {
          clearSidebarMount(myToken);
        },
        { once: true }
      );
      syncSidebarWidget(displaySnapshot);
      return () => {
        clearSidebarMount(myToken);
      };
    }
  }) : () => void 0;
  const unsubNotif = ctx.onNotification((event) => {
    if (ctx.signal.aborted) return;
    if (event.topic === "momentum-updated" && isMomentumSnapshot(event.data)) {
      cancelStateChangeHydrate();
      applySnapshot(event.data);
    } else if (event.topic === "state-changed") {
      cancelStateChangeHydrate();
      stateChangeHydrateTimer = setTimeout(() => {
        stateChangeHydrateTimer = null;
        if (!ctx.signal.aborted) {
          void hydrate();
        }
      }, stateChangeDebounceMs);
      stateChangeHydrateTimer.unref?.();
    }
  });
  const unsubAppEvent = typeof ctx.onAppEvent === "function" ? ctx.onAppEvent((event) => {
    if (ctx.signal.aborted || !event || typeof event !== "object") return;
    if (event.type === "turn-started" && typeof event.chatId === "string" && event.chatId) {
      thinkingChatIds.add(event.chatId);
      updateOpenClockDom();
      updateSidebarClockDom();
    } else if ((event.type === "turn-settled" || event.type === "record-changed") && typeof event.chatId === "string" && event.chatId) {
      thinkingChatIds.delete(event.chatId);
      updateOpenClockDom();
      updateSidebarClockDom();
    }
  }) : () => void 0;
  const unsubResync = ctx.onResync(() => {
    thinkingChatIds.clear();
    updateOpenClockDom();
    updateSidebarClockDom();
    void hydrate();
  });
  let liveTickTimer = null;
  if (liveTickMs > 0) {
    liveTickTimer = setInterval(() => {
      if (ctx.signal.aborted || !hasHydrated) return;
      if (baseSnapshot.pillHidden) return;
      const projected = projectLiveMomentum(baseSnapshot, nowFn(), {
        isAiThinking: isCurrentChatAiThinking(),
        isActive: telemetry.getIsActive()
      });
      if (projected === displaySnapshot) return;
      if (projected.pillLabel === displaySnapshot.pillLabel && projected.todayRingPct === displaySnapshot.todayRingPct && projected.activeMinutes === displaySnapshot.activeMinutes && projected.focus.currentFocusBlockMinutes === displaySnapshot.focus.currentFocusBlockMinutes && projected.focus.longestFocusBlockMinutes === displaySnapshot.focus.longestFocusBlockMinutes) {
        return;
      }
      applySnapshot(projected, { isLiveProjection: true });
    }, liveTickMs);
    liveTickTimer.unref?.();
  }
  void hydrate();
  const dispose = () => {
    if (liveTickTimer !== null) {
      clearInterval(liveTickTimer);
      liveTickTimer = null;
    }
    cancelStateChangeHydrate();
    clearSidebarMount();
    telemetry.dispose();
    closePopover();
    unsubAppEvent();
    unsubResync();
    unsubNotif();
    unregisterSidebarWidget();
    unregisterPlacement();
    unregisterAction();
  };
  return {
    dispose,
    getLatestSnapshot: () => displaySnapshot
  };
}

// src/settings.ts
var AUTO_MODEL_VALUE = "__auto__";
function encodeModelValue(ref) {
  if (!ref) return AUTO_MODEL_VALUE;
  return `${ref.provider}::${ref.id}`;
}
function decodeModelValue(raw) {
  if (!raw || raw === AUTO_MODEL_VALUE) return null;
  const sep = raw.indexOf("::");
  if (sep <= 0 || sep >= raw.length - 2) return null;
  return {
    provider: raw.slice(0, sep),
    id: raw.slice(sep + 2)
  };
}
function registerExamPlannerSettings(ctx) {
  const unregister = ctx.registerSettings((container, signal) => {
    let data = null;
    let practiceSettings = { ...DEFAULT_PRACTICE_SETTINGS };
    let errorText = null;
    let infoText = null;
    let renderAbort = null;
    const buildSchema = (loaded) => {
      const defaultLabel = loaded.effectiveDefault ? `Automatikus (${loaded.effectiveDefault.label})` : "Automatikus (er\u0151s slot \u2192 alap\xE9rtelmezett \u2192 olcs\xF3)";
      const options = [
        { value: AUTO_MODEL_VALUE, label: defaultLabel },
        ...loaded.models.map((m) => {
          const tag = m.isStrongSlot ? " \xB7 er\u0151s slot" : m.isCheapSlot ? " \xB7 olcs\xF3 slot" : "";
          return {
            value: encodeModelValue({ provider: m.provider, id: m.id }),
            label: `${m.name} (${m.provider}/${m.id})${tag}`
          };
        })
      ];
      const currentVal = encodeModelValue(loaded.aiSettings.extractorModel);
      if (loaded.aiSettings.extractorModel !== null && !options.some((opt) => opt.value === currentVal)) {
        options.push({
          value: currentVal,
          label: `${loaded.aiSettings.extractorModel.provider}/${loaded.aiSettings.extractorModel.id} (nem el\xE9rhet\u0151)`
        });
      }
      const retentionOptions = [
        { value: "0.85", label: "85% (laz\xE1bb \xFCtemez\xE9s)" },
        { value: "0.9", label: "90% (aj\xE1nlott)" },
        { value: "0.93", label: "93% (szigor\xFAbb)" },
        { value: "0.95", label: "95% (vizsga-f\xF3kusz)" }
      ];
      const currentRetentionVal = String(Number(practiceSettings.targetRetention.toFixed(2)));
      if (!retentionOptions.some((opt) => opt.value === currentRetentionVal)) {
        retentionOptions.push({
          value: currentRetentionVal,
          label: `${Math.round(practiceSettings.targetRetention * 100)}%`
        });
      }
      return {
        rows: [
          {
            key: "dailyPracticeCap",
            type: "number",
            label: "Napi javasolt gyakorl\xE1si t\xE9ma (db)",
            description: "Legfeljebb h\xE1ny 1-t\xE9m\xE1s gyakorl\xE1si sor jelenjen meg a \u201EMa\u201D k\xE1rty\xE1n (1\u20134).",
            value: practiceSettings.dailyPracticeCap,
            min: MIN_DAILY_PRACTICE_CAP,
            max: MAX_DAILY_PRACTICE_CAP,
            step: 1,
            onChange: async (nextCap) => {
              await savePracticePatch({ dailyPracticeCap: Math.round(nextCap) });
            }
          },
          {
            key: "targetRetention",
            type: "dropdown",
            label: "C\xE9l-megtart\xE1s (FSRS-6)",
            description: "Mekkora val\xF3sz\xEDn\u0171s\xE9ggel eml\xE9kezz a t\xE9m\xE1kra a k\xF6vetkez\u0151 gyakorl\xE1sn\xE1l \xE9s a vizsga napj\xE1n.",
            value: currentRetentionVal,
            options: retentionOptions,
            onChange: async (nextVal) => {
              const parsed = Number.parseFloat(nextVal);
              if (Number.isFinite(parsed)) {
                await savePracticePatch({ targetRetention: parsed });
              }
            }
          },
          {
            key: "dayStartHour",
            type: "number",
            label: "Tanul\xE1si nap v\xE1lt\xE1si \xF3r\xE1ja (0\u201323)",
            description: "H\xE1ny \xF3rakor kezd\u0151dj\xF6n az \xFAj tanul\xE1si nap (alap\xE9rtelmezett: 4:00, az \xE9jszakai tanul\xE1s\xE9rt).",
            value: practiceSettings.dayStartHour,
            min: 0,
            max: 23,
            step: 1,
            onChange: async (nextHour) => {
              await savePracticePatch({ dayStartHour: Math.round(nextHour) });
            }
          },
          {
            key: "extractorModel",
            type: "dropdown",
            label: "Tematika AI kinyer\u0151 modell",
            description: "A PDF \xE9s nyers tematika kinyer\xE9s\xE9hez haszn\xE1lt modell. A claude-code kiz\xE1rva; a v\xE1lasztott modell thinkingLevel be\xE1ll\xEDt\xE1sa meg\u0151rz\u0151dik.",
            value: currentVal,
            options,
            onChange: async (nextVal) => {
              await savePatch({ extractorModel: decodeModelValue(nextVal) });
            }
          },
          {
            key: "autoStatusOnLaunch",
            type: "toggle",
            label: "Automatikus \u201EFolyamatban\u201D st\xE1tusz ind\xEDt\xE1skor",
            description: "Ha be van kapcsolva, egy m\xE9g el nem kezdett t\xE9telb\u0151l ind\xEDtott Tanul\xE1s vagy Gyakorl\xE1s automatikusan \u201EFolyamatban\u201D \xE1llapotra \xE1ll\xEDtja a t\xE9telt.",
            value: loaded.aiSettings.autoStatusOnLaunch,
            onChange: async (nextBool) => {
              await savePatch({ autoStatusOnLaunch: nextBool });
            }
          }
        ]
      };
    };
    const render = () => {
      if (signal.aborted) return;
      renderAbort?.abort();
      renderAbort = new AbortController();
      const rSignal = renderAbort.signal;
      const root = createEl("div", { className: "ep-settings-root" });
      root.appendChild(createEl("h3", { className: "ep-settings-title", text: "Vizsgatervez\u0151 \u2014 Gyakorl\xE1s \xE9s AI be\xE1ll\xEDt\xE1sok" }));
      if (errorText) {
        root.appendChild(createEl("div", { className: "ep-inline-error", text: errorText }));
      }
      if (infoText) {
        root.appendChild(createEl("div", { className: "ep-banner ep-banner-info", text: infoText }));
      }
      if (!data) {
        root.appendChild(createEl("div", { className: "ep-muted ep-small", text: "Be\xE1ll\xEDt\xE1sok bet\xF6lt\xE9se..." }));
      } else {
        const rowsHost = createEl("div", { className: "ep-settings-rows" });
        ctx.ui.mountSettingsRows(rowsHost, buildSchema(data), { signal: rSignal });
        root.appendChild(rowsHost);
        if (data.models.length === 0) {
          root.appendChild(
            createEl("div", {
              className: "ep-muted ep-small",
              text: "Jelenleg nincs API-kulccsal konfigur\xE1lt modell a katal\xF3gusban (a claude-code kiz\xE1rva). A k\xE9zi soronk\xE9nti t\xE9telsor-beilleszt\xE9s tov\xE1bbra is m\u0171k\xF6dik."
            })
          );
        }
      }
      container.replaceChildren(root);
    };
    const loadModels = async () => {
      if (signal.aborted) return;
      try {
        const [modelsRes, snap] = await Promise.all([
          ctx.call("list-ai-models", {}),
          ctx.call("get-state", { todayIso: localTodayIso() })
        ]);
        if (signal.aborted) return;
        data = modelsRes;
        practiceSettings = snap.practiceSettings ?? { ...DEFAULT_PRACTICE_SETTINGS };
        errorText = null;
      } catch (error) {
        errorText = formatErrorMessage(error);
      }
      render();
    };
    const savePracticePatch = async (patch) => {
      if (signal.aborted) return;
      errorText = null;
      infoText = null;
      try {
        const snap = await ctx.call("save-practice-settings", {
          ...patch,
          todayIso: localTodayIso()
        });
        if (signal.aborted) return;
        practiceSettings = snap.practiceSettings;
        infoText = "Gyakorl\xE1si be\xE1ll\xEDt\xE1sok elmentve.";
        render();
      } catch (error) {
        errorText = formatErrorMessage(error);
        render();
        throw error;
      }
    };
    const savePatch = async (patch) => {
      if (signal.aborted) return;
      errorText = null;
      infoText = null;
      try {
        const snap = await ctx.call("save-ai-settings", {
          ...patch,
          todayIso: localTodayIso()
        });
        if (signal.aborted) return;
        if (data) {
          data = { ...data, aiSettings: snap.aiSettings };
        }
        infoText = "Be\xE1ll\xEDt\xE1sok elmentve.";
        render();
      } catch (error) {
        errorText = formatErrorMessage(error);
        render();
        throw error;
      }
    };
    const onAbort = () => {
      renderAbort?.abort();
      renderAbort = null;
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const unsubNotif = ctx.onNotification((event) => {
      if (event.topic === "state-changed") void loadModels();
    });
    const unsubResync = ctx.onResync(() => {
      void loadModels();
    });
    render();
    void loadModels();
    return () => {
      signal.removeEventListener("abort", onAbort);
      onAbort();
      unsubNotif();
      unsubResync();
      container.replaceChildren();
    };
  });
  return unregister;
}

// src/confidence-ui.ts
var activePopoverClose = null;
function createConfidencePill(options) {
  const entry = getConfidenceEntry(options.value);
  const pill = createEl(
    "button",
    {
      className: "ep-conf-pill",
      title: formatConfidenceTooltip(options.value),
      attrs: {
        type: "button",
        "data-band": entry.band,
        "aria-haspopup": "listbox",
        "aria-expanded": "false",
        "aria-label": `Magabiztoss\xE1g: ${formatConfidenceOption(options.value)}`
      }
    },
    createEl("span", { className: "ep-conf-pill-score ep-tabular", text: formatConfidenceCompact(options.value) }),
    createEl("span", { className: "ep-conf-pill-label", text: entry.label }),
    createEl("span", { className: "ep-conf-pill-caret", text: "\u25BE", attrs: { "aria-hidden": "true" } })
  );
  if (options.disabled) {
    pill.disabled = true;
  }
  let openCloseFn = null;
  const openPopover = () => {
    if (options.signal.aborted || pill.disabled) return;
    if (openCloseFn) {
      openCloseFn();
      return;
    }
    if (activePopoverClose) {
      activePopoverClose();
    }
    if (typeof document === "undefined" || !document.body) return;
    const popAbort = new AbortController();
    const popSignal = popAbort.signal;
    const popover = createEl("div", {
      className: "ep-conf-popover",
      attrs: { role: "dialog", "aria-label": "Magabiztoss\xE1g (1\u201310)" }
    });
    const header = createEl(
      "div",
      { className: "ep-conf-popover-head" },
      createEl("span", { className: "ep-conf-popover-title", text: "Magabiztoss\xE1g (1\u201310)" }),
      createEl("span", {
        className: "ep-conf-popover-legend",
        text: "1\u20136: Tanul\xE1s \xB7 7\u201310: \xD6n\xE1ll\xF3 gyakorl\xE1s"
      })
    );
    const listbox = createEl("div", {
      className: "ep-conf-listbox",
      attrs: { role: "listbox", tabindex: "0", "aria-label": "Magabiztoss\xE1gi szintek" }
    });
    const footer = createEl("div", {
      className: "ep-conf-popover-criterion",
      text: entry.criterion,
      attrs: { "data-band": entry.band }
    });
    let focusedIndex = options.value - 1;
    const optionButtons = [];
    const updatePreview = (index) => {
      const clamped = Math.max(0, Math.min(CONFIDENCE_RUBRIC.length - 1, index));
      focusedIndex = clamped;
      const target = CONFIDENCE_RUBRIC[clamped];
      footer.textContent = target.criterion;
      footer.setAttribute("data-band", target.band);
      for (let i = 0; i < optionButtons.length; i += 1) {
        const btn = optionButtons[i];
        const isCurrent = i === options.value - 1;
        const isActive = i === clamped;
        btn.className = `ep-conf-option${isCurrent ? " ep-conf-option-selected" : ""}${isActive ? " ep-conf-option-focused" : ""}`;
      }
    };
    let closeHandler = null;
    const close = (restoreFocus = false) => {
      if (popSignal.aborted) return;
      popAbort.abort();
      popover.remove();
      pill.setAttribute("aria-expanded", "false");
      if (closeHandler && openCloseFn === closeHandler) openCloseFn = null;
      if (closeHandler && activePopoverClose === closeHandler) activePopoverClose = null;
      if (restoreFocus && typeof pill.focus === "function") {
        pill.focus();
      }
    };
    closeHandler = () => close(false);
    for (let i = 0; i < CONFIDENCE_RUBRIC.length; i += 1) {
      const item = CONFIDENCE_RUBRIC[i];
      if (item.level === 7) {
        listbox.appendChild(
          createEl("div", {
            className: "ep-conf-divider",
            text: "\xD6n\xE1ll\xF3 gyakorl\xE1s sz\xFCks\xE9ges (7\u201310)",
            attrs: { role: "separator" }
          })
        );
      }
      const isSelected = item.level === options.value;
      const rowBtn = createEl(
        "button",
        {
          className: `ep-conf-option${isSelected ? " ep-conf-option-selected ep-conf-option-focused" : ""}`,
          attrs: {
            type: "button",
            role: "option",
            "aria-selected": isSelected ? "true" : "false",
            "data-level": String(item.level),
            "data-band": item.band
          }
        },
        createEl("span", {
          className: "ep-conf-opt-num ep-tabular",
          text: String(item.level),
          attrs: { "data-band": item.band }
        }),
        createEl("span", { className: "ep-conf-opt-label", text: item.label })
      );
      const rowIdx = i;
      rowBtn.addEventListener("mouseenter", () => updatePreview(rowIdx), { signal: popSignal });
      rowBtn.addEventListener("focus", () => updatePreview(rowIdx), { signal: popSignal });
      rowBtn.addEventListener(
        "click",
        (ev) => {
          ev.stopPropagation();
          close(false);
          options.onSelect(item.level);
        },
        { signal: popSignal }
      );
      optionButtons.push(rowBtn);
      listbox.appendChild(rowBtn);
    }
    const handleKeyDown = (ev) => {
      const key = ev.key;
      if (key === "Escape") {
        ev.preventDefault();
        close(true);
      } else if (key === "ArrowDown") {
        ev.preventDefault();
        const next = (focusedIndex + 1) % optionButtons.length;
        updatePreview(next);
        optionButtons[next]?.focus();
      } else if (key === "ArrowUp") {
        ev.preventDefault();
        const prev = (focusedIndex - 1 + optionButtons.length) % optionButtons.length;
        updatePreview(prev);
        optionButtons[prev]?.focus();
      } else if (key === "Home") {
        ev.preventDefault();
        updatePreview(0);
        optionButtons[0]?.focus();
      } else if (key === "End") {
        ev.preventDefault();
        const last = optionButtons.length - 1;
        updatePreview(last);
        optionButtons[last]?.focus();
      } else if (key === "Enter" || key === " ") {
        ev.preventDefault();
        const chosen = CONFIDENCE_RUBRIC[focusedIndex]?.level;
        if (chosen !== void 0) {
          close(false);
          options.onSelect(chosen);
        }
      }
    };
    listbox.addEventListener("keydown", handleKeyDown, { signal: popSignal });
    popover.append(header, listbox, footer);
    document.body.appendChild(popover);
    if (typeof pill.getBoundingClientRect === "function" && typeof window !== "undefined") {
      const rect = pill.getBoundingClientRect();
      const vw = window.innerWidth || 1024;
      const vh = window.innerHeight || 768;
      const popWidth = Math.min(440, Math.max(240, vw - 24));
      const clampedLeft = Math.max(12, Math.min(rect.left, vw - popWidth - 12));
      const spaceBelow = vh - rect.bottom;
      popover.style.position = "fixed";
      popover.style.left = `${Math.round(clampedLeft)}px`;
      popover.style.width = `${Math.round(popWidth)}px`;
      if (spaceBelow < 380 && rect.top > spaceBelow) {
        popover.style.bottom = `${Math.max(12, Math.round(vh - rect.top + 6))}px`;
        popover.style.top = "auto";
      } else {
        popover.style.top = `${Math.max(12, Math.round(rect.bottom + 6))}px`;
        popover.style.bottom = "auto";
      }
    }
    pill.setAttribute("aria-expanded", "true");
    openCloseFn = closeHandler;
    activePopoverClose = closeHandler;
    if (typeof document.addEventListener === "function") {
      document.addEventListener(
        "pointerdown",
        (ev) => {
          const target = ev.target;
          if (target && (popover.contains(target) || pill.contains(target))) return;
          close(false);
        },
        { capture: true, signal: popSignal }
      );
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", () => close(false), { signal: popSignal });
      window.addEventListener(
        "scroll",
        (ev) => {
          const target = ev.target;
          if (target && popover.contains(target)) return;
          close(false);
        },
        { capture: true, passive: true, signal: popSignal }
      );
    }
    options.signal.addEventListener("abort", () => close(false), { signal: popSignal });
    optionButtons[focusedIndex]?.focus();
  };
  pill.addEventListener(
    "click",
    (ev) => {
      ev.stopPropagation();
      openPopover();
    },
    { signal: options.signal }
  );
  return pill;
}
function createConfidenceSelectWidget(options) {
  let current = options.value;
  let isDisabled = Boolean(options.disabled);
  const root = createEl("div", { className: "ep-conf-widget" });
  const stepperRow = createEl("div", { className: "ep-conf-stepper-row" });
  const minusBtn = createEl("button", {
    className: "ep-conf-step-btn",
    text: "\u2212",
    title: "Magabiztoss\xE1g cs\xF6kkent\xE9se",
    attrs: { type: "button", "aria-label": "Magabiztoss\xE1g cs\xF6kkent\xE9se" }
  });
  const selectAttrs = { "aria-label": options.ariaLabel };
  if (options.selectId) {
    selectAttrs.id = options.selectId;
  }
  const select = createEl("select", {
    className: "ep-select ep-conf-select",
    attrs: selectAttrs
  });
  for (const lvl of CONFIDENCE_LEVELS) {
    const opt = createEl("option", {
      text: formatConfidenceOption(lvl),
      attrs: { value: String(lvl) }
    });
    if (lvl === current) opt.selected = true;
    select.appendChild(opt);
  }
  select.value = String(current);
  const plusBtn = createEl("button", {
    className: "ep-conf-step-btn",
    text: "+",
    title: "Magabiztoss\xE1g n\xF6vel\xE9se",
    attrs: { type: "button", "aria-label": "Magabiztoss\xE1g n\xF6vel\xE9se" }
  });
  stepperRow.append(minusBtn, select, plusBtn);
  const initialEntry = getConfidenceEntry(current);
  const criterionEl = createEl("div", {
    className: "ep-conf-criterion",
    text: initialEntry.criterion,
    attrs: { "data-band": initialEntry.band }
  });
  root.append(stepperRow, criterionEl);
  const syncUi = () => {
    const entry = getConfidenceEntry(current);
    select.value = String(current);
    select.disabled = isDisabled;
    minusBtn.disabled = isDisabled || current <= 1;
    plusBtn.disabled = isDisabled || current >= 10;
    criterionEl.textContent = entry.criterion;
    criterionEl.setAttribute("data-band", entry.band);
  };
  const applyLevel = (next, notify) => {
    if (next === current) {
      syncUi();
      return;
    }
    current = next;
    syncUi();
    if (notify) {
      options.onChange?.(current);
    }
  };
  syncUi();
  select.addEventListener(
    "change",
    () => {
      const parsed = Number.parseInt(select.value, 10);
      if (isConfidenceLevel(parsed)) {
        applyLevel(parsed, true);
      }
    },
    { signal: options.signal }
  );
  minusBtn.addEventListener(
    "click",
    () => {
      if (isDisabled || current <= 1) return;
      applyLevel(current - 1, true);
    },
    { signal: options.signal }
  );
  plusBtn.addEventListener(
    "click",
    () => {
      if (isDisabled || current >= 10) return;
      applyLevel(current + 1, true);
    },
    { signal: options.signal }
  );
  return {
    root,
    stepperRow,
    criterionEl,
    select,
    getValue: () => current,
    setValue: (next) => applyLevel(next, false),
    setDisabled: (disabled) => {
      isDisabled = disabled;
      syncUi();
    }
  };
}

// src/tool-card.ts
function readDetails(tool) {
  const candidate = tool.result && typeof tool.result === "object" && "details" in tool.result && tool.result.details ? tool.result.details : tool.output;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    return candidate;
  }
  return null;
}
function statusLabel(status) {
  if (!status) return "\u2014";
  return TOPIC_STATUS_META[status]?.label ?? status;
}
function computeMergedNoteLength(existingNotes, noteAppend) {
  const trimmedAppend = noteAppend.trim();
  if (!trimmedAppend) return existingNotes.length;
  const trimmedExisting = existingNotes.trimEnd();
  if (!trimmedExisting) return trimmedAppend.length;
  return trimmedExisting.length + 2 + trimmedAppend.length;
}
var SCOPE_LABELS_HU = {
  auto: "automatikus",
  linked: "k\xF6t\xF6tt t\xE9tel",
  today: "mai f\xF3kusz",
  overview: "\xE1ttekint\xE9s",
  course: "tant\xE1rgy",
  topic: "t\xE9tel"
};
function mountGetContextCard(container, tool) {
  const root = createEl("div", { className: "ep-tool-pill" });
  if (tool.state === "input-streaming" || tool.state === "input-available") {
    root.appendChild(createEl("span", { className: "ep-tool-pill-dot" }));
    root.appendChild(createEl("span", { text: "Vizsgatervez\u0151 kontextus beolvas\xE1sa..." }));
  } else if (tool.state === "output-error" || tool.result?.isError) {
    root.classList.add("ep-tool-pill-error");
    root.appendChild(
      createEl("span", {
        text: `Vizsgatervez\u0151 kontextus hiba: ${tool.errorText ?? "ismeretlen hiba"}`
      })
    );
  } else {
    const details = readDetails(tool);
    const scopeText = details?.summary || (details?.scope ? SCOPE_LABELS_HU[details.scope] ?? details.scope : "adatok bet\xF6ltve");
    root.appendChild(createEl("span", { className: "ep-tool-pill-dot ep-tool-pill-ok" }));
    root.appendChild(createEl("span", { text: `Vizsgatervez\u0151 kontextus bet\xF6ltve \xB7 ${scopeText}` }));
  }
  container.replaceChildren(root);
  return () => {
    container.replaceChildren();
  };
}
function mountProposeProgressCard(ctx, container, tool) {
  const signal = tool.signal;
  const details = readDetails(tool);
  const proposalId = typeof details?.proposalId === "string" ? details.proposalId : null;
  let renderAbort = null;
  let loaded = null;
  let loading = proposalId !== null && tool.state === "output-available";
  let busy = false;
  let cardError = null;
  let draftInitialized = false;
  let draftStatus = details?.proposedStatus ?? "in_progress";
  let draftConfidence = isConfidenceLevel(details?.proposedConfidence) ? details.proposedConfidence : 5;
  let draftNoteAppend = "";
  let draftLinkSession = true;
  const syncDraftFromProposal = (proposal) => {
    if (draftInitialized) return;
    draftInitialized = true;
    draftStatus = proposal.proposedStatus;
    draftConfidence = proposal.proposedConfidence;
    draftNoteAppend = proposal.noteAppend;
    draftLinkSession = proposal.linkCurrentSession;
  };
  const render = () => {
    if (signal.aborted) return;
    renderAbort?.abort();
    renderAbort = new AbortController();
    const rSignal = renderAbort.signal;
    const card = createEl("div", { className: "ep-proposal-card" });
    if (loaded?.courseColor) {
      card.style.borderLeftColor = loaded.courseColor;
    }
    if (tool.state === "input-streaming" || tool.state === "input-available") {
      card.appendChild(createEl("div", { className: "ep-muted ep-small", text: "Halad\xE1s-friss\xEDt\xE9si javaslat el\u0151k\xE9sz\xEDt\xE9se..." }));
      container.replaceChildren(card);
      return;
    }
    if (tool.state === "output-error" || tool.result?.isError) {
      card.classList.add("ep-proposal-card-error");
      card.appendChild(
        createEl("div", {
          className: "ep-small",
          text: `Nem siker\xFClt l\xE9trehozni a javaslatot: ${tool.errorText ?? "ismeretlen hiba"}`
        })
      );
      container.replaceChildren(card);
      return;
    }
    if (loading) {
      card.appendChild(createEl("div", { className: "ep-muted ep-small", text: "Javaslat bet\xF6lt\xE9se..." }));
      container.replaceChildren(card);
      return;
    }
    const proposal = loaded?.proposal ?? null;
    const topicTitle = proposal?.topicTitleSnapshot ?? details?.topicTitle ?? "Vizsgat\xE9tel";
    const courseName = proposal?.courseNameSnapshot ?? details?.courseName ?? "Vizsgatervez\u0151";
    const reasonText = proposal?.reason ?? details?.reason ?? "";
    const header = createEl("div", { className: "ep-proposal-header" });
    const titleWrap = createEl("div", { className: "ep-proposal-title-wrap" });
    titleWrap.appendChild(createEl("div", { className: "ep-muted ep-small", text: courseName }));
    titleWrap.appendChild(createEl("div", { className: "ep-proposal-title", text: topicTitle }));
    header.appendChild(titleWrap);
    const badgeSlot = createEl("span");
    if (!proposal) {
      ctx.ui.mountBadge(badgeSlot, { text: "Archiv\xE1lt javaslat" }, { signal: rSignal });
    } else if (proposal.status === "pending") {
      ctx.ui.mountBadge(badgeSlot, { text: "J\xF3v\xE1hagy\xE1sra v\xE1r", color: "var(--lh-warning)" }, { signal: rSignal });
    } else if (proposal.status === "applied") {
      ctx.ui.mountBadge(badgeSlot, { text: "J\xF3v\xE1hagyva", color: "var(--lh-success)" }, { signal: rSignal });
    } else {
      ctx.ui.mountBadge(badgeSlot, { text: "Elvetve", color: "var(--muted-foreground)" }, { signal: rSignal });
    }
    header.appendChild(badgeSlot);
    card.appendChild(header);
    if (reasonText) {
      card.appendChild(createEl("div", { className: "ep-proposal-reason", text: reasonText }));
    }
    if (cardError) {
      card.appendChild(createEl("div", { className: "ep-inline-error", text: cardError }));
    }
    if (!proposal) {
      const isV2Details = details?.confidenceScale === 10;
      const fmtArchivedConf = (val) => {
        if (typeof val !== "number") return "?/10";
        if (!isV2Details && val <= 5) return `${val}/5 \xB7 arch\xEDv`;
        return `${val}/10`;
      };
      const fallbackLine = details?.proposedStatus ? `Javasolt: ${statusLabel(details.beforeStatus)} (${fmtArchivedConf(details.beforeConfidence)}) \u2192 ${statusLabel(details.proposedStatus)} (${fmtArchivedConf(details.proposedConfidence)})` : "A javaslat m\xE1r nincs a t\xE1rol\xF3ban (t\xF6r\xF6lt t\xE9tel vagy archiv\xE1lt \xE1llapot).";
      card.appendChild(createEl("div", { className: "ep-muted ep-small", text: fallbackLine }));
    } else if (proposal.status === "applied") {
      const appliedSt = proposal.appliedStatus ?? proposal.proposedStatus;
      const appliedCf = proposal.appliedConfidence ?? proposal.proposedConfidence;
      card.appendChild(
        createEl("div", {
          className: "ep-small",
          text: `Alkalmazva: ${statusLabel(proposal.beforeStatus)} (${proposal.beforeConfidence}/10) \u2192 ${statusLabel(appliedSt)} (${appliedCf}/10)`,
          title: `${formatConfidenceOption(proposal.beforeConfidence)} \u2192 ${formatConfidenceOption(appliedCf)}`
        })
      );
    } else if (proposal.status === "dismissed") {
      card.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: `Elvetve (eredeti javaslat: ${statusLabel(proposal.proposedStatus)}, ${proposal.proposedConfidence}/10).`,
          title: formatConfidenceOption(proposal.proposedConfidence)
        })
      );
    } else if (!loaded?.topicExists) {
      card.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: "A c\xE9l vizsgat\xE9tel id\u0151k\xF6zben t\xF6r\xF6lve lett."
        })
      );
    } else {
      card.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: `Jelenlegi: ${statusLabel(proposal.beforeStatus)} (${proposal.beforeConfidence}/10) \u2192 Javasolt: ${statusLabel(proposal.proposedStatus)} (${proposal.proposedConfidence}/10)`,
          title: `${formatConfidenceOption(proposal.beforeConfidence)} \u2192 ${formatConfidenceOption(proposal.proposedConfidence)}`
        })
      );
      const editGrid = createEl("div", { className: "ep-proposal-edit-row" });
      const statusSelect = createEl("select", {
        className: "ep-select ep-select-compact",
        attrs: { "aria-label": "\xDAj st\xE1tusz" }
      });
      for (const st of TOPIC_STATUSES) {
        const opt = createEl("option", { text: TOPIC_STATUS_META[st].label, attrs: { value: st } });
        if (st === draftStatus) opt.selected = true;
        statusSelect.appendChild(opt);
      }
      statusSelect.disabled = busy;
      statusSelect.addEventListener(
        "change",
        () => {
          draftStatus = statusSelect.value;
        },
        { signal: rSignal }
      );
      editGrid.appendChild(statusSelect);
      const confWidget = createConfidenceSelectWidget({
        value: draftConfidence,
        disabled: busy,
        ariaLabel: "Javasolt magabiztoss\xE1g",
        signal: rSignal,
        onChange: (next) => {
          draftConfidence = next;
        }
      });
      confWidget.stepperRow.className = "ep-conf-stepper-row ep-proposal-conf-row";
      editGrid.appendChild(confWidget.stepperRow);
      card.append(editGrid, confWidget.criterionEl);
      const noteArea = createEl("textarea", {
        className: "ep-textarea ep-proposal-note",
        attrs: {
          rows: "2",
          maxlength: String(MAX_PROPOSAL_NOTE_APPEND_LEN),
          placeholder: "Opcion\xE1lis jegyzet-kieg\xE9sz\xEDt\xE9s (a megl\xE9v\u0151 jegyzethez f\u0171z\u0151dik hozz\xE1)..."
        }
      });
      noteArea.value = draftNoteAppend;
      noteArea.disabled = busy;
      const noteHeadroom = createEl("div", { className: "ep-notes-meta ep-small ep-tabular" });
      const syncNoteHeadroom = () => {
        const existingNotes = loaded?.currentTopic?.notes ?? "";
        const mergedLen = computeMergedNoteLength(existingNotes, draftNoteAppend);
        const remaining = MAX_TOPIC_NOTES_LEN - mergedLen;
        noteHeadroom.classList.toggle("ep-notes-over", remaining < 0);
        if (remaining < 0) {
          noteHeadroom.textContent = `Kieg\xE9sz\xEDt\xE9s: ${draftNoteAppend.length} / ${MAX_PROPOSAL_NOTE_APPEND_LEN} \xB7 T\xFAll\xE9p\xE9s: ${Math.abs(remaining)} kar. (max. ${MAX_TOPIC_NOTES_LEN})`;
        } else {
          noteHeadroom.textContent = `Kieg\xE9sz\xEDt\xE9s: ${draftNoteAppend.length} / ${MAX_PROPOSAL_NOTE_APPEND_LEN} \xB7 Marad\xE9k t\xE9teljegyzet-keret: ${remaining} kar.`;
        }
      };
      syncNoteHeadroom();
      noteArea.addEventListener(
        "input",
        () => {
          draftNoteAppend = noteArea.value;
          syncNoteHeadroom();
        },
        { signal: rSignal }
      );
      card.append(noteArea, noteHeadroom);
      const actions = createEl("div", { className: "ep-proposal-actions" });
      const approveSlot = createEl("span");
      const dismissSlot = createEl("span");
      const openSlot = createEl("span");
      actions.append(approveSlot, dismissSlot, openSlot);
      ctx.ui.mountButton(
        approveSlot,
        {
          label: busy ? "Ment\xE9s..." : "J\xF3v\xE1hagy\xE1s",
          variant: "default",
          size: "sm",
          disabled: busy,
          onClick: async () => {
            if (busy || !proposalId) return;
            busy = true;
            cardError = null;
            render();
            try {
              const res = await ctx.call("apply-progress-proposal", {
                proposalId,
                status: draftStatus,
                confidence: draftConfidence,
                noteAppend: draftNoteAppend,
                linkCurrentSession: draftLinkSession,
                todayIso: localTodayIso()
              });
              if (!signal.aborted) {
                loaded = {
                  proposal: res.proposal,
                  topicExists: true,
                  currentTopic: res.snapshot.state.topics.find((t) => t.id === res.proposal.topicId) ?? null,
                  courseColor: loaded?.courseColor ?? null
                };
              }
            } catch (error) {
              if (!signal.aborted) cardError = formatErrorMessage(error);
            } finally {
              if (!signal.aborted) {
                busy = false;
                render();
              }
            }
          }
        },
        { signal: rSignal }
      );
      ctx.ui.mountButton(
        dismissSlot,
        {
          label: "Elvet\xE9s",
          variant: "ghost",
          size: "sm",
          disabled: busy,
          onClick: async () => {
            if (busy || !proposalId) return;
            busy = true;
            cardError = null;
            render();
            try {
              const res = await ctx.call("dismiss-progress-proposal", {
                proposalId,
                todayIso: localTodayIso()
              });
              if (!signal.aborted) {
                loaded = {
                  proposal: res.proposal,
                  topicExists: loaded?.topicExists ?? true,
                  currentTopic: loaded?.currentTopic ?? null,
                  courseColor: loaded?.courseColor ?? null
                };
              }
            } catch (error) {
              if (!signal.aborted) cardError = formatErrorMessage(error);
            } finally {
              if (!signal.aborted) {
                busy = false;
                render();
              }
            }
          }
        },
        { signal: rSignal }
      );
      ctx.ui.mountButton(
        openSlot,
        {
          label: "Megnyit\xE1s a tervez\u0151ben",
          variant: "outline",
          size: "sm",
          onClick: () => ctx.app.openView("planner")
        },
        { signal: rSignal }
      );
      card.appendChild(actions);
    }
    if (proposal && proposal.status !== "pending") {
      const footerActions = createEl("div", { className: "ep-proposal-actions" });
      const openSlot = createEl("span");
      footerActions.appendChild(openSlot);
      ctx.ui.mountButton(
        openSlot,
        {
          label: "Megnyit\xE1s a tervez\u0151ben",
          variant: "outline",
          size: "sm",
          onClick: () => ctx.app.openView("planner")
        },
        { signal: rSignal }
      );
      card.appendChild(footerActions);
    }
    container.replaceChildren(card);
  };
  const loadProposal = async () => {
    if (!proposalId || signal.aborted) return;
    try {
      const prevStatus = loaded?.proposal?.status;
      const hadError = cardError !== null;
      const res = await ctx.call("get-progress-proposal", { proposalId });
      if (signal.aborted) return;
      const statusChanged = prevStatus !== res.proposal?.status;
      loaded = res;
      loading = false;
      cardError = null;
      if (res.proposal) {
        syncDraftFromProposal(res.proposal);
      }
      if (!prevStatus || statusChanged || hadError) {
        render();
      }
    } catch (error) {
      if (signal.aborted) return;
      loading = false;
      cardError = formatErrorMessage(error);
      render();
    }
  };
  const onAbort = () => {
    renderAbort?.abort();
    renderAbort = null;
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const unsubNotif = ctx.onNotification((event) => {
    if (event.topic === "state-changed") {
      void loadProposal();
    }
  });
  const unsubResync = ctx.onResync(() => {
    void loadProposal();
  });
  render();
  if (proposalId && tool.state === "output-available") {
    void loadProposal();
  }
  return () => {
    signal.removeEventListener("abort", onAbort);
    onAbort();
    unsubNotif();
    unsubResync();
    container.replaceChildren();
  };
}
function registerExamPlannerToolRenderers(ctx) {
  const unregPropose = ctx.registerToolRenderer({
    toolName: "exam_planner_propose_progress",
    mount: (container, tool) => mountProposeProgressCard(ctx, container, tool)
  });
  const unregContext = ctx.registerToolRenderer({
    toolName: "exam_planner_get_context",
    mount: (container, tool) => mountGetContextCard(container, tool)
  });
  return () => {
    unregContext();
    unregPropose();
  };
}

// src/session-launcher.ts
var OPENING_PROMPT_PREFIX = "lh.openingPrompt.";
var VALID_CHAT_ID_RE = /^[A-Za-z0-9_-]+$/;
function openingPromptKey(chatId) {
  return `${OPENING_PROMPT_PREFIX}${chatId}`;
}
function clearOpeningPromptKey(chatId, storage) {
  try {
    storage.removeItem(openingPromptKey(chatId));
  } catch {
  }
}
function stashOpeningPromptWithReadback(chatId, text, storage) {
  const key = openingPromptKey(chatId);
  const serialized = JSON.stringify({ text, attempted: false });
  try {
    storage.setItem(key, serialized);
    const readBack = storage.getItem(key);
    if (readBack !== serialized) {
      clearOpeningPromptKey(chatId, storage);
      return false;
    }
    return true;
  } catch {
    clearOpeningPromptKey(chatId, storage);
    return false;
  }
}
function buildTimeoutSignal(parent, timeoutMs = 2500) {
  if (typeof AbortSignal === "undefined") return parent;
  const timeoutSig = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeoutMs) : void 0;
  if (parent && timeoutSig && typeof AbortSignal.any === "function") {
    return AbortSignal.any([parent, timeoutSig]);
  }
  return timeoutSig ?? parent;
}
async function launchSmartSession(deps, input) {
  const todayIso = deps.todayIso ?? localTodayIso();
  const prepared = await deps.call("prepare-smart-practice-launch", {
    target: input.target,
    sessionKind: input.sessionKind,
    todayIso
  });
  if (deps.signal?.aborted) {
    throw new Error("A munkamenet ind\xEDt\xE1sa megszakadt.");
  }
  const body = {
    title: prepared.title,
    ...input.sessionKind === "practice" ? { kind: "practice" } : {},
    ...prepared.propositions.length > 0 ? { graphContext: { propositions: prepared.propositions } } : {}
  };
  const res = deps.fetchFn ? await deps.fetchFn("/api/chats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...deps.signal ? { signal: deps.signal } : {}
  }) : await fetch("/api/chats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...deps.signal ? { signal: deps.signal } : {}
  });
  if (!res.ok) {
    throw new Error(`Nem siker\xFClt l\xE9trehozni az \xFAj munkamenetet (HTTP ${res.status}).`);
  }
  const created = await res.json();
  const chatId = typeof created?.id === "string" ? created.id : "";
  if (!VALID_CHAT_ID_RE.test(chatId)) {
    throw new Error("A szerver \xE9rv\xE9nytelen munkamenet-azonos\xEDt\xF3t adott vissza.");
  }
  const storage = deps.storage ?? (typeof globalThis.sessionStorage !== "undefined" ? globalThis.sessionStorage : null);
  if (!storage) {
    throw new Error("A b\xF6ng\xE9sz\u0151 sessionStorage nem \xE9rhet\u0151 el \u2014 a nyit\xF3 prompt nem t\xE1rolhat\xF3.");
  }
  const stashedOk = stashOpeningPromptWithReadback(chatId, prepared.prompt, storage);
  if (!stashedOk) {
    clearOpeningPromptKey(chatId, storage);
    throw new Error("Nem siker\xFClt elt\xE1rolni a nyit\xF3 promptot a sessionStorage-ban (read-back hiba).");
  }
  try {
    if (input.target.kind === "topic") {
      await deps.call("link-topic-session", {
        topicId: input.target.topicId,
        chatId,
        todayIso
      });
    } else {
      await deps.call("link-path-node-session", {
        pathId: input.target.pathId,
        nodeId: input.target.nodeId,
        chatId,
        todayIso
      });
    }
  } catch (error) {
    clearOpeningPromptKey(chatId, storage);
    throw error;
  }
  if (deps.signal?.aborted) {
    clearOpeningPromptKey(chatId, storage);
    throw new Error("A munkamenet ind\xEDt\xE1sa megszakadt.");
  }
  let learningPathLinked = false;
  if (input.target.kind === "path-node") {
    const linkSignal = buildTimeoutSignal(deps.signal, 2500);
    const linkBody = JSON.stringify({
      operation: "sessions.link",
      input: {
        pathId: input.target.pathId,
        nodeId: input.target.nodeId,
        chatId,
        kind: input.sessionKind === "practice" ? "practice" : "teaching"
      }
    });
    try {
      const lpRes = deps.fetchFn ? await deps.fetchFn("/api/plugins/learning-path/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: linkBody,
        ...linkSignal ? { signal: linkSignal } : {}
      }) : await fetch("/api/plugins/learning-path/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: linkBody,
        ...linkSignal ? { signal: linkSignal } : {}
      });
      learningPathLinked = lpRes.ok;
    } catch {
      learningPathLinked = false;
    }
  }
  deps.openSession(chatId);
  return {
    chatId,
    title: typeof created.title === "string" && created.title.trim() ? created.title : prepared.title,
    learningPathLinked
  };
}
async function launchCourseMockSession(deps, input) {
  const todayIso = deps.todayIso ?? localTodayIso();
  const prepared = await deps.call("prepare-course-mock-launch", {
    courseId: input.courseId,
    ...input.topicIds !== void 0 ? { topicIds: input.topicIds } : {},
    ...input.questionCount !== void 0 ? { questionCount: input.questionCount } : {},
    ...input.mode !== void 0 ? { mode: input.mode } : {},
    ...input.mistakeWindow !== void 0 ? { mistakeWindow: input.mistakeWindow } : {},
    recordUsage: true,
    todayIso
  });
  if (deps.signal?.aborted) {
    throw new Error("A f\u0151pr\xF3ba ind\xEDt\xE1sa megszakadt.");
  }
  const body = {
    title: prepared.title,
    kind: "practice",
    ...prepared.propositions.length > 0 ? { graphContext: { propositions: prepared.propositions } } : {}
  };
  const res = deps.fetchFn ? await deps.fetchFn("/api/chats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...deps.signal ? { signal: deps.signal } : {}
  }) : await fetch("/api/chats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...deps.signal ? { signal: deps.signal } : {}
  });
  if (!res.ok) {
    throw new Error(`Nem siker\xFClt l\xE9trehozni az \xFAj f\u0151pr\xF3ba-munkamenetet (HTTP ${res.status}).`);
  }
  const created = await res.json();
  const chatId = typeof created?.id === "string" ? created.id : "";
  if (!VALID_CHAT_ID_RE.test(chatId)) {
    throw new Error("A szerver \xE9rv\xE9nytelen munkamenet-azonos\xEDt\xF3t adott vissza.");
  }
  const storage = deps.storage ?? (typeof globalThis.sessionStorage !== "undefined" ? globalThis.sessionStorage : null);
  if (!storage) {
    throw new Error(
      "A b\xF6ng\xE9sz\u0151 sessionStorage nem \xE9rhet\u0151 el \u2014 a nyit\xF3 prompt nem t\xE1rolhat\xF3. Haszn\xE1ld a Prompt m\xE1sol\xE1sa gombot."
    );
  }
  const stashedOk = stashOpeningPromptWithReadback(chatId, prepared.prompt, storage);
  if (!stashedOk) {
    clearOpeningPromptKey(chatId, storage);
    throw new Error(
      "Nem siker\xFClt elt\xE1rolni a nyit\xF3 promptot a sessionStorage-ban (read-back hiba). Haszn\xE1ld a Prompt m\xE1sol\xE1sa lehet\u0151s\xE9get."
    );
  }
  try {
    await deps.call("link-course-mock-session", {
      courseId: prepared.courseId,
      chatId,
      topicIds: prepared.selectedTopicIds,
      mode: prepared.mode,
      questionCount: prepared.questionCount,
      mistakeWindow: prepared.mistakeWindow,
      todayIso
    });
  } catch (error) {
    clearOpeningPromptKey(chatId, storage);
    throw error;
  }
  if (deps.signal?.aborted) {
    clearOpeningPromptKey(chatId, storage);
    throw new Error("A f\u0151pr\xF3ba ind\xEDt\xE1sa megszakadt.");
  }
  deps.openSession(chatId);
  return {
    chatId,
    title: typeof created.title === "string" && created.title.trim() ? created.title : prepared.title,
    selectedTopicIds: prepared.selectedTopicIds
  };
}

// src/course-mock-dialog.ts
function computePresetTopicIds(topics, preset) {
  if (topics.length === 0) return [];
  if (preset === "all_course") {
    return topics.map((t) => t.topicId);
  }
  if (preset === "all_studied") {
    const studied2 = topics.filter((t) => t.hasStudyActivity);
    return (studied2.length > 0 ? studied2 : topics).map((t) => t.topicId);
  }
  const weak = topics.filter((t) => t.isWeak);
  if (weak.length > 0) {
    return weak.map((t) => t.topicId);
  }
  const studied = topics.filter((t) => t.hasStudyActivity);
  const pool = studied.length > 0 ? studied : topics;
  return [...pool].sort((a, b) => b.weaknessScore - a.weaknessScore || a.order - b.order).slice(0, Math.min(8, pool.length)).map((t) => t.topicId);
}
function computeMockPreviewCounts(meta, selectedTopicIds, mistakeWindow) {
  const topicCount = selectedTopicIds.size;
  if (topicCount === 0) {
    return { topicCount: 0, mistakeCount: 0, questionCount: 0 };
  }
  let mistakeCount = 0;
  if (mistakeWindow !== "off") {
    const seenIds = /* @__PURE__ */ new Set();
    for (const item of meta.mistakeIndex) {
      if (seenIds.has(item.id)) continue;
      const windowOk = mistakeWindow === "active_only" ? item.active : item.active || item.inWindow14d;
      if (!windowOk) continue;
      const inScope = item.courseWide || item.topicIds.some((tid) => selectedTopicIds.has(tid));
      if (!inScope) continue;
      seenIds.add(item.id);
      mistakeCount += 1;
    }
  }
  let topicQuestionSum = 0;
  for (const topic of meta.topics) {
    if (selectedTopicIds.has(topic.topicId)) {
      topicQuestionSum += topic.questionCount;
    }
  }
  const questionCount = topicQuestionSum + meta.courseUnlinkedQuestionCount;
  return { topicCount, mistakeCount, questionCount };
}
function buildBaselineCourseMockMetadata(snap, courseId) {
  const course = snap.state.courses.find((c) => c.id === courseId);
  const metrics = course ? snap.metricsByCourse[course.id] : void 0;
  const daysUntilExam = metrics?.daysUntilExam ?? 0;
  const projections = snap.smartDashboard?.projectionsByKey ?? {};
  const qByTarget = snap.questionBankSummary?.questionCountByTargetKey ?? {};
  const targetRetention = snap.practiceSettings?.targetRetention ?? 0.9;
  const courseTopics = snap.state.topics.filter((t) => t.courseId === courseId).sort((a, b) => a.order - b.order);
  const topics = courseTopics.map((topic) => {
    const targetKey = `topic:${topic.id}`;
    const proj = projections[targetKey];
    const rExamSkip = proj?.rExamSkip ?? null;
    const rToday = proj?.rToday ?? null;
    const activeMistakeCount = proj?.activeMistakeCount ?? 0;
    const openRetestCount = proj?.openRetestCount ?? 0;
    const reps = proj?.reps ?? 0;
    const hasStudyActivity = topic.status !== "not_started" || topic.confidence > 1 || reps > 0 || proj !== void 0 && proj.lifecycle !== "unstarted";
    const isWeak = topic.status === "needs_review" || hasStudyActivity && topic.confidence <= 5 || activeMistakeCount > 0 || openRetestCount > 0 || rExamSkip !== null && rExamSkip < targetRetention;
    const statusW = topic.status === "needs_review" ? 4 : topic.status === "in_progress" ? 3 : topic.status === "not_started" ? 1.5 : 0.5;
    const weaknessScore = Number(
      (statusW + (10 - topic.confidence) / 9 * 2 + (activeMistakeCount > 0 ? 1.5 : 0) + (openRetestCount > 0 ? 1 : 0) + (rExamSkip !== null ? Math.max(0, 1 - rExamSkip) * 2 : 0)).toFixed(4)
    );
    return {
      topicId: topic.id,
      targetKey,
      title: topic.title,
      order: topic.order,
      status: topic.status,
      confidence: topic.confidence,
      rExamSkip,
      rToday,
      activeMistakeCount,
      recentWindowMistakeCount: 0,
      openRetestCount,
      questionCount: qByTarget[targetKey] ?? 0,
      examYieldBoost: 1,
      weaknessScore,
      hasStudyActivity,
      isWeak
    };
  });
  const hasStudied = topics.some((t) => t.hasStudyActivity);
  const hasStudiedWeak = topics.some((t) => t.hasStudyActivity && t.isWeak);
  const recommendedPreset = hasStudiedWeak ? "weak_and_mistakes" : hasStudied ? "all_studied" : "all_course";
  const recommendedMode = daysUntilExam <= 3 ? "strict" : "learner";
  return {
    courseId: course?.id ?? courseId,
    courseName: course?.name ?? "",
    examDate: course?.examDate ?? "",
    daysUntilExam,
    topics,
    mistakeIndex: [],
    courseUnlinkedQuestionCount: 0,
    hasStyleProfile: Boolean(course && snap.questionBankSummary?.styleProfileByContainer?.[course.id]),
    recommendedPreset,
    recommendedMode
  };
}
function openCourseMockDialog(ctx, opts) {
  const coursesWithTopics = opts.snapshot.state.courses.filter((c) => opts.snapshot.state.topics.some((t) => t.courseId === c.id)).sort((a, b) => a.examDate.localeCompare(b.examDate) || a.name.localeCompare(b.name, "hu"));
  if (coursesWithTopics.length === 0) return;
  const initialCourse = coursesWithTopics.find((c) => c.id === opts.initialCourseId) ?? coursesWithTopics[0];
  const handle = ctx.ui.openDialog(
    {
      title: "Vizsga-f\u0151pr\xF3ba (Practice)",
      content: (container, dialogSignal) => {
        let currentCourseId = initialCourse.id;
        let meta = buildBaselineCourseMockMetadata(opts.snapshot, currentCourseId);
        let activePreset = meta.recommendedPreset;
        let selectedIds = new Set(computePresetTopicIds(meta.topics, meta.recommendedPreset));
        let questionCount = 8;
        let mode = meta.recommendedMode;
        let mistakeWindow = "active_14d";
        let loadingMeta = true;
        let busyAction = null;
        let inlineError = null;
        let requestSeq = 0;
        let renderAbort = null;
        const root = createEl("div", { className: "ep-dialog ep-mock-dialog" });
        container.appendChild(root);
        const cleanupRender = () => {
          renderAbort?.abort();
          renderAbort = null;
        };
        dialogSignal.addEventListener("abort", cleanupRender, { once: true });
        async function fetchMetadataForCourse(courseId, resetSelection) {
          const seq = ++requestSeq;
          loadingMeta = true;
          inlineError = null;
          renderDialog();
          try {
            const fetched = await ctx.call("get-course-mock-metadata", {
              courseId,
              todayIso: localTodayIso()
            });
            if (dialogSignal.aborted || seq !== requestSeq) return;
            meta = fetched;
            loadingMeta = false;
            if (resetSelection) {
              activePreset = fetched.recommendedPreset;
              selectedIds = new Set(computePresetTopicIds(fetched.topics, fetched.recommendedPreset));
              mode = fetched.recommendedMode;
            } else if (activePreset !== null) {
              selectedIds = new Set(computePresetTopicIds(fetched.topics, activePreset));
            }
            renderDialog();
          } catch (err) {
            if (dialogSignal.aborted || seq !== requestSeq) return;
            loadingMeta = false;
            inlineError = formatErrorMessage(err);
            renderDialog();
          }
        }
        async function handleCopyPrompt() {
          if (dialogSignal.aborted || busyAction !== null || selectedIds.size === 0) return;
          busyAction = "copy";
          inlineError = null;
          renderDialog();
          try {
            const prepared = await ctx.call("prepare-course-mock-launch", {
              courseId: currentCourseId,
              topicIds: [...selectedIds],
              questionCount,
              mode,
              mistakeWindow,
              recordUsage: false,
              todayIso: localTodayIso()
            });
            if (dialogSignal.aborted) return;
            const res = await copyTextWithDialogFallback(
              ctx,
              `F\u0151pr\xF3ba prompt \u2014 ${meta.courseName}`,
              prepared.prompt,
              dialogSignal
            );
            if (res === "copied") {
              opts.onShowInfo("F\u0151pr\xF3ba prompt a v\xE1g\xF3lapra m\xE1solva.");
            }
          } catch (err) {
            if (!dialogSignal.aborted) {
              inlineError = formatErrorMessage(err);
            }
          } finally {
            busyAction = null;
            if (!dialogSignal.aborted) renderDialog();
          }
        }
        async function handleLaunch() {
          if (dialogSignal.aborted || busyAction !== null || selectedIds.size === 0) return;
          busyAction = "launch";
          inlineError = null;
          renderDialog();
          try {
            await launchCourseMockSession(
              {
                call: (op, input) => ctx.call(op, input),
                openSession: (id) => ctx.app.openSession(id),
                todayIso: localTodayIso(),
                signal: dialogSignal
              },
              {
                courseId: currentCourseId,
                topicIds: [...selectedIds],
                questionCount,
                mode,
                mistakeWindow
              }
            );
            if (!dialogSignal.aborted) {
              opts.onLaunched?.();
              handle.dispose();
            }
          } catch (err) {
            if (!dialogSignal.aborted) {
              inlineError = formatErrorMessage(err);
              opts.onError(err);
            }
          } finally {
            busyAction = null;
            if (!dialogSignal.aborted) renderDialog();
          }
        }
        function renderDialog() {
          if (dialogSignal.aborted) return;
          cleanupRender();
          renderAbort = new AbortController();
          const sig = renderAbort.signal;
          const nodes = [];
          const header = createEl("div", { className: "ep-mock-header" });
          header.appendChild(
            createEl("h2", {
              className: "ep-dialog-title",
              text: `Vizsga-f\u0151pr\xF3ba \u2014 ${meta.courseName}`
            })
          );
          header.appendChild(
            createEl("div", {
              className: "ep-muted ep-small",
              text: `Vizsga: ${meta.examDate} \xB7 ${formatDaysUntilExam(meta.daysUntilExam)}`
            })
          );
          if (coursesWithTopics.length > 1) {
            const courseRow = createEl("label", { className: "ep-field ep-mock-course-field" });
            courseRow.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Tant\xE1rgy" }));
            const courseSelect = createEl("select", { className: "ep-select" });
            for (const c of coursesWithTopics) {
              const opt = createEl("option", { text: `${c.name} (${c.examDate})`, attrs: { value: c.id } });
              if (c.id === currentCourseId) opt.selected = true;
              courseSelect.appendChild(opt);
            }
            courseSelect.value = currentCourseId;
            courseSelect.disabled = busyAction !== null;
            courseSelect.addEventListener(
              "change",
              () => {
                const nextId = courseSelect.value;
                if (!nextId || nextId === currentCourseId) return;
                currentCourseId = nextId;
                meta = buildBaselineCourseMockMetadata(opts.snapshot, currentCourseId);
                activePreset = meta.recommendedPreset;
                selectedIds = new Set(computePresetTopicIds(meta.topics, meta.recommendedPreset));
                mode = meta.recommendedMode;
                void fetchMetadataForCourse(currentCourseId, true);
              },
              { signal: sig }
            );
            courseRow.appendChild(courseSelect);
            header.appendChild(courseRow);
          }
          nodes.push(header);
          const presetsBar = createEl("div", { className: "ep-mock-presets" });
          const presetDefs = [
            { id: "weak_and_mistakes", label: "Gyenge pontok + hib\xE1k" },
            { id: "all_studied", label: "\xD6sszes tanult t\xE9tel" },
            { id: "all_course", label: "Teljes t\xE1rgy" }
          ];
          for (const p of presetDefs) {
            const slot = createEl("span");
            presetsBar.appendChild(slot);
            ctx.ui.mountButton(
              slot,
              {
                label: p.label,
                variant: activePreset === p.id ? "default" : "secondary",
                size: "sm",
                disabled: busyAction !== null,
                onClick: () => {
                  activePreset = p.id;
                  selectedIds = new Set(computePresetTopicIds(meta.topics, p.id));
                  renderDialog();
                }
              },
              { signal: sig }
            );
          }
          nodes.push(presetsBar);
          const topicList = createEl("div", { className: "ep-mock-topic-list" });
          for (const topic of meta.topics) {
            const row = createEl("label", { className: "ep-mock-topic-row" });
            const checkbox = createEl("input", { attrs: { type: "checkbox" } });
            checkbox.checked = selectedIds.has(topic.topicId);
            checkbox.disabled = busyAction !== null;
            checkbox.addEventListener(
              "change",
              () => {
                activePreset = null;
                if (checkbox.checked) {
                  selectedIds.add(topic.topicId);
                } else {
                  selectedIds.delete(topic.topicId);
                }
                renderDialog();
              },
              { signal: sig }
            );
            row.appendChild(checkbox);
            row.appendChild(createEl("span", { className: "ep-mock-topic-title", text: topic.title }));
            const badges = createEl("span", { className: "ep-mock-topic-badges" });
            badges.appendChild(
              createEl("span", {
                className: "ep-meta-pill ep-small ep-tabular",
                text: `${topic.confidence}/10`
              })
            );
            const readinessText = topic.rExamSkip !== null ? `R(vizsga): ${Math.round(topic.rExamSkip * 100)}%` : TOPIC_STATUS_META[topic.status].label;
            badges.appendChild(createEl("span", { className: "ep-meta-pill ep-small", text: readinessText }));
            const totalTopicMistakes = topic.activeMistakeCount + topic.recentWindowMistakeCount;
            if (totalTopicMistakes > 0) {
              badges.appendChild(
                createEl("span", {
                  className: "ep-meta-pill ep-small ep-mock-mistake-pill",
                  text: `${totalTopicMistakes} hiba`
                })
              );
            }
            row.appendChild(badges);
            topicList.appendChild(row);
          }
          nodes.push(topicList);
          const optionsGrid = createEl("div", { className: "ep-mock-options-grid" });
          const lenField = createEl("label", { className: "ep-field" });
          lenField.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Hossz" }));
          const lenSelect = createEl("select", { className: "ep-select" });
          const lenOpts = [
            { value: 5, label: "Gyors (5 k\xE9rd\xE9s)" },
            { value: 8, label: "Standard (8 k\xE9rd\xE9s)" },
            { value: 12, label: "Nagy f\u0151pr\xF3ba (12 k\xE9rd\xE9s)" }
          ];
          for (const lo of lenOpts) {
            const o = createEl("option", { text: lo.label, attrs: { value: String(lo.value) } });
            if (lo.value === questionCount) o.selected = true;
            lenSelect.appendChild(o);
          }
          lenSelect.value = String(questionCount);
          lenSelect.disabled = busyAction !== null;
          lenSelect.addEventListener(
            "change",
            () => {
              const parsed = Number(lenSelect.value);
              if (parsed === 5 || parsed === 8 || parsed === 12) {
                questionCount = parsed;
                renderDialog();
              }
            },
            { signal: sig }
          );
          lenField.appendChild(lenSelect);
          optionsGrid.appendChild(lenField);
          const modeField = createEl("label", { className: "ep-field" });
          modeField.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Vizsgam\xF3d" }));
          const modeSelect = createEl("select", { className: "ep-select" });
          const modeOpts = [
            { value: "learner", label: "Tanul\xF3 (norm\xE1l visszajelz\xE9s)" },
            { value: "strict", label: "Szigor\xFA vizsgam\xF3d" }
          ];
          for (const mo of modeOpts) {
            const o = createEl("option", { text: mo.label, attrs: { value: mo.value } });
            if (mo.value === mode) o.selected = true;
            modeSelect.appendChild(o);
          }
          modeSelect.value = mode;
          modeSelect.disabled = busyAction !== null;
          modeSelect.addEventListener(
            "change",
            () => {
              const val = modeSelect.value;
              if (val === "learner" || val === "strict") {
                mode = val;
                renderDialog();
              }
            },
            { signal: sig }
          );
          modeField.appendChild(modeSelect);
          optionsGrid.appendChild(modeField);
          const winField = createEl("label", { className: "ep-field" });
          winField.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Mistracker visszatesztel\xE9s" }));
          const winSelect = createEl("select", { className: "ep-select" });
          const winOpts = [
            { value: "active_14d", label: "Akt\xEDv + elm\xFAlt 14 nap (aj\xE1nlott f\u0151pr\xF3b\xE1hoz)" },
            { value: "active_only", label: "Csak akt\xEDv hib\xE1k" },
            { value: "off", label: "Kikapcsolva" }
          ];
          for (const wo of winOpts) {
            const o = createEl("option", { text: wo.label, attrs: { value: wo.value } });
            if (wo.value === mistakeWindow) o.selected = true;
            winSelect.appendChild(o);
          }
          winSelect.value = mistakeWindow;
          winSelect.disabled = busyAction !== null;
          winSelect.addEventListener(
            "change",
            () => {
              const val = winSelect.value;
              if (val === "active_14d" || val === "active_only" || val === "off") {
                mistakeWindow = val;
                renderDialog();
              }
            },
            { signal: sig }
          );
          winField.appendChild(winSelect);
          optionsGrid.appendChild(winField);
          nodes.push(optionsGrid);
          if (mode === "strict") {
            nodes.push(
              createEl("div", {
                className: "ep-muted ep-small ep-mock-mode-hint",
                text: "Szigor\xFA vizsgam\xF3d: kevert, el\u0151re nem jel\xF6lt t\xE9telek, k\xE9retlen seg\xEDts\xE9g n\xE9lk\xFCl, a v\xE9g\xE9n t\xE9telenk\xE9nti \xE9rt\xE9kel\xE9ssel."
              })
            );
          }
          const counts = computeMockPreviewCounts(meta, selectedIds, mistakeWindow);
          const previewBar = createEl("div", { className: "ep-mock-preview-bar ep-small" });
          if (counts.topicCount === 0) {
            previewBar.appendChild(
              createEl("span", {
                className: "ep-mock-warning",
                text: "Legal\xE1bb 1 t\xE9telt v\xE1lassz ki a f\u0151pr\xF3ba ind\xEDt\xE1s\xE1hoz."
              })
            );
          } else {
            const mistakeText = mistakeWindow === "off" ? "hibat\xE1r kikapcsolva" : counts.mistakeCount > COURSE_MOCK_MISTAKES_MAX_ENTRIES ? `${COURSE_MOCK_MISTAKES_MAX_ENTRIES}/${counts.mistakeCount} prioriz\xE1lt mentett hiba (rejtett visszatesztel\xE9s)` : `${counts.mistakeCount} mentett hiba (rejtett visszatesztel\xE9s)`;
            const suffix = loadingMeta ? " \xB7 adatok friss\xEDt\xE9se\u2026" : "";
            previewBar.appendChild(
              createEl("span", {
                text: `${counts.topicCount} t\xE9tel \xB7 ${mistakeText} \xB7 ${counts.questionCount} val\xF3di vizsgak\xE9rd\xE9s-minta${suffix}`
              })
            );
          }
          nodes.push(previewBar);
          if (inlineError) {
            nodes.push(createEl("div", { className: "ep-banner ep-banner-error ep-small", text: inlineError }));
          }
          const footer = createEl("div", { className: "ep-dialog-footer" });
          const cancelSlot = createEl("span");
          const copySlot = createEl("span");
          const launchSlot = createEl("span");
          footer.append(cancelSlot, copySlot, launchSlot);
          ctx.ui.mountButton(
            cancelSlot,
            {
              label: "M\xE9gse",
              variant: "ghost",
              disabled: busyAction !== null,
              onClick: () => handle.dispose()
            },
            { signal: sig }
          );
          ctx.ui.mountButton(
            copySlot,
            {
              label: busyAction === "copy" ? "M\xE1sol\xE1s\u2026" : "Prompt m\xE1sol\xE1sa",
              icon: STATIC_COPY_SVG,
              variant: "secondary",
              disabled: busyAction !== null || selectedIds.size === 0,
              onClick: () => {
                void handleCopyPrompt();
              }
            },
            { signal: sig }
          );
          ctx.ui.mountButton(
            launchSlot,
            {
              label: busyAction === "launch" ? "Ind\xEDt\xE1s\u2026" : "F\u0151pr\xF3ba ind\xEDt\xE1sa",
              icon: STATIC_TARGET_SVG,
              variant: "default",
              disabled: busyAction !== null || selectedIds.size === 0,
              onClick: () => {
                void handleLaunch();
              }
            },
            { signal: sig }
          );
          nodes.push(footer);
          root.replaceChildren(...nodes);
        }
        renderDialog();
        void fetchMetadataForCourse(currentCourseId, false);
      }
    },
    { signal: opts.signal }
  );
}

// src/syllabus-extractor.ts
function formatDocumentExtractionError(error) {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const lower = raw.toLowerCase();
  if (lower.includes("ocr")) {
    return "Ez a PDF szkennelt (k\xE9p-alap\xFA), OCR nem t\xE1mogatott. Illeszd be a tematika sz\xF6veg\xE9t k\xF6zvetlen\xFCl, vagy haszn\xE1lj sz\xF6veges PDF/Markdown/TXT f\xE1jlt.";
  }
  if (lower.includes("blank") || lower.includes("no extractable text") || lower.includes("contains no text") || lower.includes("empty")) {
    return "A f\xE1jl \xFCres vagy nem tartalmaz kinyerhet\u0151 sz\xF6veget. Ellen\u0151rizd a dokumentumot, vagy illeszd be k\xE9zzel a t\xE9telsort.";
  }
  if (lower.includes("413") || lower.includes("too large") || lower.includes("limit") || lower.includes("25 mib")) {
    return "A kiv\xE1lasztott f\xE1jl t\xFAl nagy (meghaladja a m\xE9retkorl\xE1tot). Darabold kisebb r\xE9szekre vagy m\xE1sold be a tematika sz\xF6veg\xE9t.";
  }
  if (lower.includes("409") || lower.includes("busy")) {
    return "Egy m\xE1sik dokumentum-feldolgoz\xE1s m\xE9g folyamatban van. V\xE1rj n\xE9h\xE1ny m\xE1sodpercet \xE9s pr\xF3b\xE1ld \xFAjra.";
  }
  if (raw.trim()) return `Dokumentum-feldolgoz\xE1si hiba: ${raw.trim()}`;
  return "Nem siker\xFClt feldolgozni a kiv\xE1lasztott f\xE1jlt.";
}

// src/question-bank-view.ts
var DIFFICULTY_LABEL = {
  easy: "K\xF6nny\u0171",
  medium: "K\xF6zepes",
  hard: "Neh\xE9z"
};
function renderQuestionBankPanel(ctx, containerId, containerName, targets, signal, callbacks) {
  const root = createEl("div", { className: "ep-qbank-panel" });
  const targetTitleByKey = new Map(targets.map((t) => [t.targetKey, t.title]));
  let loadedData = null;
  let loading = true;
  let extracting = false;
  let saving = false;
  let savingStyleProfile = false;
  let styleProfileDraft = "";
  let rawPaperText = "";
  let sourceName = null;
  let localError = null;
  let preview = null;
  let previewChecked = [];
  const innerHost = createEl("div", { className: "ep-qbank-inner" });
  root.appendChild(innerHost);
  let innerAbort = null;
  signal.addEventListener(
    "abort",
    () => {
      innerAbort?.abort();
    },
    { once: true }
  );
  async function loadQuestions() {
    loading = true;
    renderInner();
    try {
      const res = await ctx.call("get-question-bank", { containerId });
      if (signal.aborted) return;
      loadedData = res;
      styleProfileDraft = res.styleProfile;
      localError = null;
    } catch (err) {
      if (signal.aborted) return;
      localError = formatErrorMessage(err);
    } finally {
      loading = false;
      if (!signal.aborted) renderInner();
    }
  }
  function openManualQuestionDialog() {
    if (signal.aborted) return;
    const handle = ctx.ui.openDialog(
      {
        title: "\xDAj vizsgak\xE9rd\xE9s felv\xE9tele",
        content: (dlgEl, dlgSignal) => {
          const box = createEl("div", { className: "ep-dialog" });
          box.appendChild(createEl("h2", { className: "ep-dialog-title", text: "\xDAj vizsgak\xE9rd\xE9s (0 AI)" }));
          const textArea = createEl("textarea", {
            className: "ep-textarea",
            attrs: { rows: "4", placeholder: "M\xE1sold be a val\xF3di vizsgak\xE9rd\xE9s sz\xF6veg\xE9t..." }
          });
          const targetSelect = createEl("select", { className: "ep-select" });
          targetSelect.appendChild(createEl("option", { text: "\u2014 Nincs t\xE9telhez rendelve \u2014", attrs: { value: "" } }));
          for (const t of targets) {
            targetSelect.appendChild(createEl("option", { text: t.title, attrs: { value: t.targetKey } }));
          }
          const typeInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "text", placeholder: "pl. sz\xE1m\xEDt\xE1s, bizony\xEDt\xE1s, defin\xEDci\xF3" }
          });
          typeInput.value = "elm\xE9let";
          const diffSelect = createEl("select", { className: "ep-select" });
          for (const d of ["easy", "medium", "hard"]) {
            const opt = createEl("option", { text: DIFFICULTY_LABEL[d], attrs: { value: d } });
            if (d === "medium") opt.selected = true;
            diffSelect.appendChild(opt);
          }
          const imageRefInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "text", maxlength: "256", placeholder: "pl. abra/diagram.png (opcion\xE1lis)" }
          });
          const errEl = createEl("div", { className: "ep-inline-error" });
          errEl.hidden = true;
          box.appendChild(errEl);
          const form = createEl("div", { className: "ep-form" });
          form.append(
            createEl("label", { className: "ep-field" }, createEl("span", { text: "K\xE9rd\xE9s sz\xF6vege" }), textArea),
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Kapcsolt t\xE9tel / csom\xF3pont" }), targetSelect),
            createEl("label", { className: "ep-field" }, createEl("span", { text: "K\xE9rd\xE9st\xEDpus" }), typeInput),
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Neh\xE9zs\xE9g" }), diffSelect),
            createEl("label", { className: "ep-field" }, createEl("span", { text: "K\xE9p hivatkoz\xE1s (assets/ al\xF3l, opcion\xE1lis)" }), imageRefInput)
          );
          box.appendChild(form);
          const footer = createEl("div", { className: "ep-dialog-footer" });
          const cancelSlot = createEl("span");
          const saveSlot = createEl("span");
          footer.append(cancelSlot, saveSlot);
          box.appendChild(footer);
          dlgEl.appendChild(box);
          ctx.ui.mountButton(
            cancelSlot,
            { label: "M\xE9gse", variant: "ghost", onClick: () => handle.dispose() },
            { signal: dlgSignal }
          );
          ctx.ui.mountButton(
            saveSlot,
            {
              label: "Ment\xE9s",
              variant: "default",
              onClick: async () => {
                errEl.hidden = true;
                try {
                  const next = await ctx.call("save-exam-questions", {
                    containerId,
                    items: [
                      {
                        text: textArea.value.trim(),
                        targetKey: targetSelect.value || null,
                        questionType: typeInput.value.trim() || "egy\xE9b",
                        difficulty: diffSelect.value,
                        ...imageRefInput.value.trim() ? { imageRef: imageRefInput.value.trim() } : {}
                      }
                    ],
                    todayIso: localTodayIso()
                  });
                  handle.dispose();
                  callbacks.onSnapshotUpdated(next, "Vizsgak\xE9rd\xE9s elmentve.");
                  await loadQuestions();
                } catch (err) {
                  errEl.textContent = formatErrorMessage(err);
                  errEl.hidden = false;
                }
              }
            },
            { signal: dlgSignal }
          );
        }
      },
      { signal }
    );
  }
  function openImportQuestionsDialog() {
    if (signal.aborted) return;
    const handle = ctx.ui.openDialog(
      {
        title: "K\xE9rd\xE9sbank import (.json)",
        content: (dlgEl, dlgSignal) => {
          const box = createEl("div", { className: "ep-dialog" });
          box.appendChild(createEl("h2", { className: "ep-dialog-title", text: "K\xE9rd\xE9sbank import\xE1l\xE1sa" }));
          const area = createEl("textarea", {
            className: "ep-textarea ep-mono",
            attrs: { rows: "8", placeholder: "Illeszd be az export\xE1lt question-bank JSON-t..." }
          });
          const errEl = createEl("div", { className: "ep-inline-error" });
          errEl.hidden = true;
          box.append(errEl, area);
          const footer = createEl("div", { className: "ep-dialog-footer" });
          const cancelSlot = createEl("span");
          const mergeSlot = createEl("span");
          footer.append(cancelSlot, mergeSlot);
          box.appendChild(footer);
          dlgEl.appendChild(box);
          ctx.ui.mountButton(
            cancelSlot,
            { label: "M\xE9gse", variant: "ghost", onClick: () => handle.dispose() },
            { signal: dlgSignal }
          );
          ctx.ui.mountButton(
            mergeSlot,
            {
              label: "Import\xE1l\xE1s (\xF6sszef\xE9s\xFCl\xE9s)",
              variant: "default",
              onClick: async () => {
                errEl.hidden = true;
                try {
                  const next = await ctx.call("import-question-bank", {
                    mode: "merge",
                    rawJson: area.value,
                    todayIso: localTodayIso()
                  });
                  handle.dispose();
                  callbacks.onSnapshotUpdated(next, "K\xE9rd\xE9sbank sikeresen import\xE1lva.");
                  await loadQuestions();
                } catch (err) {
                  errEl.textContent = formatErrorMessage(err);
                  errEl.hidden = false;
                }
              }
            },
            { signal: dlgSignal }
          );
        }
      },
      { signal }
    );
  }
  function renderInner() {
    if (signal.aborted) return;
    innerAbort?.abort();
    innerAbort = new AbortController();
    const s = innerAbort.signal;
    innerHost.replaceChildren();
    if (localError) {
      innerHost.appendChild(createEl("div", { className: "ep-inline-error", text: localError }));
    }
    const topBar = createEl("div", { className: "ep-hero-head" });
    topBar.appendChild(
      createEl("span", {
        className: "ep-muted ep-small",
        text: `${containerName} \u2014 val\xF3di vizsgak\xE9rd\xE9sek (Practice referencia-mint\xE1k)`
      })
    );
    const btnGroup = createEl("div", { className: "ep-action-group" });
    const manualSlot = createEl("span");
    const expSlot = createEl("span");
    const impSlot = createEl("span");
    btnGroup.append(manualSlot, expSlot, impSlot);
    ctx.ui.mountButton(
      manualSlot,
      { label: "K\xE9zi k\xE9rd\xE9s", icon: STATIC_PLUS_SVG, variant: "outline", size: "xs", onClick: openManualQuestionDialog },
      { signal: s }
    );
    ctx.ui.mountButton(
      expSlot,
      {
        label: "Export",
        icon: STATIC_EXPORT_SVG,
        variant: "ghost",
        size: "xs",
        onClick: async () => {
          try {
            const res = await ctx.call("export-question-bank", {});
            await copyTextWithDialogFallback(ctx, "K\xE9rd\xE9sbank export (.json)", res.json, s);
          } catch (err) {
            callbacks.onError(err);
          }
        }
      },
      { signal: s }
    );
    ctx.ui.mountButton(
      impSlot,
      { label: "Import", icon: STATIC_IMPORT_SVG, variant: "ghost", size: "xs", onClick: openImportQuestionsDialog },
      { signal: s }
    );
    topBar.appendChild(btnGroup);
    innerHost.appendChild(topBar);
    const uploadCard = createEl("div", { className: "ep-qbank-upload-card" });
    const fileRow = createEl("div", { className: "ep-qbank-file-row" });
    const fileInput = createEl("input", {
      className: "ep-sr-only",
      attrs: { type: "file", accept: ".pdf,.md,.txt,text/plain,text/markdown,application/pdf" }
    });
    const fileLabelBtn = createEl(
      "label",
      { className: "ep-file-picker-btn" },
      createEl("span", { text: "F\xE1jl kiv\xE1laszt\xE1sa (PDF / MD / TXT)" }),
      fileInput
    );
    const fileHint = createEl("span", {
      className: "ep-muted ep-small",
      text: sourceName ? `Forr\xE1s: ${sourceName}` : "Nincs f\xE1jl kiv\xE1lasztva"
    });
    fileInput.addEventListener(
      "change",
      async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        localError = null;
        sourceName = file.name;
        try {
          const converted = await ctx.documents.toMarkdown(file, { signal: s });
          const md = converted.markdown?.trim() ?? "";
          if (!md) {
            localError = "A felt\xF6lt\xF6tt PDF nem tartalmaz kiolvashat\xF3 sz\xF6veget (szkennelt/OCR-mentes dokumentum). M\xE1sold be a k\xE9rd\xE9seket k\xE9zzel az al\xE1bbi mez\u0151be!";
          } else {
            rawPaperText = md;
          }
        } catch (err) {
          localError = `${formatDocumentExtractionError(err)} Beillesztheted a sz\xF6veget k\xF6zvetlen\xFCl az al\xE1bbi mez\u0151be is.`;
        }
        if (!signal.aborted) renderInner();
      },
      { signal: s }
    );
    fileRow.append(fileLabelBtn, fileHint);
    uploadCard.appendChild(fileRow);
    const paperArea = createEl("textarea", {
      className: "ep-textarea",
      attrs: {
        rows: "4",
        placeholder: "Illessz be ide egy kor\xE1bbi vizsgasort \u2014 az AI kinyeri a val\xF3di k\xE9rd\xE9seket \xE9s hozz\xE1rendeli a t\xE9teleidhez (0 kital\xE1lt vari\xE1ns)."
      }
    });
    paperArea.value = rawPaperText;
    paperArea.addEventListener(
      "input",
      () => {
        rawPaperText = paperArea.value;
      },
      { signal: s }
    );
    uploadCard.appendChild(paperArea);
    const extractBar = createEl("div", { className: "ep-action-group" });
    const extractSlot = createEl("span");
    extractBar.appendChild(extractSlot);
    ctx.ui.mountButton(
      extractSlot,
      {
        label: extracting ? "Kinyer\xE9s folyamatban..." : "K\xE9rd\xE9sek kinyer\xE9se (AI)",
        icon: STATIC_SPARKLES_SVG,
        variant: "secondary",
        size: "sm",
        disabled: extracting || saving,
        onClick: async () => {
          if (!rawPaperText.trim()) {
            localError = "Illessz be vizsgasor sz\xF6veget vagy t\xF6lts fel egy f\xE1jlt el\u0151bb.";
            renderInner();
            return;
          }
          extracting = true;
          localError = null;
          renderInner();
          try {
            const res = await ctx.call("extract-exam-questions", {
              containerId,
              rawText: rawPaperText,
              sourceName
            });
            if (signal.aborted) return;
            preview = res;
            previewChecked = res.questions.map(() => true);
          } catch (err) {
            if (!signal.aborted) localError = formatErrorMessage(err);
          } finally {
            extracting = false;
            if (!signal.aborted) renderInner();
          }
        }
      },
      { signal: s }
    );
    uploadCard.appendChild(extractBar);
    innerHost.appendChild(uploadCard);
    if (preview) {
      const prevBox = createEl("div", { className: "ep-strategy-preview" });
      prevBox.appendChild(
        createEl("h4", {
          className: "ep-sub-title",
          text: `Kinyert k\xE9rd\xE9sek el\u0151n\xE9zete (${preview.questions.length} db) \xB7 ${preview.modelUsed}`
        })
      );
      if (preview.styleProfile) {
        prevBox.appendChild(
          createEl("div", { className: "ep-small ep-muted", text: `Vizsgast\xEDlus: ${preview.styleProfile}` })
        );
      }
      const list = createEl("div", { className: "ep-compact-list" });
      preview.questions.forEach((cand, idx) => {
        const row = createEl("label", { className: "ep-check-row ep-qbank-preview-row" });
        const cb = createEl("input", { attrs: { type: "checkbox" } });
        cb.checked = previewChecked[idx] ?? true;
        cb.addEventListener(
          "change",
          () => {
            previewChecked[idx] = cb.checked;
          },
          { signal: s }
        );
        const tLabel = cand.targetKey ? targetTitleByKey.get(cand.targetKey) ?? cand.targetKey : "Nincs t\xE9telhez k\xF6tve";
        row.append(
          cb,
          createEl("span", {
            className: "ep-small",
            text: `${cand.text} [${cand.questionType} \xB7 ${DIFFICULTY_LABEL[cand.difficulty]} \xB7 ${tLabel}]`
          })
        );
        list.appendChild(row);
      });
      prevBox.appendChild(list);
      const prevActions = createEl("div", { className: "ep-action-group" });
      const saveSlot = createEl("span");
      const discardSlot = createEl("span");
      prevActions.append(saveSlot, discardSlot);
      ctx.ui.mountButton(
        saveSlot,
        {
          label: saving ? "Ment\xE9s..." : "Kijel\xF6ltek ment\xE9se",
          variant: "default",
          size: "sm",
          disabled: saving,
          onClick: async () => {
            if (!preview) return;
            const chosen = preview.questions.filter((_, idx) => previewChecked[idx] !== false);
            if (chosen.length === 0) {
              localError = "Legal\xE1bb egy k\xE9rd\xE9st jel\xF6lj ki ment\xE9shez.";
              renderInner();
              return;
            }
            saving = true;
            localError = null;
            renderInner();
            try {
              const next = await ctx.call("save-exam-questions", {
                containerId,
                items: chosen,
                styleProfile: preview.styleProfile,
                sourceName,
                todayIso: localTodayIso()
              });
              if (signal.aborted) return;
              preview = null;
              rawPaperText = "";
              callbacks.onSnapshotUpdated(next, `${chosen.length} vizsgak\xE9rd\xE9s elmentve.`);
              await loadQuestions();
            } catch (err) {
              if (!signal.aborted) localError = formatErrorMessage(err);
            } finally {
              saving = false;
              if (!signal.aborted) renderInner();
            }
          }
        },
        { signal: s }
      );
      ctx.ui.mountButton(
        discardSlot,
        {
          label: "Elvet\xE9s",
          variant: "ghost",
          size: "sm",
          onClick: () => {
            preview = null;
            renderInner();
          }
        },
        { signal: s }
      );
      prevBox.appendChild(prevActions);
      innerHost.appendChild(prevBox);
    }
    if (loading && !loadedData) {
      innerHost.appendChild(createEl("div", { className: "ep-muted ep-small", text: "K\xE9rd\xE9sbank bet\xF6lt\xE9se..." }));
      return;
    }
    const savedQuestions = loadedData?.questions ?? [];
    const styleCard = createEl("div", { className: "ep-qbank-upload-card" });
    const styleHead = createEl("div", { className: "ep-hero-head" });
    styleHead.appendChild(
      createEl("span", { className: "ep-small", text: "Kurzus vizsgast\xEDlus-profil" })
    );
    const styleCounter = createEl("span", {
      className: "ep-small ep-muted",
      text: `${styleProfileDraft.length} / ${MAX_STYLE_PROFILE_LEN}`
    });
    styleHead.appendChild(styleCounter);
    styleCard.appendChild(styleHead);
    const styleArea = createEl("textarea", {
      className: "ep-textarea",
      attrs: {
        rows: "3",
        maxlength: String(MAX_STYLE_PROFILE_LEN),
        placeholder: "\xCDrd le r\xF6viden a tant\xE1rgy vizsgast\xEDlus\xE1t (pl. r\xF6vid defin\xEDci\xF3k + 2 bizony\xEDt\xE1si/sz\xE1m\xEDt\xE1si feladat, szigor\xFA jel\xF6l\xE9s)..."
      }
    });
    styleArea.value = styleProfileDraft;
    styleCard.appendChild(styleArea);
    const styleActions = createEl("div", { className: "ep-action-group" });
    const styleSaveSlot = createEl("span");
    styleActions.appendChild(styleSaveSlot);
    const styleSaveBtn = ctx.ui.mountButton(
      styleSaveSlot,
      {
        label: savingStyleProfile ? "Ment\xE9s..." : "Ment\xE9s",
        variant: "outline",
        size: "xs",
        disabled: savingStyleProfile || styleProfileDraft.length > MAX_STYLE_PROFILE_LEN,
        onClick: async () => {
          if (savingStyleProfile) return;
          savingStyleProfile = true;
          localError = null;
          renderInner();
          try {
            const next = await ctx.call("update-style-profile", {
              containerId,
              styleProfile: styleProfileDraft,
              todayIso: localTodayIso()
            });
            if (signal.aborted) return;
            savingStyleProfile = false;
            callbacks.onSnapshotUpdated(next, "Vizsgast\xEDlus-profil elmentve.");
            await loadQuestions();
          } catch (err) {
            if (!signal.aborted) {
              localError = formatErrorMessage(err);
            }
          } finally {
            savingStyleProfile = false;
            if (!signal.aborted) {
              renderInner();
            }
          }
        }
      },
      { signal: s }
    );
    styleArea.addEventListener(
      "input",
      () => {
        styleProfileDraft = styleArea.value;
        styleCounter.textContent = `${styleProfileDraft.length} / ${MAX_STYLE_PROFILE_LEN}`;
        styleSaveBtn.update({
          disabled: savingStyleProfile || styleProfileDraft.length > MAX_STYLE_PROFILE_LEN
        });
      },
      { signal: s }
    );
    styleCard.appendChild(styleActions);
    innerHost.appendChild(styleCard);
    if (savedQuestions.length === 0) {
      innerHost.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: "M\xE9g nincs mentett vizsgak\xE9rd\xE9s ehhez a tant\xE1rgyhoz."
        })
      );
      return;
    }
    const savedList = createEl("div", { className: "ep-compact-list" });
    for (const q of savedQuestions) {
      const row = createEl("div", { className: "ep-compact-row" });
      const info = createEl("div", { className: "ep-qbank-item-info" });
      info.appendChild(createEl("div", { className: "ep-small", text: q.text }));
      const meta = createEl("div", { className: "ep-hero-row-meta" });
      meta.append(
        createEl("span", { className: "ep-reason-pill", text: q.questionType }),
        createEl("span", { className: "ep-reason-pill", text: DIFFICULTY_LABEL[q.difficulty] })
      );
      if (q.targetKey) {
        meta.appendChild(
          createEl("span", {
            className: "ep-source-tag",
            text: targetTitleByKey.get(q.targetKey) ?? q.targetKey
          })
        );
      }
      if (q.imageRef) {
        meta.appendChild(
          createEl("span", {
            className: "ep-source-tag",
            text: `K\xE9p: ${q.imageRef}`,
            title: `plugin-asset://exam-planner/assets/${q.imageRef}`
          })
        );
      }
      if (q.sourceName) {
        meta.appendChild(createEl("span", { className: "ep-muted ep-small", text: q.sourceName }));
      }
      info.appendChild(meta);
      const delSlot = createEl("span");
      ctx.ui.mountButton(
        delSlot,
        {
          label: "T\xF6rl\xE9s",
          variant: "ghost",
          size: "xs",
          onClick: async () => {
            try {
              const next = await ctx.call("delete-exam-question", {
                questionId: q.id,
                todayIso: localTodayIso()
              });
              callbacks.onSnapshotUpdated(next, "Vizsgak\xE9rd\xE9s t\xF6r\xF6lve.");
              await loadQuestions();
            } catch (err) {
              callbacks.onError(err);
            }
          }
        },
        { signal: s }
      );
      row.append(info, delSlot);
      savedList.appendChild(row);
    }
    innerHost.appendChild(savedList);
  }
  void loadQuestions();
  return root;
}

// src/roadmap-view.ts
function formatGpsBadge(ex) {
  if (ex.status === "done") {
    return { text: "K\xE9sz", color: "var(--lh-success, #22c55e)" };
  }
  if (ex.status === "expired") {
    return { text: "Lej\xE1rt", color: "var(--muted-foreground)" };
  }
  if (ex.marginDays === null) {
    return { text: "\xDCtemterv", color: "var(--muted-foreground)" };
  }
  if (ex.marginDays >= 2) {
    return { text: `+${ex.marginDays} nap puffer`, color: "var(--lh-success, #22c55e)" };
  }
  if (ex.marginDays >= 0) {
    return { text: "Szoros", color: "var(--lh-warning, #f59e0b)" };
  }
  const delay = Math.abs(ex.marginDays);
  const extra = ex.extraMinutesPerDayNeeded > 0 ? ` \xB7 +${ex.extraMinutesPerDayNeeded} perc/nap` : "";
  return { text: `${delay} nap cs\xFAsz\xE1s${extra}`, color: "var(--lh-warning, #f59e0b)" };
}
function clampPct(v) {
  return Math.max(0, Math.min(100, v));
}
function renderRoadmapView(ctx, snap, viewState, signal, callbacks) {
  const section = createEl("section", { className: "ep-section ep-roadmap-view" });
  const baseRoadmap = snap.adaptiveRoadmap;
  const visibleExams = baseRoadmap.exams.filter((e) => e.status !== "expired");
  if (visibleExams.length === 0) {
    const empty = createEl("div", { className: "ep-empty-state" });
    empty.appendChild(createEl("h3", { text: "M\xE9g nincs akt\xEDv j\xF6v\u0151beli vizsg\xE1d az \xFCtemtervhez" }));
    empty.appendChild(
      createEl("p", {
        className: "ep-muted",
        text: "Adj meg vizsgad\xE1tumot egy tant\xE1rgyhoz vagy Learning Path-hoz \u2014 a t\xF6bb-vizsg\xE1s GPS automatikusan megmutatja a v\xE1rhat\xF3 k\xE9sz\xFCl\xE9si id\u0151pontokat."
      })
    );
    const btnSlot = createEl("div");
    ctx.ui.mountButton(
      btnSlot,
      {
        label: "\xDAj tant\xE1rgy felv\xE9tele",
        icon: STATIC_PLUS_SVG,
        variant: "default",
        onClick: callbacks.onOpenNewCourse
      },
      { signal }
    );
    empty.appendChild(btnSlot);
    section.appendChild(empty);
    return section;
  }
  const sliderDefaultMins = Math.max(
    45,
    Math.min(240, Math.round(baseRoadmap.calibration.effectiveActiveDayMinutes / 5) * 5)
  );
  let currentWhatIfMinutes = viewState.whatIfMinutes;
  let currentSelectedId = viewState.selectedContainerId;
  const computeActiveRoadmap = () => {
    if (currentWhatIfMinutes === null) return baseRoadmap;
    return simulateMultiExamRoadmap({
      todayIso: baseRoadmap.todayIso,
      exams: buildClientWhatIfInputs(baseRoadmap),
      calibration: baseRoadmap.calibration,
      dailyPracticeCap: snap.practiceSettings.dailyPracticeCap,
      totalDueTodayCount: snap.smartDashboard.totalDuePracticeCount,
      overrideActiveDayMinutes: currentWhatIfMinutes,
      appliedOverlay: baseRoadmap.appliedOverlay,
      hydratingTelemetry: baseRoadmap.hydratingTelemetry
    });
  };
  const initialActiveRoadmap = computeActiveRoadmap();
  const formatWhatIfLabelText = (mins) => {
    const shown = mins ?? sliderDefaultMins;
    return `Mi lenne, ha\u2026? Akt\xEDv napi id\u0151: ${shown} perc${mins !== null ? " (szimul\xE1ci\xF3)" : ""}`;
  };
  const formatCapacityText = (rm) => `Kapacit\xE1s: ${rm.totalDailyCapacityTEU.toFixed(1)} TEU/nap (${Math.round(baseRoadmap.calibration.minutesPerTEU)} perc/t\xE9tel)`;
  const toolbar = createEl("div", { className: "ep-roadmap-toolbar" });
  const calGroup = createEl("div", { className: "ep-roadmap-cal-group" });
  const calBadgeSlot = createEl("span");
  ctx.ui.mountBadge(
    calBadgeSlot,
    {
      text: baseRoadmap.calibration.calibrationLabel,
      color: baseRoadmap.calibration.calibrationLevel === "calibrated" ? "var(--lh-success, #22c55e)" : "var(--muted-foreground)"
    },
    { signal }
  );
  const capacityReadout = createEl("span", {
    className: "ep-muted ep-small",
    text: formatCapacityText(initialActiveRoadmap),
    title: "1 TEU = 1 \xE1tlagos t\xE9telnyi tanul\xE1si munka (az AI Strat\xE9ga vagy az elakad\xE1s alapj\xE1n nehezebb t\xE9telek 1,5\u20133,0 TEU-t \xE9rnek)."
  });
  calGroup.append(calBadgeSlot, capacityReadout);
  toolbar.appendChild(calGroup);
  const whatIfBox = createEl("div", { className: "ep-whatif-box" });
  const whatIfLabel = createEl("label", {
    className: "ep-small ep-whatif-label",
    text: formatWhatIfLabelText(currentWhatIfMinutes)
  });
  const slider = createEl("input", {
    className: "ep-whatif-slider",
    attrs: {
      type: "range",
      min: "45",
      max: "240",
      step: "5",
      "aria-label": "Mi lenne, ha napi akt\xEDv tanul\xE1si id\u0151 (perc)"
    }
  });
  slider.value = String(currentWhatIfMinutes ?? sliderDefaultMins);
  const resetWhatIfSlot = createEl("span");
  resetWhatIfSlot.hidden = currentWhatIfMinutes === null;
  ctx.ui.mountButton(
    resetWhatIfSlot,
    {
      label: "Alap temp\xF3",
      variant: "ghost",
      size: "xs",
      onClick: () => applyWhatIfMinutes(null)
    },
    { signal }
  );
  whatIfBox.append(whatIfLabel, slider, resetWhatIfSlot);
  toolbar.appendChild(whatIfBox);
  const strategyActions = createEl("div", { className: "ep-action-group" });
  const aiBtnSlot = createEl("span");
  ctx.ui.mountButton(
    aiBtnSlot,
    {
      label: viewState.generatingStrategy ? "Elemz\xE9s..." : "AI Strat\xE9ga",
      icon: STATIC_SPARKLES_SVG,
      variant: "secondary",
      size: "sm",
      disabled: viewState.generatingStrategy || viewState.applyingStrategy,
      onClick: callbacks.onGenerateStrategy
    },
    { signal }
  );
  strategyActions.appendChild(aiBtnSlot);
  const hasAppliedOverlay = baseRoadmap.appliedOverlay !== null && (Object.keys(baseRoadmap.appliedOverlay.effortWeights).length > 0 || Boolean(baseRoadmap.appliedOverlay.summaryHu));
  if (hasAppliedOverlay) {
    const resetOverlaySlot = createEl("span");
    ctx.ui.mountButton(
      resetOverlaySlot,
      {
        label: "Vissza\xE1ll\xEDt\xE1s alapra",
        variant: "ghost",
        size: "sm",
        onClick: callbacks.onResetOverlay
      },
      { signal }
    );
    strategyActions.appendChild(resetOverlaySlot);
  }
  toolbar.appendChild(strategyActions);
  section.appendChild(toolbar);
  if (hasAppliedOverlay && !viewState.strategyPreview && baseRoadmap.appliedOverlay) {
    const appliedBox = createEl("div", { className: "ep-strategy-applied-bar" });
    appliedBox.appendChild(
      createEl("div", {
        className: "ep-small",
        text: `Akt\xEDv AI s\xFAlyoz\xE1s (${Object.keys(baseRoadmap.appliedOverlay.effortWeights).length} t\xE9tel): ${baseRoadmap.appliedOverlay.summaryHu}`
      })
    );
    if (baseRoadmap.appliedOverlay.triageAdvice) {
      appliedBox.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: baseRoadmap.appliedOverlay.triageAdvice
        })
      );
    }
    section.appendChild(appliedBox);
  }
  if (viewState.strategyPreview) {
    const prev = viewState.strategyPreview;
    const previewCard = createEl("div", { className: "ep-strategy-preview" });
    const previewHead = createEl("div", { className: "ep-hero-head" });
    previewHead.append(
      createEl("h3", { className: "ep-sub-title", text: "AI Strat\xE9ga el\u0151n\xE9zet (m\xE9g nincs elmentve)" }),
      createEl("span", { className: "ep-muted ep-small", text: prev.modelUsed })
    );
    previewCard.appendChild(previewHead);
    previewCard.appendChild(createEl("p", { className: "ep-small", text: prev.summaryHu }));
    if (prev.triageAdvice) {
      previewCard.appendChild(
        createEl("div", {
          className: "ep-triage-note ep-small",
          text: prev.triageAdvice
        })
      );
    }
    if (prev.etaDiffs.length > 0) {
      const diffTable = createEl("div", { className: "ep-eta-diff-table" });
      for (const row of prev.etaDiffs) {
        const tr = createEl("div", { className: "ep-eta-diff-row ep-small" });
        const dot = createEl("span", { className: "ep-color-dot" });
        dot.style.backgroundColor = row.containerColor;
        tr.append(
          dot,
          createEl("strong", { text: row.containerName }),
          createEl("span", {
            className: "ep-muted",
            text: `El\u0151tte: ${row.beforeEtaDate ?? "\u2014"} \u2192 Ut\xE1na: ${row.afterEtaDate ?? "\u2014"} (vizsga: ${row.examDate})`
          })
        );
        diffTable.appendChild(tr);
      }
      previewCard.appendChild(diffTable);
    }
    if (prev.weightProposals.length > 0) {
      const weightsList = createEl("ul", { className: "ep-weight-proposal-list" });
      for (const wp of prev.weightProposals.slice(0, 12)) {
        weightsList.appendChild(
          createEl("li", {
            className: "ep-small",
            text: `${wp.containerName ? `${wp.containerName} \xB7 ` : ""}${wp.title}: ${wp.currentWeight}\xD7 \u2192 ${wp.proposedWeight}\xD7 (${wp.reason})`
          })
        );
      }
      previewCard.appendChild(weightsList);
    }
    const previewBtns = createEl("div", { className: "ep-action-group" });
    const acceptSlot = createEl("span");
    const rejectSlot = createEl("span");
    previewBtns.append(acceptSlot, rejectSlot);
    ctx.ui.mountButton(
      acceptSlot,
      {
        label: viewState.applyingStrategy ? "Ment\xE9s..." : "Elfogad\xE1s",
        variant: "default",
        size: "sm",
        disabled: viewState.applyingStrategy,
        onClick: () => callbacks.onApplyStrategy(prev)
      },
      { signal }
    );
    ctx.ui.mountButton(
      rejectSlot,
      {
        label: "Elvet\xE9s",
        variant: "ghost",
        size: "sm",
        disabled: viewState.applyingStrategy,
        onClick: callbacks.onDismissPreview
      },
      { signal }
    );
    previewCard.appendChild(previewBtns);
    section.appendChild(previewCard);
  }
  const dynamicHost = createEl("div", { className: "ep-roadmap-dynamic" });
  section.appendChild(dynamicHost);
  let dynamicAbort = null;
  signal.addEventListener(
    "abort",
    () => {
      dynamicAbort?.abort();
      dynamicAbort = null;
    },
    { once: true }
  );
  function renderDynamicContent(activeRoadmap) {
    if (signal.aborted) return;
    dynamicAbort?.abort();
    dynamicAbort = new AbortController();
    const dynSignal = dynamicAbort.signal;
    const activeExams = activeRoadmap.exams.filter((e) => e.status !== "expired");
    const maxDaySpan = Math.max(
      7,
      ...activeExams.map((ex) => {
        const etaDays = ex.etaDate ? diffCalendarDays(activeRoadmap.todayIso, ex.etaDate) : ex.daysUntilExam;
        return Math.max(ex.daysUntilExam, etaDays);
      })
    );
    const lanesCard = createEl("div", { className: "ep-gps-lanes-card" });
    const axisHeader = createEl("div", { className: "ep-gps-axis-header ep-muted ep-small" });
    axisHeader.append(
      createEl("span", { text: `Ma (${activeRoadmap.todayIso})` }),
      createEl("span", { text: `Id\u0151tengely: ${maxDaySpan} nap` })
    );
    lanesCard.appendChild(axisHeader);
    const selectedId = currentSelectedId && activeExams.some((e) => e.containerId === currentSelectedId) ? currentSelectedId : activeExams[0].containerId;
    for (const ex of activeExams) {
      const isSelected = ex.containerId === selectedId;
      const lane = createEl("button", {
        className: `ep-gps-lane${isSelected ? " ep-gps-lane-selected" : ""}`,
        attrs: { type: "button", "aria-pressed": String(isSelected) }
      });
      lane.style.borderLeftColor = ex.containerColor;
      lane.addEventListener(
        "click",
        () => {
          currentSelectedId = ex.containerId;
          callbacks.onSelectContainer(ex.containerId);
          renderDynamicContent(computeActiveRoadmap());
        },
        { signal: dynSignal }
      );
      const laneHead = createEl("div", { className: "ep-gps-lane-head" });
      const titleLeft = createEl("div", { className: "ep-gps-lane-title" });
      const dot = createEl("span", { className: "ep-color-dot" });
      dot.style.backgroundColor = ex.containerColor;
      titleLeft.append(
        dot,
        createEl("strong", { text: ex.containerName }),
        createEl("span", {
          className: "ep-source-tag",
          text: ex.mode === "auto" ? `auto \xB7 ${ex.todayAllocTEU.toFixed(1)} TEU/nap` : `k\xE9zi (${ex.dailyTarget}/nap)`
        })
      );
      if (ex.sourceKind === "learning-path") {
        titleLeft.appendChild(createEl("span", { className: "ep-source-tag", text: "Learning Path" }));
      }
      laneHead.appendChild(titleLeft);
      const badgeSlot = createEl("span");
      const badge = formatGpsBadge(ex);
      ctx.ui.mountBadge(badgeSlot, { text: badge.text, color: badge.color }, { signal: dynSignal });
      laneHead.appendChild(badgeSlot);
      lane.appendChild(laneHead);
      const track = createEl("div", { className: "ep-gps-track" });
      const examPosPct = clampPct(ex.daysUntilExam / maxDaySpan * 100);
      const bufferStartDays = Math.max(0, ex.daysUntilExam - ex.bufferDays);
      const bufferStartPct = clampPct(bufferStartDays / maxDaySpan * 100);
      const bufferWidthPct = Math.max(0, examPosPct - bufferStartPct);
      if (bufferWidthPct > 0) {
        const bufZone = createEl("div", {
          className: "ep-gps-buffer-zone",
          title: `Ism\xE9tl\xE9si puffer (${ex.bufferDays} nap)`
        });
        bufZone.style.left = `${bufferStartPct}%`;
        bufZone.style.width = `${bufferWidthPct}%`;
        track.appendChild(bufZone);
      }
      const progressFill = createEl("div", { className: "ep-gps-progress-fill" });
      progressFill.style.width = `${clampPct(ex.completedPct / 100 * examPosPct)}%`;
      progressFill.style.backgroundColor = ex.containerColor;
      track.appendChild(progressFill);
      const examMarker = createEl("div", {
        className: "ep-gps-exam-marker",
        title: `Vizsga: ${ex.examDate} (${formatDaysUntilExam(ex.daysUntilExam)})`
      });
      examMarker.style.left = `${examPosPct}%`;
      track.appendChild(examMarker);
      if (ex.etaDate) {
        const etaDays = Math.max(0, diffCalendarDays(activeRoadmap.todayIso, ex.etaDate));
        const etaPct = clampPct(etaDays / maxDaySpan * 100);
        const etaPin = createEl("div", {
          className: `ep-gps-eta-pin${ex.status === "behind" ? " ep-gps-eta-behind" : ""}`,
          title: `V\xE1rhat\xF3 k\xE9sz\xFCl\xE9s (GPS ETA): ${ex.etaDate}`
        });
        etaPin.style.left = `${etaPct}%`;
        track.appendChild(etaPin);
      }
      lane.appendChild(track);
      const laneFoot = createEl("div", { className: "ep-gps-lane-foot ep-muted ep-small" });
      laneFoot.append(
        createEl("span", { text: `K\xE9sz\xFClts\xE9g: ${ex.completedPct}% \xB7 H\xE1tral\xE9v\u0151: ${ex.remainingWorkTEU.toFixed(1)} TEU` }),
        createEl("span", {
          text: `Vizsga: ${ex.examDate} (${formatDaysUntilExam(ex.daysUntilExam)})${ex.etaDate ? ` \xB7 ETA: ${ex.etaDate}` : ""}`
        })
      );
      lane.appendChild(laneFoot);
      lanesCard.appendChild(lane);
    }
    const selectedExam = activeExams.find((e) => e.containerId === selectedId) ?? activeExams[0];
    const detailCard = createEl("div", { className: "ep-roadmap-detail-card" });
    detailCard.appendChild(
      createEl("h3", {
        className: "ep-sub-title",
        text: `${selectedExam.containerName} \u2014 f\xF3kusz \xE9s elakad\xE1sok`
      })
    );
    if (selectedExam.bottlenecks.length > 0) {
      const bnBox = createEl("div", { className: "ep-roadmap-subblock" });
      bnBox.appendChild(
        createEl("div", {
          className: "ep-small ep-bottleneck-heading",
          text: `Elakad\xE1si g\xF3cok (${selectedExam.bottlenecks.length})`
        })
      );
      const bnList = createEl("div", { className: "ep-compact-list" });
      for (const item of selectedExam.bottlenecks.slice(0, 6)) {
        const row = createEl("div", { className: "ep-compact-row ep-bottleneck-row" });
        const info = createEl("div", { className: "ep-compact-row-info" });
        info.append(
          createEl("span", { className: "ep-small", text: item.title }),
          createEl("span", {
            className: "ep-reason-pill",
            text: `elakad\xE1s: ${Math.round(item.stuckness * 100)}%${item.openRetestCount > 0 ? ` \xB7 ${item.openRetestCount} retest` : ""}`
          })
        );
        const btnSlot = createEl("span");
        const isLaunching = callbacks.launchingKeys.has(item.targetKey);
        ctx.ui.mountButton(
          btnSlot,
          {
            label: isLaunching ? "Ind\xEDt\xE1s..." : "Gyakorl\xE1s",
            icon: STATIC_TARGET_SVG,
            variant: "default",
            size: "xs",
            disabled: isLaunching,
            onClick: () => callbacks.onLaunchSmart(item.target, "practice", item.targetKey)
          },
          { signal: dynSignal }
        );
        row.append(info, btnSlot);
        bnList.appendChild(row);
      }
      bnBox.appendChild(bnList);
      detailCard.appendChild(bnBox);
    }
    const remBox = createEl("div", { className: "ep-roadmap-subblock" });
    remBox.appendChild(
      createEl("div", {
        className: "ep-small ep-muted",
        text: `H\xE1tral\xE9v\u0151 t\xE9m\xE1k (${selectedExam.remainingItems.length})`
      })
    );
    if (selectedExam.remainingItems.length === 0) {
      remBox.appendChild(createEl("div", { className: "ep-small ep-muted", text: "Minden t\xE9ma biztos \xE1llapotban van." }));
    } else {
      const remList = createEl("div", { className: "ep-compact-list" });
      for (const item of selectedExam.remainingItems.slice(0, 12)) {
        const row = createEl("div", { className: "ep-compact-row" });
        row.style.borderLeftColor = selectedExam.containerColor;
        const info = createEl("div", { className: "ep-compact-row-info" });
        info.appendChild(createEl("span", { className: "ep-small", text: item.title }));
        if (item.effortWeight !== 1) {
          info.appendChild(createEl("span", { className: "ep-reason-pill", text: `${item.effortWeight}\xD7 s\xFAly` }));
        }
        if (item.examYieldBoost > 1.01) {
          info.appendChild(
            createEl("span", {
              className: "ep-reason-pill",
              text: `vizsgas\xFAly \xD7${item.examYieldBoost.toFixed(2)}`
            })
          );
        }
        const btnSlot = createEl("span");
        const isLaunching = callbacks.launchingKeys.has(item.targetKey);
        const kind = item.lifecycle === "unstarted" ? "teach" : "practice";
        ctx.ui.mountButton(
          btnSlot,
          {
            label: isLaunching ? "Ind\xEDt\xE1s..." : kind === "teach" ? "Tanul\xE1s" : "Gyakorl\xE1s",
            icon: kind === "teach" ? STATIC_PLAY_SVG : STATIC_TARGET_SVG,
            variant: "secondary",
            size: "xs",
            disabled: isLaunching,
            onClick: () => callbacks.onLaunchSmart(item.target, kind, item.targetKey)
          },
          { signal: dynSignal }
        );
        row.append(info, btnSlot);
        remList.appendChild(row);
      }
      remBox.appendChild(remList);
    }
    detailCard.appendChild(remBox);
    dynamicHost.replaceChildren(lanesCard, detailCard);
  }
  function applyWhatIfMinutes(nextMinutes) {
    currentWhatIfMinutes = nextMinutes;
    slider.value = String(nextMinutes ?? sliderDefaultMins);
    whatIfLabel.textContent = formatWhatIfLabelText(nextMinutes);
    resetWhatIfSlot.hidden = nextMinutes === null;
    const nextRoadmap = computeActiveRoadmap();
    capacityReadout.textContent = formatCapacityText(nextRoadmap);
    callbacks.onChangeWhatIfMinutes(nextMinutes);
    renderDynamicContent(nextRoadmap);
  }
  slider.addEventListener(
    "input",
    () => {
      const val = Number.parseInt(slider.value, 10);
      if (Number.isFinite(val)) {
        applyWhatIfMinutes(val);
      }
    },
    { signal }
  );
  renderDynamicContent(initialActiveRoadmap);
  return section;
}

// src/today-view.ts
var PRACTICE_BADGE_META = {
  due_today: { label: "Ma esed\xE9kes", color: "var(--lh-warning, #f59e0b)" },
  tomorrow: { label: "Holnap", color: "var(--muted-foreground)" },
  ok: { label: "Rendben", color: "var(--lh-success, #22c55e)" }
};
var PRACTICE_REASON_LABELS = {
  before_exam: "vizsga el\u0151tt",
  first_practice: "1. gyakorl\xE1s",
  recent_mistake: "friss hiba",
  due: "esed\xE9kes"
};
function renderPracticeRow(ctx, row, signal, callbacks, variant) {
  const el = createEl("div", {
    className: `ep-hero-row${variant === "secondary" ? " ep-hero-row-subtle" : ""}`,
    title: row.tooltip
  });
  el.style.borderLeftColor = row.containerColor;
  const info = createEl("div", { className: "ep-hero-row-info" });
  const meta = createEl("div", { className: "ep-hero-row-meta" });
  const dot = createEl("span", { className: "ep-color-dot" });
  dot.style.backgroundColor = row.containerColor;
  meta.append(dot, createEl("span", { className: "ep-course-tag-name ep-small", text: row.containerName }));
  if (row.sourceKind === "learning-path") {
    meta.appendChild(createEl("span", { className: "ep-source-tag", text: "Learning Path" }));
  }
  if (row.daysUntilExam !== null && row.daysUntilExam >= 0) {
    meta.appendChild(
      createEl("span", {
        className: "ep-muted ep-small",
        text: `\xB7 ${formatDaysUntilExam(row.daysUntilExam)}`
      })
    );
  }
  info.appendChild(meta);
  const titleLine = createEl("div", { className: "ep-hero-row-title-line" });
  titleLine.appendChild(createEl("span", { className: "ep-topic-title", text: row.title }));
  const badgeSlot = createEl("span", { title: row.tooltip });
  const badgeMeta = PRACTICE_BADGE_META[row.badge];
  ctx.ui.mountBadge(badgeSlot, { text: badgeMeta.label, color: badgeMeta.color }, { signal });
  titleLine.appendChild(badgeSlot);
  if (row.badge === "due_today" && row.reasonTag) {
    titleLine.appendChild(
      createEl("span", {
        className: "ep-reason-pill",
        text: PRACTICE_REASON_LABELS[row.reasonTag]
      })
    );
  }
  info.appendChild(titleLine);
  if (row.projection.reps > 0) {
    const details = createEl("details", { className: "ep-tech-details" });
    details.appendChild(createEl("summary", { className: "ep-tech-summary", text: "R\xE9szletek" }));
    details.appendChild(createEl("div", { className: "ep-muted ep-small ep-mono", text: row.tooltip }));
    info.appendChild(details);
  }
  el.appendChild(info);
  const actionSlot = createEl("span", { className: "ep-hero-row-action" });
  const isLaunching = callbacks.launchingKeys.has(row.targetKey);
  ctx.ui.mountButton(
    actionSlot,
    {
      label: isLaunching ? "Ind\xEDt\xE1s..." : "Gyakorl\xE1s",
      icon: STATIC_TARGET_SVG,
      variant: variant === "primary" ? "default" : "outline",
      size: "sm",
      disabled: isLaunching,
      title: "1-t\xE9m\xE1s c\xE9lzott gyakorl\xE1s ind\xEDt\xE1sa",
      onClick: () => callbacks.onLaunchSmart(row.target, "practice", row.targetKey)
    },
    { signal }
  );
  el.appendChild(actionSlot);
  return el;
}
function renderNewMaterialRow(ctx, row, signal, callbacks) {
  const el = createEl("div", { className: "ep-compact-row" });
  el.style.borderLeftColor = row.containerColor;
  const info = createEl("div", { className: "ep-compact-row-info" });
  const dot = createEl("span", { className: "ep-color-dot" });
  dot.style.backgroundColor = row.containerColor;
  info.append(
    dot,
    createEl("span", { className: "ep-course-tag-name ep-small", text: row.containerName }),
    createEl("span", { className: "ep-muted ep-small", text: "\xB7" }),
    createEl("span", { className: "ep-small", text: row.title })
  );
  el.appendChild(info);
  const btnSlot = createEl("span");
  const isLaunching = callbacks.launchingKeys.has(row.targetKey);
  ctx.ui.mountButton(
    btnSlot,
    {
      label: isLaunching ? "Ind\xEDt\xE1s..." : "Tanul\xE1s",
      icon: STATIC_PLAY_SVG,
      variant: "secondary",
      size: "xs",
      disabled: isLaunching,
      onClick: () => callbacks.onLaunchSmart(row.target, "teach", row.targetKey)
    },
    { signal }
  );
  el.appendChild(btnSlot);
  return el;
}
function renderTodayView(ctx, snap, signal, callbacks) {
  const section = createEl("section", { className: "ep-section ep-today-view" });
  const dash = snap.smartDashboard;
  const visiblePaths = dash.syncedPaths.filter((p) => !p.config.hidden);
  if (snap.state.courses.length === 0 && visiblePaths.length === 0) {
    const empty = createEl("div", { className: "ep-empty-state" });
    empty.appendChild(createEl("h3", { text: "M\xE9g nincs akt\xEDv tant\xE1rgyad vagy tanul\xE1si \xFAtvonalad" }));
    empty.appendChild(
      createEl("p", {
        className: "ep-muted",
        text: "Vegy\xE9l fel egy vizsgat\xE1rgyat, vagy k\xE9sz\xEDts egy Learning Path-ot \u2014 a Vizsgatervez\u0151 automatikusan \xF6ssze\xE1ll\xEDtja a napi gyakorl\xE1si javaslataidat."
      })
    );
    const btnSlot = createEl("div");
    ctx.ui.mountButton(
      btnSlot,
      {
        label: "Els\u0151 tant\xE1rgy felv\xE9tele",
        icon: STATIC_PLUS_SVG,
        variant: "default",
        onClick: callbacks.onOpenNewCourse
      },
      { signal }
    );
    empty.appendChild(btnSlot);
    section.appendChild(empty);
    return section;
  }
  if (snap.momentum) {
    section.appendChild(renderMomentumCompactBar(snap.momentum));
  }
  const trigger = snap.adaptiveRoadmap?.trigger;
  if (trigger && !trigger.dismissed && callbacks.onOpenRoadmapStrategy) {
    const bar = createEl("div", { className: "ep-strategy-trigger-bar" });
    bar.appendChild(
      createEl("span", {
        className: "ep-small",
        text: `\xDCtemterv jelz\xE9s: ${trigger.reasons.join(" \xB7 ")}`
      })
    );
    const acts = createEl("div", { className: "ep-action-group" });
    const openSlot = createEl("span");
    const hideSlot = createEl("span");
    acts.append(openSlot, hideSlot);
    ctx.ui.mountButton(
      openSlot,
      {
        label: "\xDCtemterv \u2192 AI Strat\xE9ga",
        variant: "secondary",
        size: "xs",
        onClick: callbacks.onOpenRoadmapStrategy
      },
      { signal }
    );
    if (callbacks.onDismissStrategyTrigger) {
      ctx.ui.mountButton(
        hideSlot,
        {
          label: "Elrejt\xE9s",
          variant: "ghost",
          size: "xs",
          onClick: () => callbacks.onDismissStrategyTrigger?.(trigger.triggerKey)
        },
        { signal }
      );
    }
    bar.appendChild(acts);
    section.appendChild(bar);
  }
  const cardLoad = dash.externalCardLoad;
  if (cardLoad) {
    const io = cardLoad.imageOcclusion;
    const fc = cardLoad.flashcards;
    const showIo = io.status === "ok" && (io.totalDueToday > 0 || io.totalCards > 0 || (io.reviewedTodayCount ?? 0) > 0);
    const showFc = fc.status === "ok" && (fc.totalDueToday > 0 || fc.totalCards > 0 || (fc.reviewedTodayCount ?? 0) > 0);
    if (showIo || showFc) {
      const loadBar = createEl("div", {
        className: "ep-card-load-bar ep-small",
        attrs: { "data-ep-card-load-bar": "true" }
      });
      loadBar.appendChild(createEl("span", { className: "ep-card-load-label", text: "K\xE1rtyaterhel\xE9s ma:" }));
      const parts = [];
      if (showIo) {
        const ioRev = io.reviewedTodayCount ?? 0;
        const ioRelearn = io.relearningCount ?? 0;
        const ioExtras = [];
        if (ioRev > 0) ioExtras.push(`${ioRev} \xE1tism\xE9telve ma`);
        if (ioRelearn > 0) ioExtras.push(`${ioRelearn} \xFAjratanul\xE1s`);
        const ioSuffix = ioExtras.length > 0 ? `, ${ioExtras.join(", ")}` : "";
        parts.push(
          `K\xE9pkitakar\xE1s: ${io.totalDueToday} (${io.dueReviewCount} ism\xE9tl\xE9s + ${io.dueNewCount} \xFAj)${ioSuffix}`
        );
      }
      if (showFc) {
        const fcRev = fc.reviewedTodayCount ?? 0;
        const fcRelearn = fc.relearningCount ?? 0;
        const fcExtras = [];
        if (fcRev > 0) fcExtras.push(`${fcRev} \xE1tism\xE9telve ma`);
        if (fcRelearn > 0) fcExtras.push(`${fcRelearn} \xFAjratanul\xE1s`);
        const fcSuffix = fcExtras.length > 0 ? `, ${fcExtras.join(", ")}` : "";
        parts.push(
          `Flashcards: ${fc.totalDueToday} (${fc.dueReviewCount} ism\xE9tl\xE9s + ${fc.dueNewCount} \xFAj)${fcSuffix}`
        );
      }
      loadBar.appendChild(createEl("span", { className: "ep-muted", text: parts.join(" \xB7 ") }));
      const totalReviewed = (showIo ? io.reviewedTodayCount ?? 0 : 0) + (showFc ? fc.reviewedTodayCount ?? 0 : 0);
      const totalRelearning = (showIo ? io.relearningCount ?? 0 : 0) + (showFc ? fc.relearningCount ?? 0 : 0);
      const summaryBits = [];
      if (totalReviewed > 0) summaryBits.push(`Ma: ${totalReviewed} k\xE1rtya`);
      if (showIo && showFc) summaryBits.push(`\xD6sszesen: ${cardLoad.totalDueToday}`);
      if (totalRelearning > 0) summaryBits.push(`\xDAjratanul\xE1s: ${totalRelearning}`);
      if (summaryBits.length > 0) {
        loadBar.appendChild(
          createEl("span", {
            className: "ep-meta-pill ep-card-health-pill",
            text: summaryBits.join(" \xB7 ")
          })
        );
      }
      section.appendChild(loadBar);
    }
  }
  const heroCard = createEl("div", { className: "ep-hero-card" });
  const heroHead = createEl("div", { className: "ep-hero-head" });
  heroHead.appendChild(createEl("h2", { className: "ep-hero-title", text: "Ma javasolt gyakorl\xE1sok" }));
  if (dash.heroPracticeRows.length > 0) {
    heroHead.appendChild(
      createEl("span", {
        className: "ep-muted ep-small",
        text: `${dash.heroPracticeRows.length} t\xE9ma kiv\xE1lasztva`
      })
    );
  }
  if (callbacks.onOpenCourseMock) {
    const nearestUpcoming = snap.state.courses.map((c) => ({ course: c, metrics: snap.metricsByCourse[c.id] })).filter(
      (item) => Boolean(item.metrics && item.metrics.daysUntilExam >= 0 && item.metrics.totalTopics > 0)
    ).sort(
      (a, b) => a.metrics.daysUntilExam - b.metrics.daysUntilExam || a.course.name.localeCompare(b.course.name, "hu")
    )[0];
    if (nearestUpcoming) {
      const mockSlot = createEl("span", {
        className: "ep-hero-mock-trigger",
        title: `T\xF6bbt\xE9m\xE1s Vizsga-f\u0151pr\xF3ba ind\xEDt\xE1sa (${nearestUpcoming.course.name})`
      });
      heroHead.appendChild(mockSlot);
      ctx.ui.mountButton(
        mockSlot,
        {
          label: `Vizsga-f\u0151pr\xF3ba: ${nearestUpcoming.course.name}`,
          icon: STATIC_TARGET_SVG,
          variant: "secondary",
          size: "sm",
          onClick: () => callbacks.onOpenCourseMock?.(nearestUpcoming.course.id)
        },
        { signal }
      );
    }
  }
  heroCard.appendChild(heroHead);
  if (dash.triageActive) {
    const hasUpcomingExam = dash.heroPracticeRows.some((r) => r.daysUntilExam !== null && r.daysUntilExam >= 0);
    heroCard.appendChild(
      createEl("p", {
        className: "ep-triage-note ep-muted ep-small",
        text: hasUpcomingExam ? "Kev\xE9s id\u0151 maradt a vizsg\xE1ig \u2014 a legnagyobb nyeres\xE9get ad\xF3 t\xE9teleket v\xE1logattam m\xE1ra." : "T\xF6bb t\xE9tel is esed\xE9kes \u2014 a legnagyobb hat\xE1s\xFAakat v\xE1logattam m\xE1ra."
      })
    );
  }
  if (dash.heroPracticeRows.length === 0) {
    const okBox = createEl("div", { className: "ep-hero-empty" });
    const okBadgeSlot = createEl("span");
    ctx.ui.mountBadge(
      okBadgeSlot,
      { text: PRACTICE_BADGE_META.ok.label, color: PRACTICE_BADGE_META.ok.color },
      { signal }
    );
    okBox.append(
      okBadgeSlot,
      createEl("span", {
        className: "ep-muted ep-small",
        text: "M\xE1ra nincs esed\xE9kes gyakorl\xE1s. Ha szeretn\xE9l, a Tant\xE1rgyak f\xFCl\xF6n b\xE1rmelyik t\xE9telt gyakorolhatod."
      })
    );
    heroCard.appendChild(okBox);
  } else {
    const heroList = createEl("div", { className: "ep-hero-list" });
    for (const row of dash.heroPracticeRows) {
      heroList.appendChild(renderPracticeRow(ctx, row, signal, callbacks, "primary"));
    }
    heroCard.appendChild(heroList);
  }
  section.appendChild(heroCard);
  if (dash.tomorrowRows.length > 0) {
    const tomorrowBox = createEl("details", { className: "ep-subtle-panel" });
    tomorrowBox.appendChild(
      createEl("summary", {
        className: "ep-subtle-summary",
        text: `Holnap esed\xE9kes (${dash.tomorrowRows.length}) \u2014 b\xE1rmikor elind\xEDthat\xF3 ma is`
      })
    );
    const tList = createEl("div", { className: "ep-hero-list ep-subtle-list" });
    for (const row of dash.tomorrowRows.slice(0, 6)) {
      tList.appendChild(renderPracticeRow(ctx, row, signal, callbacks, "secondary"));
    }
    tomorrowBox.appendChild(tList);
    section.appendChild(tomorrowBox);
  }
  if (dash.newMaterialRows.length > 0) {
    const newPanel = createEl("div", { className: "ep-new-material-panel" });
    const head = createEl("div", { className: "ep-hero-head" });
    head.appendChild(createEl("h3", { className: "ep-sub-title", text: "\xDAj anyag tanul\xE1sa" }));
    const moreBtnSlot = createEl("span");
    ctx.ui.mountButton(
      moreBtnSlot,
      {
        label: "\xD6sszes tant\xE1rgy",
        variant: "ghost",
        size: "xs",
        onClick: callbacks.onOpenCoursesTab
      },
      { signal }
    );
    head.appendChild(moreBtnSlot);
    newPanel.appendChild(head);
    const list = createEl("div", { className: "ep-compact-list" });
    for (const row of dash.newMaterialRows) {
      list.appendChild(renderNewMaterialRow(ctx, row, signal, callbacks));
    }
    newPanel.appendChild(list);
    section.appendChild(newPanel);
  }
  const unboundTotal = dash.unboundMistakeTotal ?? dash.unboundMistakes.length;
  if (unboundTotal > 0 && dash.unboundMistakes.length > 0) {
    const unbound = createEl("details", { className: "ep-unbound-bar" });
    unbound.appendChild(
      createEl("summary", {
        className: "ep-unbound-summary ep-muted ep-small",
        text: `${unboundTotal} t\xE9telhez nem k\xF6t\xF6tt hiba a Mistrackerben`
      })
    );
    const mList = createEl("ul", { className: "ep-unbound-list" });
    const shown = dash.unboundMistakes.slice(0, 5);
    for (const item of shown) {
      mList.appendChild(
        createEl("li", {
          className: "ep-small",
          text: `${item.concept} \xB7 ${item.cause}${item.subject ? ` (${item.subject})` : ""}`
        })
      );
    }
    if (unboundTotal > shown.length) {
      mList.appendChild(
        createEl("li", {
          className: "ep-small ep-muted",
          text: `\u2026 \xE9s tov\xE1bbi ${unboundTotal - shown.length} hiba a Mistrackerben`
        })
      );
    }
    unbound.appendChild(mList);
    section.appendChild(unbound);
  }
  return section;
}

// src/view.ts
var MAX_INLINE_PDF_UPLOAD_BYTES = 15 * 1024 * 1024;
function formatCharCount(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}
function createNotesMetaRow(textarea, opts) {
  const metaRow = createEl("div", { className: "ep-notes-meta" });
  const counterEl = createEl("span", { className: "ep-muted ep-small ep-tabular" });
  const budgetEl = createEl("span", {
    className: "ep-notes-budget-hint ep-small",
    text: `Prompt-keret: ${formatCharCount(opts.softBudget)} kar. (a teljes jegyzet megmarad, a t\xF6bbit az AI lek\xE9ri)`
  });
  const syncMeta = () => {
    const len = textarea.value.length;
    counterEl.textContent = `${formatCharCount(len)} / ${formatCharCount(opts.maxLen)} karakter`;
    counterEl.classList.toggle("ep-notes-over", len > opts.maxLen);
    budgetEl.hidden = len <= opts.softBudget;
  };
  syncMeta();
  textarea.addEventListener("input", syncMeta, { signal: opts.signal });
  metaRow.append(counterEl, budgetEl);
  return metaRow;
}
function formatTopicCardHealthText(health) {
  const parts = [`K\xE1rty\xE1k: ${health.strongCount}/${health.totalCards} stabil`];
  if (health.dueCount > 0) parts.push(`${health.dueCount} esed\xE9kes`);
  if (health.relearningCount > 0) parts.push(`${health.relearningCount} \xFAjratanul\xE1s`);
  if (health.reviewedTodayCount > 0) parts.push(`ma ${health.reviewedTodayCount}`);
  return parts.join(" \xB7 ");
}
function formatCourseCardHealthSegment(health) {
  const parts = [`K\xE1rty\xE1k: ${health.strongCount}/${health.totalCards} stabil`];
  if (health.dueCount > 0) {
    const breakdown = [];
    if (health.flashcardsDue > 0) breakdown.push(`FC ${health.flashcardsDue}`);
    if (health.imageOcclusionDue > 0) breakdown.push(`IO ${health.imageOcclusionDue}`);
    const detail = breakdown.length > 0 ? ` (${breakdown.join(" + ")})` : "";
    parts.push(`${health.dueCount} esed\xE9kes${detail}`);
  }
  if (health.relearningCount > 0) parts.push(`${health.relearningCount} \xFAjratanul\xE1s`);
  if (health.reviewedTodayCount > 0) parts.push(`ma ${health.reviewedTodayCount}`);
  return parts.join(" \xB7 ");
}
function describeTopicEvidenceBadge(topic, evidence) {
  const highSelfConfidence = topic.status === "understood" || topic.confidence >= HIGH_SELF_CONFIDENCE_THRESHOLD;
  if (!evidence || evidence.level === "none") {
    if (highSelfConfidence) {
      return {
        label: "M\xE9g nincs gyakorl\xE1s",
        tone: "warn",
        tooltip: "\xD6n\xE1ll\xF3 Gyakorl\xE1s n\xE9lk\xFCl a 'meg\xE9rtettem' \xE9rz\xE9s becsap\xF3s lehet \u2014 kattints a Gyakorl\xE1s gombra!"
      };
    }
    return null;
  }
  if (evidence.level === "reading_only") {
    if (highSelfConfidence) {
      return {
        label: "Csak olvasva \xB7 nincs pr\xF3ba",
        tone: "warn",
        tooltip: "Olvas\xE1s \xE9s feleletv\xE1laszt\xF3s kv\xEDz ut\xE1n k\xF6nny\u0171 azt hinni, hogy m\xE1r megy \u2014 pr\xF3b\xE1ld ki \xF6n\xE1ll\xF3an is a Gyakorl\xE1s gombbal!"
      };
    }
    return {
      label: "Csak olvasva",
      tone: "muted",
      tooltip: "Tanul\xE1s m\xE1r volt, \xF6n\xE1ll\xF3 gyakorl\xF3 feladat m\xE9g nem."
    };
  }
  if (evidence.level === "assisted") {
    const details = [];
    if (evidence.hasOpenRetest) details.push("nyitott \xFAjrateszt van f\xFCgg\u0151ben");
    if (evidence.hasSevereMistake) details.push("akt\xEDv s\xFAlyos hiba van nyitva");
    if (evidence.independentCount === 0) details.push("m\xE9g nincs seg\xEDts\xE9g n\xE9lk\xFCli megold\xE1s");
    const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
    return {
      label: "Seg\xEDts\xE9ggel gyakorolva",
      tone: "info",
      tooltip: `${evidence.independentCount}/${evidence.totalPracticeCount} \xF6n\xE1ll\xF3 megold\xE1s${suffix}.`
    };
  }
  return {
    label: "\xD6n\xE1ll\xF3an bizony\xEDtva",
    tone: "ok",
    tooltip: `${evidence.independentCount} \xF6n\xE1ll\xF3, seg\xEDts\xE9g n\xE9lk\xFCli megold\xE1s (${evidence.totalPracticeCount} feladatb\xF3l).`
  };
}
function uint8ToBase64(bytes) {
  const block = 32768;
  let binary = "";
  for (let i = 0; i < bytes.length; i += block) {
    const slice = bytes.subarray(i, Math.min(i + block, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
function base64ToUint8(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}
async function computeSha256Hex(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
  const arr = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < arr.length; i += 1) {
    hex += arr[i].toString(16).padStart(2, "0");
  }
  return hex;
}
async function uploadExamBundleZip(deps, opts) {
  const totalBytes = opts.bytes.byteLength;
  if (totalBytes <= 0) {
    throw new Error("A kiv\xE1lasztott vizsgacsomag (.zip) \xFCres.");
  }
  opts.onProgress?.({ phase: "hashing", sentBytes: 0, totalBytes, chunkIndex: 0, totalChunks: 1 });
  const sha256 = await computeSha256Hex(opts.bytes);
  if (deps.signal?.aborted) {
    throw new Error("A felt\xF6lt\xE9s megszak\xEDtva.");
  }
  const begin = await deps.call("bundle-import-begin", {
    totalBytes,
    sha256,
    mode: opts.mode
  });
  const uploadId = begin.uploadId;
  opts.onUploadStarted?.(uploadId);
  const maxChunk = Math.max(1, begin.maxChunkBytes);
  const totalChunks = Math.ceil(totalBytes / maxChunk);
  let committed = false;
  try {
    for (let seq = 0; seq < totalChunks; seq += 1) {
      if (deps.signal?.aborted) {
        throw new Error("A felt\xF6lt\xE9s megszak\xEDtva.");
      }
      const start = seq * maxChunk;
      const end = Math.min(start + maxChunk, totalBytes);
      const slice = opts.bytes.subarray(start, end);
      const base64 = uint8ToBase64(slice);
      const chunkRes = await deps.call("bundle-import-chunk", {
        uploadId,
        seq,
        base64
      });
      opts.onProgress?.({
        phase: "uploading",
        sentBytes: chunkRes.receivedBytes,
        totalBytes,
        chunkIndex: seq + 1,
        totalChunks
      });
    }
    if (deps.signal?.aborted) {
      throw new Error("A felt\xF6lt\xE9s megszak\xEDtva.");
    }
    opts.onProgress?.({
      phase: "committing",
      sentBytes: totalBytes,
      totalBytes,
      chunkIndex: totalChunks,
      totalChunks
    });
    const result = await deps.call("bundle-import-commit", {
      uploadId,
      todayIso: deps.todayIso ?? localTodayIso()
    });
    committed = true;
    return result;
  } catch (error) {
    if (!committed) {
      try {
        await deps.call("bundle-import-abort", { uploadId });
      } catch {
      }
    }
    throw error;
  }
}
async function downloadExamBundleZip(deps, opts) {
  const begin = await deps.call("bundle-export-begin", {
    courseId: opts.courseId,
    includeSources: opts.includeSources ?? true,
    includeAssets: opts.includeAssets ?? true
  });
  const out = new Uint8Array(begin.totalBytes);
  let offset = 0;
  for (let seq = 0; seq < begin.chunkCount; seq += 1) {
    if (deps.signal?.aborted) {
      throw new Error("Az export\xE1l\xE1s megszak\xEDtva.");
    }
    const chunk = await deps.call("bundle-export-chunk", {
      exportId: begin.exportId,
      seq
    });
    const decoded = base64ToUint8(chunk.base64);
    out.set(decoded, offset);
    offset += decoded.byteLength;
    opts.onProgress?.({
      chunkIndex: seq + 1,
      totalChunks: begin.chunkCount,
      receivedBytes: offset,
      totalBytes: begin.totalBytes
    });
  }
  const actualSha = await computeSha256Hex(out);
  if (actualSha !== begin.sha256.toLowerCase()) {
    throw new Error("Az export\xE1lt vizsgacsomag SHA-256 ellen\u0151rz\xE9se sikertelen.");
  }
  return {
    bytes: out,
    filename: begin.filename,
    totalBytes: begin.totalBytes,
    sha256: actualSha
  };
}
async function handoffCourseAssetsToImageOcclusion(deps, opts) {
  const uniqueRefs = [...new Set(opts.assetRefs.filter((r) => typeof r === "string" && r.trim().length > 0))];
  if (uniqueRefs.length === 0) {
    return {
      status: "ok",
      createdCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      batchesSent: 0,
      message: "Nincs \xE1tadhat\xF3 \xE1bra a vizsgacsomagban."
    };
  }
  const queue = [];
  for (let i = 0; i < uniqueRefs.length; i += MAX_ASSET_BATCH_ITEMS) {
    queue.push(uniqueRefs.slice(i, i + MAX_ASSET_BATCH_ITEMS));
  }
  let createdCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let batchesSent = 0;
  let processedAssets = 0;
  const cardMode = opts.cardMode ?? "recognition";
  while (queue.length > 0) {
    if (deps.signal?.aborted) {
      return {
        status: "error",
        createdCount,
        updatedCount,
        skippedCount,
        batchesSent,
        message: "Az \xE1br\xE1k \xE1tad\xE1sa megszak\xEDtva."
      };
    }
    const batch = queue.shift();
    let batchRes;
    try {
      batchRes = await deps.call("read-course-assets-batch", {
        courseId: opts.courseId,
        assetRefs: batch
      });
    } catch (error) {
      if (batch.length > 1 && /10 MiB|méret|korlát/i.test(formatErrorMessage(error))) {
        const mid = Math.ceil(batch.length / 2);
        queue.unshift(batch.slice(mid));
        queue.unshift(batch.slice(0, mid));
        continue;
      }
      return {
        status: "error",
        createdCount,
        updatedCount,
        skippedCount,
        batchesSent,
        message: `\xC1br\xE1k kiolvas\xE1sa sikertelen: ${formatErrorMessage(error)}`
      };
    }
    if (!batchRes.items || batchRes.items.length === 0) {
      processedAssets += batch.length;
      opts.onProgress?.(processedAssets, uniqueRefs.length);
      continue;
    }
    const items = batchRes.items.map((item) => ({
      externalKey: item.externalKey,
      title: item.title,
      mimeType: item.mimeType,
      dataBase64: item.dataBase64,
      ...item.note ? { note: item.note } : {},
      ...item.recognitionFields && item.recognitionFields.length > 0 ? { recognitionFields: item.recognitionFields } : {}
    }));
    const body = JSON.stringify({
      operation: "cards.importBatch",
      input: {
        deckName: opts.deckName,
        cardMode,
        updateExisting: true,
        items
      }
    });
    let res;
    try {
      res = deps.fetchFn ? await deps.fetchFn("/api/plugins/image-occlusion/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        ...deps.signal ? { signal: deps.signal } : {}
      }) : await fetch("/api/plugins/image-occlusion/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        ...deps.signal ? { signal: deps.signal } : {}
      });
    } catch (error) {
      if (deps.signal?.aborted) {
        return {
          status: "error",
          createdCount,
          updatedCount,
          skippedCount,
          batchesSent,
          message: "Az \xE1br\xE1k \xE1tad\xE1sa megszak\xEDtva."
        };
      }
      return {
        status: "unavailable",
        createdCount,
        updatedCount,
        skippedCount,
        batchesSent,
        message: `A K\xE9pkitakar\xE1s (image-occlusion) plugin jelenleg nem \xE9rhet\u0151 el (${formatErrorMessage(error)}). A vizsgacsomag importja ett\u0151l f\xFCggetlen\xFCl sikeres.`
      };
    }
    if (!res.ok) {
      const unavailable = res.status === 404 || res.status === 403 || res.status === 409 || res.status === 501 || res.status === 503;
      return {
        status: unavailable ? "unavailable" : "error",
        createdCount,
        updatedCount,
        skippedCount,
        batchesSent,
        message: unavailable ? "A K\xE9pkitakar\xE1s (image-occlusion) plugin nincs telep\xEDtve vagy enged\xE9lyezve. Enged\xE9lyezd a b\u0151v\xEDtm\xE9nyek k\xF6z\xF6tt az \xE1br\xE1k k\xE1rty\xE1s\xEDt\xE1s\xE1hoz." : `A K\xE9pkitakar\xE1s plugin hib\xE1t adott vissza (HTTP ${res.status}).`
      };
    }
    let parsed = {};
    try {
      const rawJson = await res.json();
      if (rawJson && typeof rawJson === "object") {
        const inner = rawJson.result;
        parsed = inner && typeof inner === "object" ? inner : rawJson;
      }
    } catch {
    }
    if (typeof parsed.createdCount === "number") createdCount += parsed.createdCount;
    if (typeof parsed.updatedCount === "number") updatedCount += parsed.updatedCount;
    if (typeof parsed.skippedCount === "number") skippedCount += parsed.skippedCount;
    batchesSent += 1;
    processedAssets += batch.length;
    opts.onProgress?.(processedAssets, uniqueRefs.length);
  }
  const skipText = skippedCount > 0 ? ` (${skippedCount} m\xE1r l\xE9tezett)` : "";
  const message = updatedCount > 0 && createdCount > 0 ? `K\xE9sz: ${createdCount} \xFAj \xE9s ${updatedCount} friss\xEDtett felismer\xE9si \xE1brak\xE1rtya \xE1tadva a K\xE9pkitakar\xE1sba${skipText}.` : updatedCount > 0 ? `K\xE9sz: ${updatedCount} megl\xE9v\u0151 felismer\xE9si \xE1brak\xE1rtya friss\xEDtve a K\xE9pkitakar\xE1sban${skipText}.` : `K\xE9sz: ${createdCount} \xFAj felismer\xE9si \xE1brak\xE1rtya \xE1tadva a K\xE9pkitakar\xE1sba${skipText}.`;
  return {
    status: "ok",
    createdCount,
    updatedCount,
    skippedCount,
    batchesSent,
    message
  };
}
function mountPlannerView(ctx, container, mountSignal) {
  let snapshot = null;
  let activeTab = "today";
  let courseSubTab = "topics";
  let selected = null;
  let roadmapSelectedId = null;
  let whatIfMinutes = null;
  let strategyPreview = null;
  let generatingStrategy = false;
  let applyingStrategy = false;
  let showHiddenPaths = false;
  let topicSearch = "";
  let topicStatusFilter = "all";
  let errorBanner = null;
  let infoBanner = null;
  let loading = true;
  let requestSeq = 0;
  let renderAbort = null;
  let appEventDebounce = null;
  let infoTimer = null;
  const launchingKeys = /* @__PURE__ */ new Set();
  const busyProposalIds = /* @__PURE__ */ new Set();
  let attachingSourceCourseId = null;
  let indexingSourceId = null;
  async function handleAttachSourceFile(course, file) {
    if (mountSignal.aborted || attachingSourceCourseId) return;
    attachingSourceCourseId = course.id;
    errorBanner = null;
    render();
    try {
      const lowerName = file.name.toLowerCase();
      const isPdf = lowerName.endsWith(".pdf") || file.type === "application/pdf";
      const stem = file.name.replace(/\.[^.]+$/, "").trim() || file.name;
      if (isPdf) {
        const converted = await ctx.documents.toMarkdown(file, { signal: mountSignal });
        if (mountSignal.aborted) return;
        let dataBase64;
        if (file.size > 0 && file.size <= MAX_INLINE_PDF_UPLOAD_BYTES) {
          const ab = await file.arrayBuffer();
          dataBase64 = uint8ToBase64(new Uint8Array(ab));
        }
        const next = await ctx.call("save-course-source", {
          courseId: course.id,
          title: stem,
          kind: "pdf",
          markdown: converted.markdown,
          ...dataBase64 ? { dataBase64 } : {},
          todayIso: localTodayIso()
        });
        if (!mountSignal.aborted) {
          adoptSnapshot(next);
          showInfo(`PDF forr\xE1s mentve \xE9s indexelve: ${stem}`);
        }
      } else {
        const text = await file.text();
        if (mountSignal.aborted) return;
        const next = await ctx.call("save-course-source", {
          courseId: course.id,
          title: stem,
          kind: "md",
          text,
          todayIso: localTodayIso()
        });
        if (!mountSignal.aborted) {
          adoptSnapshot(next);
          showInfo(`Markdown forr\xE1s mentve \xE9s indexelve: ${stem}`);
        }
      }
    } catch (error) {
      if (!mountSignal.aborted) {
        setError(formatDocumentExtractionError(error));
      }
    } finally {
      attachingSourceCourseId = null;
      if (!mountSignal.aborted) render();
    }
  }
  async function handleIndexUnindexedPdf(courseId, source) {
    if (mountSignal.aborted || indexingSourceId) return false;
    indexingSourceId = source.id;
    errorBanner = null;
    render();
    try {
      const raw = await ctx.call("read-course-source-raw", {
        courseId,
        sourceId: source.id
      });
      if (mountSignal.aborted) return false;
      const bytes = base64ToUint8(raw.dataBase64);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const pdfFile = new File([copy.buffer], raw.filename, { type: "application/pdf" });
      const converted = await ctx.documents.toMarkdown(pdfFile, { signal: mountSignal });
      if (mountSignal.aborted) return false;
      const next = await ctx.call("save-course-source-index", {
        courseId,
        sourceId: source.id,
        markdown: converted.markdown,
        todayIso: localTodayIso()
      });
      if (!mountSignal.aborted) {
        adoptSnapshot(next);
        showInfo(`PDF forr\xE1s sikeresen indexelve: ${source.title}`);
      }
      return true;
    } catch (error) {
      if (!mountSignal.aborted) {
        setError(formatDocumentExtractionError(error));
      }
      return false;
    } finally {
      indexingSourceId = null;
      if (!mountSignal.aborted) render();
    }
  }
  function openBundleImportDialog() {
    if (mountSignal.aborted) return;
    const dialogHandle = ctx.ui.openDialog(
      {
        title: "Vizsgacsomag import\xE1l\xE1sa (.zip)",
        content: (dialogContainer, dialogSignal) => {
          let mode = "merge";
          let selectedFile = null;
          let uploading = false;
          let progressPct = 0;
          let progressText = "";
          let inlineErrorText = null;
          let activeUploadAbort = null;
          let importResult = null;
          let handoffBusy = false;
          let handoffStatusText = null;
          let handoffIsWarn = false;
          let indexingPdfsBusy = false;
          let remainingUnindexedIds = [];
          let dRenderAbort = null;
          const renderDialog = () => {
            if (dialogSignal.aborted) return;
            dRenderAbort?.abort();
            dRenderAbort = new AbortController();
            const rSignal = dRenderAbort.signal;
            const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
            root.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Vizsgacsomag import\xE1l\xE1sa (.zip)" }));
            if (inlineErrorText) {
              root.appendChild(createEl("div", { className: "ep-inline-error", text: inlineErrorText }));
            }
            if (!importResult) {
              root.appendChild(
                createEl("p", {
                  className: "ep-muted ep-small",
                  text: "ExamBundle v1 (.zip) import\xE1l\xE1sa 4 MiB-os darabokban SHA-256 ellen\u0151rz\xE9ssel (max. 100 MiB). Az \xF6sszef\xE9s\xFCl\xE9s (merge) meg\u0151rzi a megl\xE9v\u0151 FSRS-6 el\u0151zm\xE9nyeket \xE9s munkamenet-linkeket."
                })
              );
              const modeBox = createEl("div", { className: "ep-bundle-mode-row" });
              const mergeRadio = createEl("input", {
                attrs: { type: "radio", name: "ep-bundle-mode", value: "merge" }
              });
              mergeRadio.checked = mode === "merge";
              mergeRadio.disabled = uploading;
              mergeRadio.addEventListener(
                "change",
                () => {
                  if (mergeRadio.checked) mode = "merge";
                },
                { signal: rSignal }
              );
              const replaceRadio = createEl("input", {
                attrs: { type: "radio", name: "ep-bundle-mode", value: "replace" }
              });
              replaceRadio.checked = mode === "replace";
              replaceRadio.disabled = uploading;
              replaceRadio.addEventListener(
                "change",
                () => {
                  if (replaceRadio.checked) mode = "replace";
                },
                { signal: rSignal }
              );
              modeBox.append(
                createEl(
                  "label",
                  { className: "ep-check-row ep-small" },
                  mergeRadio,
                  createEl("span", { text: "\xD6sszef\xE9s\xFCl\xE9s (merge \u2014 FSRS & linkek meg\u0151rz\xE9se)" })
                ),
                createEl(
                  "label",
                  { className: "ep-check-row ep-small" },
                  replaceRadio,
                  createEl("span", { text: "Csere (replace \u2014 kurzus tartalm\xE1nak friss\xEDt\xE9se)" })
                )
              );
              root.appendChild(modeBox);
              const fileInput = createEl("input", {
                className: "ep-input",
                attrs: { type: "file", accept: ".zip,application/zip" }
              });
              fileInput.disabled = uploading;
              fileInput.addEventListener(
                "change",
                () => {
                  selectedFile = fileInput.files?.[0] ?? null;
                  inlineErrorText = null;
                  renderDialog();
                },
                { signal: rSignal }
              );
              root.appendChild(
                createEl(
                  "label",
                  { className: "ep-field" },
                  createEl("span", {
                    text: selectedFile ? `Kiv\xE1lasztott f\xE1jl: ${selectedFile.name} (${(selectedFile.size / (1024 * 1024)).toFixed(2)} MiB)` : "Vizsgacsomag f\xE1jl (.zip)"
                  }),
                  fileInput
                )
              );
              if (uploading || progressText) {
                const progBox = createEl("div", { className: "ep-bundle-progress" });
                const track = createEl("div", { className: "ep-progress-track" });
                const fill = createEl("div", { className: "ep-progress-fill" });
                fill.style.width = `${progressPct}%`;
                fill.style.backgroundColor = "var(--lh-accent, #3b82f6)";
                track.appendChild(fill);
                progBox.append(track, createEl("div", { className: "ep-muted ep-small", text: progressText }));
                root.appendChild(progBox);
              }
              const footer = createEl("div", { className: "ep-dialog-footer" });
              const cancelSlot = createEl("span");
              const importSlot = createEl("span");
              footer.append(cancelSlot, importSlot);
              root.appendChild(footer);
              ctx.ui.mountButton(
                cancelSlot,
                {
                  label: "M\xE9gse",
                  variant: "ghost",
                  onClick: () => {
                    activeUploadAbort?.abort();
                    dialogHandle.dispose();
                  }
                },
                { signal: rSignal }
              );
              ctx.ui.mountButton(
                importSlot,
                {
                  label: uploading ? "Import\xE1l\xE1s..." : "Import\xE1l\xE1s (.zip)",
                  icon: STATIC_IMPORT_SVG,
                  variant: "default",
                  disabled: uploading || !selectedFile,
                  onClick: async () => {
                    if (uploading || !selectedFile) return;
                    uploading = true;
                    inlineErrorText = null;
                    progressPct = 5;
                    progressText = "F\xE1jl beolvas\xE1sa \xE9s SHA-256 ellen\u0151rz\xE9s...";
                    activeUploadAbort = new AbortController();
                    renderDialog();
                    try {
                      const ab = await selectedFile.arrayBuffer();
                      const res = await uploadExamBundleZip(
                        {
                          call: (op, inp) => ctx.call(op, inp),
                          signal: activeUploadAbort.signal,
                          todayIso: localTodayIso()
                        },
                        {
                          bytes: new Uint8Array(ab),
                          mode,
                          onProgress: (p) => {
                            if (dialogSignal.aborted) return;
                            if (p.phase === "hashing") {
                              progressPct = 5;
                              progressText = "SHA-256 lenyomat sz\xE1m\xEDt\xE1sa...";
                            } else if (p.phase === "uploading") {
                              progressPct = Math.min(90, Math.round(10 + p.sentBytes / p.totalBytes * 80));
                              progressText = `Felt\xF6lt\xE9s: ${p.chunkIndex} / ${p.totalChunks} darab (${progressPct}%)`;
                            } else {
                              progressPct = 95;
                              progressText = "Kicsomagol\xE1s \xE9s atomi ment\xE9s...";
                            }
                            renderDialog();
                          }
                        }
                      );
                      if (dialogSignal.aborted) return;
                      importResult = res;
                      remainingUnindexedIds = [...res.unindexedPdfSourceIds];
                      progressPct = 100;
                      progressText = "";
                      selected = { kind: "course", id: res.courseId };
                      activeTab = "courses";
                      await refreshState();
                    } catch (error) {
                      if (!dialogSignal.aborted) {
                        inlineErrorText = formatErrorMessage(error);
                      }
                    } finally {
                      uploading = false;
                      activeUploadAbort = null;
                      if (!dialogSignal.aborted) renderDialog();
                    }
                  }
                },
                { signal: rSignal }
              );
            } else {
              const res = importResult;
              const summaryCard = createEl("div", { className: "ep-bundle-summary" });
              summaryCard.appendChild(
                createEl("strong", { text: "Vizsgacsomag sikeresen import\xE1lva!" })
              );
              summaryCard.appendChild(
                createEl("div", {
                  className: "ep-small ep-muted",
                  text: `T\xE9telek: ${res.topicsUpserted} \xB7 Vizsgak\xE9rd\xE9sek: ${res.questionsUpserted} \xB7 Forr\xE1sok: ${res.sourcesImported} \xB7 \xC1br\xE1k: ${res.assetsImported}`
                })
              );
              root.appendChild(summaryCard);
              if (remainingUnindexedIds.length > 0) {
                const pdfBox = createEl("div", { className: "ep-banner ep-banner-warning ep-small" });
                pdfBox.appendChild(
                  createEl("span", {
                    text: `${remainingUnindexedIds.length} PDF forr\xE1s el\u0151-indexelt sz\xF6veg n\xE9lk\xFCl \xE9rkezett.`
                  })
                );
                const idxSlot = createEl("span");
                ctx.ui.mountButton(
                  idxSlot,
                  {
                    label: indexingPdfsBusy ? "Indexel\xE9s..." : `PDF-ek indexel\xE9se (${remainingUnindexedIds.length})`,
                    variant: "secondary",
                    size: "xs",
                    disabled: indexingPdfsBusy,
                    onClick: async () => {
                      if (indexingPdfsBusy) return;
                      indexingPdfsBusy = true;
                      renderDialog();
                      const stillRemaining = [];
                      try {
                        const course = snapshot?.state.courses.find((c) => c.id === res.courseId);
                        for (const sid of remainingUnindexedIds) {
                          const src = course?.sources?.find((s) => s.id === sid);
                          if (!src) continue;
                          const ok = await handleIndexUnindexedPdf(res.courseId, src);
                          if (!ok) stillRemaining.push(sid);
                        }
                        remainingUnindexedIds = stillRemaining;
                      } finally {
                        indexingPdfsBusy = false;
                        if (!dialogSignal.aborted) renderDialog();
                      }
                    }
                  },
                  { signal: rSignal }
                );
                pdfBox.appendChild(idxSlot);
                root.appendChild(pdfBox);
              }
              if (res.assetRefs.length > 0) {
                const handoffBox = createEl("div", { className: "ep-bundle-handoff" });
                handoffBox.appendChild(
                  createEl("div", {
                    className: "ep-small",
                    text: `A csomag ${res.assetRefs.length} vizsga\xE1br\xE1t tartalmaz. Egyetlen kattint\xE1ssal felismer\xE9si k\xE1rtyak\xE9nt \xE1tadhatod \u0151ket a K\xE9pkitakar\xE1s pluginnak:`
                  })
                );
                const handoffSlot = createEl("span");
                ctx.ui.mountButton(
                  handoffSlot,
                  {
                    label: handoffBusy ? "\xC1br\xE1k \xE1tad\xE1sa..." : `\xC1br\xE1k \xE1tad\xE1sa K\xE9pkitakar\xE1sba (${res.assetRefs.length})`,
                    variant: "secondary",
                    size: "sm",
                    disabled: handoffBusy,
                    onClick: async () => {
                      if (handoffBusy) return;
                      handoffBusy = true;
                      handoffStatusText = "\xC1br\xE1k k\xFCld\xE9se folyamatban...";
                      handoffIsWarn = false;
                      renderDialog();
                      try {
                        const courseName = snapshot?.state.courses.find((c) => c.id === res.courseId)?.name ?? res.courseId;
                        const out = await handoffCourseAssetsToImageOcclusion(
                          {
                            call: (op, inp) => ctx.call(op, inp),
                            signal: dialogSignal
                          },
                          {
                            courseId: res.courseId,
                            deckName: courseName,
                            assetRefs: res.assetRefs,
                            cardMode: "recognition",
                            onProgress: (sent, total) => {
                              if (!dialogSignal.aborted) {
                                handoffStatusText = `\xC1br\xE1k \xE1tad\xE1sa: ${sent} / ${total}...`;
                                renderDialog();
                              }
                            }
                          }
                        );
                        if (!dialogSignal.aborted) {
                          handoffStatusText = out.message;
                          handoffIsWarn = out.status !== "ok";
                        }
                      } finally {
                        handoffBusy = false;
                        if (!dialogSignal.aborted) renderDialog();
                      }
                    }
                  },
                  { signal: rSignal }
                );
                handoffBox.appendChild(handoffSlot);
                if (handoffStatusText) {
                  handoffBox.appendChild(
                    createEl("div", {
                      className: `ep-small ${handoffIsWarn ? "ep-banner ep-banner-warning" : "ep-muted"}`,
                      text: handoffStatusText
                    })
                  );
                }
                root.appendChild(handoffBox);
              }
              const footer = createEl("div", { className: "ep-dialog-footer" });
              const closeSlot = createEl("span");
              footer.appendChild(closeSlot);
              root.appendChild(footer);
              ctx.ui.mountButton(
                closeSlot,
                { label: "Bez\xE1r\xE1s", variant: "default", onClick: () => dialogHandle.dispose() },
                { signal: rSignal }
              );
            }
            dialogContainer.replaceChildren(root);
          };
          dialogSignal.addEventListener(
            "abort",
            () => {
              activeUploadAbort?.abort();
              dRenderAbort?.abort();
              dRenderAbort = null;
            },
            { once: true }
          );
          renderDialog();
        }
      },
      { signal: mountSignal }
    );
  }
  function openBundleExportDialog(initialCourseId) {
    if (mountSignal.aborted || !snapshot) return;
    const courses = snapshot.state.courses;
    if (courses.length === 0) {
      showInfo("Nincs export\xE1lhat\xF3 tant\xE1rgy.");
      return;
    }
    const dialogHandle = ctx.ui.openDialog(
      {
        title: "Vizsgacsomag export\xE1l\xE1sa (.zip)",
        content: (dialogContainer, dialogSignal) => {
          let selectedCourseId = initialCourseId && courses.some((c) => c.id === initialCourseId) ? initialCourseId : selected?.kind === "course" && courses.some((c) => c.id === selected.id) ? selected.id : courses[0].id;
          let includeSources = true;
          let includeAssets = true;
          let exporting = false;
          let progressText = "";
          let inlineErrorText = null;
          let dRenderAbort = null;
          const renderDialog = () => {
            if (dialogSignal.aborted) return;
            dRenderAbort?.abort();
            dRenderAbort = new AbortController();
            const rSignal = dRenderAbort.signal;
            const root = createEl("div", { className: "ep-dialog" });
            root.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Vizsgacsomag export\xE1l\xE1sa (.zip)" }));
            root.appendChild(
              createEl("p", {
                className: "ep-muted ep-small",
                text: "Hordozhat\xF3 ExamBundle v1 (.zip) csomag l\xE9trehoz\xE1sa t\xE9telekkel, k\xE9rd\xE9sbankkal, kanonikus forr\xE1sokkal \xE9s \xE1br\xE1kkal (max. 100 MiB)."
              })
            );
            if (inlineErrorText) {
              root.appendChild(createEl("div", { className: "ep-inline-error", text: inlineErrorText }));
            }
            const courseSelect = createEl("select", { className: "ep-select" });
            courseSelect.disabled = exporting;
            for (const c of courses) {
              const opt = createEl("option", { text: c.name, attrs: { value: c.id } });
              if (c.id === selectedCourseId) opt.selected = true;
              courseSelect.appendChild(opt);
            }
            courseSelect.addEventListener(
              "change",
              () => {
                selectedCourseId = courseSelect.value;
              },
              { signal: rSignal }
            );
            const srcCheck = createEl("input", { attrs: { type: "checkbox" } });
            srcCheck.checked = includeSources;
            srcCheck.disabled = exporting;
            srcCheck.addEventListener("change", () => {
              includeSources = srcCheck.checked;
            }, { signal: rSignal });
            const assetCheck = createEl("input", { attrs: { type: "checkbox" } });
            assetCheck.checked = includeAssets;
            assetCheck.disabled = exporting;
            assetCheck.addEventListener("change", () => {
              includeAssets = assetCheck.checked;
            }, { signal: rSignal });
            const form = createEl("div", { className: "ep-form" });
            form.append(
              createEl("label", { className: "ep-field" }, createEl("span", { text: "Tant\xE1rgy" }), courseSelect),
              createEl("label", { className: "ep-check-row ep-small" }, srcCheck, createEl("span", { text: "Kanonikus forr\xE1sok (.md / .pdf + index) belefoglal\xE1sa" })),
              createEl("label", { className: "ep-check-row ep-small" }, assetCheck, createEl("span", { text: "Vizsga\xE1br\xE1k (assets/) belefoglal\xE1sa" }))
            );
            root.appendChild(form);
            if (progressText) {
              root.appendChild(createEl("div", { className: "ep-muted ep-small", text: progressText }));
            }
            const footer = createEl("div", { className: "ep-dialog-footer" });
            const cancelSlot = createEl("span");
            const exportSlot = createEl("span");
            footer.append(cancelSlot, exportSlot);
            root.appendChild(footer);
            ctx.ui.mountButton(
              cancelSlot,
              { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
              { signal: rSignal }
            );
            ctx.ui.mountButton(
              exportSlot,
              {
                label: exporting ? "Export\xE1l\xE1s..." : "Let\xF6lt\xE9s (.zip)",
                icon: STATIC_EXPORT_SVG,
                variant: "default",
                disabled: exporting,
                onClick: async () => {
                  if (exporting) return;
                  exporting = true;
                  inlineErrorText = null;
                  progressText = "Vizsgacsomag \xF6ssze\xE1ll\xEDt\xE1sa...";
                  renderDialog();
                  try {
                    const out = await downloadExamBundleZip(
                      { call: (op, inp) => ctx.call(op, inp), signal: dialogSignal },
                      {
                        courseId: selectedCourseId,
                        includeSources,
                        includeAssets,
                        onProgress: (p) => {
                          if (!dialogSignal.aborted) {
                            progressText = `Let\xF6lt\xE9s: ${p.chunkIndex} / ${p.totalChunks} darab...`;
                            renderDialog();
                          }
                        }
                      }
                    );
                    if (dialogSignal.aborted) return;
                    const copy = new Uint8Array(out.bytes.byteLength);
                    copy.set(out.bytes);
                    const blob = new Blob([copy.buffer], { type: "application/zip" });
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement("a");
                    link.href = url;
                    link.download = out.filename;
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1e3);
                    showInfo(`Vizsgacsomag let\xF6ltve: ${out.filename}`);
                    dialogHandle.dispose();
                  } catch (error) {
                    if (!dialogSignal.aborted) {
                      inlineErrorText = formatErrorMessage(error);
                      progressText = "";
                    }
                  } finally {
                    exporting = false;
                    if (!dialogSignal.aborted) renderDialog();
                  }
                }
              },
              { signal: rSignal }
            );
            dialogContainer.replaceChildren(root);
          };
          dialogSignal.addEventListener(
            "abort",
            () => {
              dRenderAbort?.abort();
              dRenderAbort = null;
            },
            { once: true }
          );
          renderDialog();
        }
      },
      { signal: mountSignal }
    );
  }
  async function handleGenerateStrategy() {
    if (mountSignal.aborted || generatingStrategy) return;
    generatingStrategy = true;
    errorBanner = null;
    render();
    try {
      const prev = await ctx.call("generate-strategy-plan", {
        todayIso: localTodayIso()
      });
      if (!mountSignal.aborted) {
        strategyPreview = prev;
      }
    } catch (error) {
      if (!mountSignal.aborted) setError(error);
    } finally {
      generatingStrategy = false;
      if (!mountSignal.aborted) render();
    }
  }
  async function handleApplyStrategy(prev) {
    if (mountSignal.aborted || applyingStrategy) return;
    applyingStrategy = true;
    errorBanner = null;
    render();
    try {
      const next = await ctx.call("apply-strategy-plan", {
        baseRevision: prev.baseRevision,
        effortWeights: prev.effortWeights,
        summaryHu: prev.summaryHu,
        triageAdvice: prev.triageAdvice,
        todayIso: localTodayIso()
      });
      if (!mountSignal.aborted) {
        strategyPreview = null;
        adoptSnapshot(next);
        showInfo("AI Strat\xE9ga s\xFAlyoz\xE1s elfogadva.");
      }
    } catch (error) {
      if (!mountSignal.aborted) setError(error);
    } finally {
      applyingStrategy = false;
      if (!mountSignal.aborted) render();
    }
  }
  async function handleResetOverlay() {
    if (mountSignal.aborted) return;
    const ok = await runMutation("reset-strategy-overlay", {});
    if (ok) {
      strategyPreview = null;
      showInfo("AI s\xFAlyoz\xE1s vissza\xE1ll\xEDtva az alap\xE9rt\xE9kre.");
    }
  }
  async function handleDismissTrigger(triggerKey) {
    if (mountSignal.aborted) return;
    await runMutation("dismiss-strategy-trigger", { triggerKey });
  }
  function handleOpenCourseMock(courseId) {
    if (mountSignal.aborted || !snapshot) return;
    openCourseMockDialog(ctx, {
      snapshot,
      initialCourseId: courseId,
      signal: mountSignal,
      onShowInfo: (msg) => showInfo(msg),
      onError: (err) => setError(err),
      onLaunched: () => {
        void refreshState();
      }
    });
  }
  async function handleLaunchSmart(target, sessionKind, targetKey) {
    if (mountSignal.aborted || launchingKeys.has(targetKey)) return;
    launchingKeys.add(targetKey);
    errorBanner = null;
    render();
    try {
      await launchSmartSession(
        {
          call: (op, input) => ctx.call(op, input),
          openSession: (id) => ctx.app.openSession(id),
          todayIso: localTodayIso(),
          signal: mountSignal
        },
        { target, sessionKind }
      );
    } catch (error) {
      if (!mountSignal.aborted) setError(error);
    } finally {
      launchingKeys.delete(targetKey);
      if (!mountSignal.aborted) render();
    }
  }
  async function handleQuickProposalAction(proposal, action) {
    if (mountSignal.aborted || busyProposalIds.has(proposal.id)) return;
    busyProposalIds.add(proposal.id);
    errorBanner = null;
    render();
    try {
      if (action === "apply") {
        const res = await ctx.call("apply-progress-proposal", {
          proposalId: proposal.id,
          todayIso: localTodayIso()
        });
        if (!mountSignal.aborted) {
          adoptSnapshot(res.snapshot);
          showInfo(`Javaslat j\xF3v\xE1hagyva: ${proposal.topicTitleSnapshot}`);
        }
      } else {
        const res = await ctx.call("dismiss-progress-proposal", {
          proposalId: proposal.id,
          todayIso: localTodayIso()
        });
        if (!mountSignal.aborted) {
          adoptSnapshot(res.snapshot);
          showInfo("Javaslat elvetve.");
        }
      }
    } catch (error) {
      if (!mountSignal.aborted) setError(error);
    } finally {
      busyProposalIds.delete(proposal.id);
      if (!mountSignal.aborted) render();
    }
  }
  function showInfo(message) {
    infoBanner = message;
    if (infoTimer) clearTimeout(infoTimer);
    infoTimer = setTimeout(() => {
      if (mountSignal.aborted) return;
      infoBanner = null;
      render();
    }, 4e3);
    render();
  }
  function setError(error) {
    errorBanner = formatErrorMessage(error);
    render();
  }
  function adoptSnapshot(next) {
    if (snapshot && next.state.revision < snapshot.state.revision) {
      return;
    }
    requestSeq += 1;
    snapshot = next;
    loading = false;
    const visiblePaths = next.smartDashboard.syncedPaths.filter((p) => !p.config.hidden);
    if (selected?.kind === "course" && !next.state.courses.some((c) => c.id === selected.id)) {
      selected = null;
    } else if (selected?.kind === "path" && !next.smartDashboard.syncedPaths.some((p) => p.id === selected.id)) {
      selected = null;
    }
    if (!selected) {
      if (next.state.courses.length > 0) {
        selected = { kind: "course", id: next.state.courses[0].id };
      } else if (visiblePaths.length > 0) {
        selected = { kind: "path", id: visiblePaths[0].id };
      }
    }
    render();
  }
  async function refreshState() {
    if (mountSignal.aborted) return;
    const seq = ++requestSeq;
    try {
      const next = await ctx.call("get-state", { todayIso: localTodayIso() });
      if (mountSignal.aborted || seq !== requestSeq) return;
      errorBanner = null;
      adoptSnapshot(next);
    } catch (error) {
      if (mountSignal.aborted || seq !== requestSeq) return;
      loading = false;
      setError(error);
    }
  }
  async function runMutation(operation, payload, onSuccess) {
    if (mountSignal.aborted) return false;
    const seq = ++requestSeq;
    try {
      const result = await ctx.call(operation, { ...payload, todayIso: localTodayIso() });
      if (mountSignal.aborted || seq !== requestSeq) return false;
      errorBanner = null;
      if (onSuccess) {
        onSuccess(result);
      } else {
        adoptSnapshot(result);
      }
      return true;
    } catch (error) {
      if (mountSignal.aborted) return false;
      setError(error);
      return false;
    }
  }
  function openCourseDialog(editing) {
    if (mountSignal.aborted) return;
    const title = editing ? "Tant\xE1rgy szerkeszt\xE9se" : "\xDAj tant\xE1rgy hozz\xE1ad\xE1sa";
    const dialogHandle = ctx.ui.openDialog(
      {
        title,
        content: (dialogContainer, dialogSignal) => {
          const root = createEl("div", { className: "ep-dialog" });
          root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
          const inlineError = createEl("div", { className: "ep-inline-error" });
          inlineError.hidden = true;
          root.appendChild(inlineError);
          const nameInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "text", maxlength: "120", placeholder: "pl. Line\xE1ris algebra" }
          });
          nameInput.value = editing?.name ?? "";
          const dateInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "date" }
          });
          dateInput.value = editing?.examDate ?? localTodayIso();
          const bufferInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "number", min: "0", max: "365", step: "1" }
          });
          bindAdaptiveBufferDaysInputs(dateInput, bufferInput, {
            todayIso: localTodayIso(),
            ...editing ? { editingBufferDays: editing.bufferDays } : {},
            signal: dialogSignal
          });
          const initialDailyTarget = editing?.dailyTarget ?? DEFAULT_DAILY_TARGET;
          const autoTargetCheck = createEl("input", { attrs: { type: "checkbox" } });
          autoTargetCheck.checked = initialDailyTarget === 0;
          const targetInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "number", min: "1", max: "100", step: "1" }
          });
          targetInput.value = String(initialDailyTarget > 0 ? initialDailyTarget : 3);
          targetInput.disabled = autoTargetCheck.checked;
          autoTargetCheck.addEventListener(
            "change",
            () => {
              targetInput.disabled = autoTargetCheck.checked;
            },
            { signal: dialogSignal }
          );
          let selectedColor = editing?.color ?? COURSE_COLOR_PALETTE[0];
          const hexInput = createEl("input", {
            className: "ep-input ep-mono ep-hex-input",
            attrs: { type: "text", maxlength: "7", placeholder: "#3b82f6" }
          });
          hexInput.value = selectedColor;
          const paletteRow = createEl("div", { className: "ep-palette-row" });
          const swatches = [];
          const syncSwatches = () => {
            for (const btn of swatches) {
              btn.classList.toggle("ep-swatch-active", btn.dataset.color === selectedColor.toLowerCase());
            }
          };
          for (const color of COURSE_COLOR_PALETTE) {
            const swatch = createEl("button", {
              className: "ep-swatch",
              title: color,
              attrs: { type: "button", "aria-label": `Sz\xEDn: ${color}` }
            });
            swatch.dataset.color = color;
            swatch.style.backgroundColor = color;
            swatch.addEventListener(
              "click",
              () => {
                selectedColor = color;
                hexInput.value = color;
                syncSwatches();
              },
              { signal: dialogSignal }
            );
            swatches.push(swatch);
            paletteRow.appendChild(swatch);
          }
          syncSwatches();
          hexInput.addEventListener(
            "input",
            () => {
              selectedColor = hexInput.value.trim();
              syncSwatches();
            },
            { signal: dialogSignal }
          );
          paletteRow.appendChild(hexInput);
          const availablePaths = snapshot?.smartDashboard.availableLearningPaths ?? [];
          const linkedPathSelect = createEl("select", { className: "ep-select" });
          linkedPathSelect.appendChild(createEl("option", { text: "Nincs \xF6sszekapcsolva", attrs: { value: "" } }));
          let foundCurrentPath = !editing?.linkedPathId;
          for (const lpOpt of availablePaths) {
            const usedByOther = Boolean(lpOpt.linkedCourseId && lpOpt.linkedCourseId !== editing?.id);
            const opt = createEl("option", {
              text: usedByOther ? `${lpOpt.title} (m\xE1s t\xE1rgyhoz k\xF6tve)` : lpOpt.title,
              attrs: { value: lpOpt.id }
            });
            if (usedByOther) opt.disabled = true;
            if (editing?.linkedPathId === lpOpt.id) {
              opt.selected = true;
              foundCurrentPath = true;
            }
            linkedPathSelect.appendChild(opt);
          }
          if (!foundCurrentPath && editing?.linkedPathId) {
            const missingOpt = createEl("option", {
              text: `${editing.linkedPathId} (nem tal\xE1lhat\xF3)`,
              attrs: { value: editing.linkedPathId }
            });
            missingOpt.selected = true;
            linkedPathSelect.appendChild(missingOpt);
          }
          const aliasesInput = createEl("input", {
            className: "ep-input",
            attrs: {
              type: "text",
              maxlength: "900",
              placeholder: "pl. Fizika I., M\u0171szaki fizika (vessz\u0151vel elv\xE1lasztva)"
            }
          });
          aliasesInput.value = (editing?.subjectAliases ?? []).join(", ");
          const courseNotesInput = createEl("textarea", {
            className: "ep-textarea",
            attrs: {
              rows: "3",
              maxlength: String(MAX_COURSE_NOTES_LEN),
              placeholder: "Tant\xE1rgyi ir\xE1nyelvek, vizsgast\xEDlus, tan\xEDt\xE1si preferenci\xE1k (opcion\xE1lis)..."
            }
          });
          courseNotesInput.value = editing?.courseNotes ?? "";
          const courseNotesMeta = createNotesMetaRow(courseNotesInput, {
            maxLen: MAX_COURSE_NOTES_LEN,
            softBudget: LAUNCH_COURSE_NOTES_BUDGET,
            signal: dialogSignal
          });
          const form = createEl("div", { className: "ep-form" });
          form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Tant\xE1rgy neve" }), nameInput));
          form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Vizsga d\xE1tuma" }), dateInput));
          const twoCol = createEl("div", { className: "ep-form-grid" });
          twoCol.appendChild(
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Ism\xE9tl\xE9si puffer (nap)" }), bufferInput)
          );
          twoCol.appendChild(
            createEl(
              "div",
              { className: "ep-field" },
              createEl("span", { text: "Napi t\xE9telc\xE9l" }),
              createEl(
                "label",
                { className: "ep-check-row ep-small" },
                autoTargetCheck,
                createEl("span", { text: "Automatikus (0 \u2014 GPS)" })
              ),
              targetInput
            )
          );
          form.appendChild(twoCol);
          form.appendChild(createEl("div", { className: "ep-field" }, createEl("span", { text: "Sz\xEDn" }), paletteRow));
          if (availablePaths.length > 0 || editing?.linkedPathId) {
            form.appendChild(
              createEl(
                "label",
                { className: "ep-field" },
                createEl("span", { text: "\xD6sszekapcsolt Learning Path (opcion\xE1lis)" }),
                linkedPathSelect
              )
            );
          }
          form.appendChild(
            createEl(
              "label",
              { className: "ep-field" },
              createEl("span", { text: "Mistracker t\xE1rgyn\xE9v-aliasok (opcion\xE1lis)" }),
              aliasesInput
            )
          );
          form.appendChild(
            createEl(
              "label",
              { className: "ep-field" },
              createEl("span", { text: "Tant\xE1rgyi ir\xE1nyelvek (opcion\xE1lis)" }),
              courseNotesInput,
              courseNotesMeta
            )
          );
          root.appendChild(form);
          const footer = createEl("div", { className: "ep-dialog-footer" });
          const cancelSlot = createEl("span");
          const saveSlot = createEl("span");
          footer.append(cancelSlot, saveSlot);
          root.appendChild(footer);
          dialogContainer.appendChild(root);
          ctx.ui.mountButton(
            cancelSlot,
            { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
            { signal: dialogSignal }
          );
          let saving = false;
          const saveBtn = ctx.ui.mountButton(
            saveSlot,
            {
              label: editing ? "Ment\xE9s" : "L\xE9trehoz\xE1s",
              variant: "default",
              onClick: async () => {
                if (saving) return;
                inlineError.hidden = true;
                const bufferDays = Number.parseInt(bufferInput.value, 10);
                const dailyTarget = autoTargetCheck.checked ? 0 : Number.parseInt(targetInput.value, 10);
                saving = true;
                saveBtn.update({ disabled: true });
                requestSeq += 1;
                try {
                  const parsedAliases = aliasesInput.value.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
                  const linkedPathVal = linkedPathSelect.value.trim();
                  const next = await ctx.call("save-course", {
                    ...editing ? { id: editing.id } : {},
                    name: nameInput.value,
                    color: hexInput.value.trim(),
                    examDate: dateInput.value,
                    bufferDays,
                    dailyTarget,
                    courseNotes: courseNotesInput.value,
                    linkedPathId: linkedPathVal || null,
                    subjectAliases: parsedAliases,
                    todayIso: localTodayIso()
                  });
                  if (!mountSignal.aborted) {
                    if (!editing && next.state.courses.length > 0) {
                      selected = { kind: "course", id: next.state.courses[next.state.courses.length - 1].id };
                      activeTab = "courses";
                    }
                    adoptSnapshot(next);
                  }
                  dialogHandle.dispose();
                } catch (error) {
                  inlineError.textContent = formatErrorMessage(error);
                  inlineError.hidden = false;
                  saving = false;
                  saveBtn.update({ disabled: false });
                }
              }
            },
            { signal: dialogSignal }
          );
          nameInput.focus();
        }
      },
      { signal: mountSignal }
    );
  }
  function openSyllabusImportDialog(course, initialTab = "ai") {
    if (mountSignal.aborted) return;
    const title = `Tematika import\xE1l\xE1sa \u2014 ${course.name}`;
    const existingTitles = new Set(
      (snapshot?.state.topics ?? []).filter((t) => t.courseId === course.id).map((t) => t.title.trim().toLowerCase())
    );
    const dialogHandle = ctx.ui.openDialog(
      {
        title,
        content: (dialogContainer, dialogSignal) => {
          let tab = initialTab;
          let rawText = "";
          let sourceName = null;
          let notices = [];
          let modelUsed = null;
          let extracting = false;
          let readingFile = false;
          let saving = false;
          let inlineErrorText = null;
          let previewRows = null;
          let nextRowId = 1;
          let manualText = "";
          let tabRenderAbort = null;
          const renderDialog = () => {
            if (dialogSignal.aborted) return;
            tabRenderAbort?.abort();
            tabRenderAbort = new AbortController();
            const rSignal = tabRenderAbort.signal;
            const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
            root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
            const tabsBar = createEl("div", { className: "ep-tabs ep-dialog-tabs", attrs: { role: "tablist" } });
            const aiTabBtn = createEl("button", {
              className: `ep-tab${tab === "ai" ? " ep-tab-active" : ""}`,
              text: "AI kinyer\xE9s (PDF / sz\xF6veg)",
              attrs: { type: "button", role: "tab", "aria-selected": String(tab === "ai") }
            });
            const manualTabBtn = createEl("button", {
              className: `ep-tab${tab === "manual" ? " ep-tab-active" : ""}`,
              text: "Soronk\xE9nti gyors beilleszt\xE9s (0 AI)",
              attrs: { type: "button", role: "tab", "aria-selected": String(tab === "manual") }
            });
            aiTabBtn.addEventListener(
              "click",
              () => {
                if (extracting || saving) return;
                tab = "ai";
                inlineErrorText = null;
                renderDialog();
              },
              { signal: rSignal }
            );
            manualTabBtn.addEventListener(
              "click",
              () => {
                if (extracting || saving) return;
                tab = "manual";
                inlineErrorText = null;
                renderDialog();
              },
              { signal: rSignal }
            );
            tabsBar.append(aiTabBtn, manualTabBtn);
            root.appendChild(tabsBar);
            if (inlineErrorText) {
              root.appendChild(createEl("div", { className: "ep-inline-error", text: inlineErrorText }));
            }
            if (tab === "ai") {
              if (notices.length > 0) {
                const warnBox = createEl("div", { className: "ep-banner ep-banner-warning ep-small" });
                warnBox.appendChild(createEl("div", { text: `Figyelmeztet\xE9s: ${notices.join(" ")}` }));
                root.appendChild(warnBox);
              }
              if (!previewRows) {
                root.appendChild(
                  createEl("p", {
                    className: "ep-muted ep-small",
                    text: "T\xF6lts fel sz\xF6veges .pdf, .md vagy .txt f\xE1jlt, vagy illeszd be k\xF6zvetlen\xFCl a tematika sz\xF6veg\xE9t. Az AI kinyeri a t\xE9teleket, majd ment\xE9s el\u0151tt szerkeszthet\u0151 el\u0151n\xE9zetben hagyhatod j\xF3v\xE1."
                  })
                );
                const fileInput = createEl("input", {
                  className: "ep-input",
                  attrs: { type: "file", accept: ".pdf,.md,.txt,application/pdf,text/markdown,text/plain" }
                });
                fileInput.disabled = readingFile || extracting;
                fileInput.addEventListener(
                  "change",
                  async () => {
                    const file = fileInput.files?.[0];
                    if (!file) return;
                    readingFile = true;
                    inlineErrorText = null;
                    notices = [];
                    renderDialog();
                    try {
                      const converted = await ctx.documents.toMarkdown(file, { signal: dialogSignal });
                      if (dialogSignal.aborted) return;
                      rawText = converted.markdown;
                      sourceName = converted.name || file.name;
                      notices = Array.isArray(converted.notices) ? [...converted.notices] : [];
                    } catch (error) {
                      if (!dialogSignal.aborted) {
                        inlineErrorText = formatDocumentExtractionError(error);
                      }
                    } finally {
                      readingFile = false;
                      if (!dialogSignal.aborted) renderDialog();
                    }
                  },
                  { signal: rSignal }
                );
                const textArea = createEl("textarea", {
                  className: "ep-textarea",
                  attrs: {
                    rows: "10",
                    placeholder: "Illeszd be ide a tant\xE1rgyi tematik\xE1t, vagy t\xF6lts fel fent egy PDF/MD/TXT f\xE1jlt..."
                  }
                });
                textArea.value = rawText;
                textArea.disabled = readingFile || extracting;
                textArea.addEventListener(
                  "input",
                  () => {
                    rawText = textArea.value;
                  },
                  { signal: rSignal }
                );
                const form = createEl("div", { className: "ep-form" });
                form.append(
                  createEl(
                    "label",
                    { className: "ep-field" },
                    createEl("span", {
                      text: readingFile ? "F\xE1jl feldolgoz\xE1sa folyamatban..." : sourceName ? `Forr\xE1sf\xE1jl: ${sourceName}` : "Tematika f\xE1jl (.pdf, .md, .txt)"
                    }),
                    fileInput
                  ),
                  createEl("label", { className: "ep-field" }, createEl("span", { text: "Tematika sz\xF6vege" }), textArea)
                );
                root.appendChild(form);
                const footer = createEl("div", { className: "ep-dialog-footer" });
                const cancelSlot = createEl("span");
                const extractSlot = createEl("span");
                footer.append(cancelSlot, extractSlot);
                root.appendChild(footer);
                ctx.ui.mountButton(
                  cancelSlot,
                  { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
                  { signal: rSignal }
                );
                ctx.ui.mountButton(
                  extractSlot,
                  {
                    label: extracting ? "Kinyer\xE9s AI-val..." : "Kinyer\xE9s AI-val",
                    icon: STATIC_SPARKLES_SVG,
                    variant: "default",
                    disabled: extracting || readingFile,
                    onClick: async () => {
                      if (extracting || readingFile) return;
                      inlineErrorText = null;
                      extracting = true;
                      renderDialog();
                      try {
                        const res = await ctx.call("extract-syllabus-topics", {
                          courseId: course.id,
                          rawText,
                          ...sourceName ? { sourceName } : {}
                        });
                        if (dialogSignal.aborted) return;
                        modelUsed = res.modelUsed;
                        if (res.warnings.length > 0) {
                          notices = [...notices, ...res.warnings];
                        }
                        previewRows = res.topics.map((t) => ({
                          id: nextRowId++,
                          selected: !existingTitles.has(t.title.trim().toLowerCase()),
                          title: t.title,
                          notes: t.notes
                        }));
                      } catch (error) {
                        if (!dialogSignal.aborted) {
                          inlineErrorText = formatErrorMessage(error);
                        }
                      } finally {
                        extracting = false;
                        if (!dialogSignal.aborted) renderDialog();
                      }
                    }
                  },
                  { signal: rSignal }
                );
              } else {
                const selectedCount = previewRows.filter((r) => r.selected && r.title.trim().length > 0).length;
                const metaRow = createEl("div", { className: "ep-preview-meta" });
                const metaSpan = createEl("span", {
                  className: "ep-muted ep-small",
                  text: `Kinyerve: ${previewRows.length} t\xE9tel${modelUsed ? ` \xB7 modell: ${modelUsed}` : ""} \xB7 kijel\xF6lve: ${selectedCount} db`
                });
                metaRow.appendChild(metaSpan);
                let saveBtnHandle = null;
                const syncSelectionUi = () => {
                  const rows = previewRows ?? [];
                  const count = rows.filter((r) => r.selected && r.title.trim().length > 0).length;
                  metaSpan.textContent = `Kinyerve: ${rows.length} t\xE9tel${modelUsed ? ` \xB7 modell: ${modelUsed}` : ""} \xB7 kijel\xF6lve: ${count} db`;
                  saveBtnHandle?.update({
                    label: saving ? "Ment\xE9s..." : `Kiv\xE1lasztottak ment\xE9se (${count})`,
                    disabled: saving || count === 0
                  });
                };
                const addRowSlot = createEl("span");
                metaRow.appendChild(addRowSlot);
                ctx.ui.mountButton(
                  addRowSlot,
                  {
                    label: "+ Sor hozz\xE1ad\xE1sa",
                    variant: "outline",
                    size: "xs",
                    disabled: saving,
                    onClick: () => {
                      previewRows = [...previewRows ?? [], { id: nextRowId++, selected: true, title: "", notes: "" }];
                      renderDialog();
                    }
                  },
                  { signal: rSignal }
                );
                root.appendChild(metaRow);
                const listEl = createEl("div", { className: "ep-preview-list" });
                for (const row of previewRows) {
                  const isDup = existingTitles.has(row.title.trim().toLowerCase());
                  const rowEl = createEl("div", { className: "ep-preview-row" });
                  const cb = createEl("input", { attrs: { type: "checkbox" } });
                  cb.checked = row.selected;
                  cb.disabled = saving;
                  cb.addEventListener(
                    "change",
                    () => {
                      row.selected = cb.checked;
                      renderDialog();
                    },
                    { signal: rSignal }
                  );
                  const fields = createEl("div", { className: "ep-preview-fields" });
                  const titleLine = createEl("div", { className: "ep-preview-title-line" });
                  const titleInput = createEl("input", {
                    className: "ep-input ep-input-sm",
                    attrs: { type: "text", maxlength: "300", placeholder: "T\xE9tel c\xEDme" }
                  });
                  titleInput.value = row.title;
                  titleInput.disabled = saving;
                  titleInput.addEventListener(
                    "input",
                    () => {
                      row.title = titleInput.value;
                      syncSelectionUi();
                    },
                    { signal: rSignal }
                  );
                  titleLine.appendChild(titleInput);
                  if (isDup) {
                    const dupBadge = createEl("span");
                    ctx.ui.mountBadge(dupBadge, { text: "M\xE1r l\xE9tezik", color: "var(--lh-warning)" }, { signal: rSignal });
                    titleLine.appendChild(dupBadge);
                  }
                  const notesInput = createEl("input", {
                    className: "ep-input ep-input-sm ep-muted",
                    attrs: {
                      type: "text",
                      maxlength: String(MAX_TOPIC_NOTES_LEN),
                      placeholder: "R\xF6vid jegyzet / alpontok (opcion\xE1lis)"
                    }
                  });
                  notesInput.value = row.notes;
                  notesInput.disabled = saving;
                  notesInput.addEventListener(
                    "input",
                    () => {
                      row.notes = notesInput.value;
                    },
                    { signal: rSignal }
                  );
                  fields.append(titleLine, notesInput);
                  const removeBtn = createEl("button", {
                    className: "ep-icon-btn-plain",
                    text: "\xD7",
                    title: "Sor elt\xE1vol\xEDt\xE1sa",
                    attrs: { type: "button", "aria-label": "Sor elt\xE1vol\xEDt\xE1sa" }
                  });
                  removeBtn.disabled = saving;
                  removeBtn.addEventListener(
                    "click",
                    () => {
                      previewRows = (previewRows ?? []).filter((r) => r.id !== row.id);
                      renderDialog();
                    },
                    { signal: rSignal }
                  );
                  rowEl.append(cb, fields, removeBtn);
                  listEl.appendChild(rowEl);
                }
                root.appendChild(listEl);
                const footer = createEl("div", { className: "ep-dialog-footer" });
                const backSlot = createEl("span");
                const cancelSlot = createEl("span");
                const saveSlot = createEl("span");
                footer.append(backSlot, cancelSlot, saveSlot);
                root.appendChild(footer);
                ctx.ui.mountButton(
                  backSlot,
                  {
                    label: "Vissza a forr\xE1shoz",
                    variant: "outline",
                    disabled: saving,
                    onClick: () => {
                      previewRows = null;
                      inlineErrorText = null;
                      renderDialog();
                    }
                  },
                  { signal: rSignal }
                );
                ctx.ui.mountButton(
                  cancelSlot,
                  { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
                  { signal: rSignal }
                );
                saveBtnHandle = ctx.ui.mountButton(
                  saveSlot,
                  {
                    label: saving ? "Ment\xE9s..." : `Kiv\xE1lasztottak ment\xE9se (${selectedCount})`,
                    variant: "default",
                    disabled: saving || selectedCount === 0,
                    onClick: async () => {
                      if (saving || !previewRows) return;
                      const items = previewRows.filter((r) => r.selected && r.title.trim().length > 0).map((r) => ({ title: r.title.trim(), notes: r.notes.trim() }));
                      if (items.length === 0) {
                        inlineErrorText = "Jel\xF6lj ki legal\xE1bb egy nem \xFCres t\xE9telt.";
                        renderDialog();
                        return;
                      }
                      saving = true;
                      inlineErrorText = null;
                      requestSeq += 1;
                      renderDialog();
                      try {
                        const next = await ctx.call("bulk-add-topics-structured", {
                          courseId: course.id,
                          items,
                          todayIso: localTodayIso()
                        });
                        if (!mountSignal.aborted) {
                          adoptSnapshot(next);
                          showInfo(`${items.length} t\xE9tel sikeresen hozz\xE1adva.`);
                        }
                        dialogHandle.dispose();
                      } catch (error) {
                        if (!dialogSignal.aborted) {
                          inlineErrorText = formatErrorMessage(error);
                          saving = false;
                          renderDialog();
                        }
                      }
                    }
                  },
                  { signal: rSignal }
                );
              }
            } else {
              root.appendChild(
                createEl("p", {
                  className: "ep-muted ep-small",
                  text: "Illeszd be soronk\xE9nt a t\xE9teleket (AI h\xEDv\xE1s n\xE9lk\xFCl). Az \xFCres sorok kihagy\xE1sra ker\xFClnek."
                })
              );
              const textarea = createEl("textarea", {
                className: "ep-textarea",
                attrs: {
                  rows: "11",
                  placeholder: "1. Vektorterek \xE9s line\xE1ris lek\xE9pez\xE9sek\n2. Saj\xE1t\xE9rt\xE9kek \xE9s saj\xE1tvektorok\n..."
                }
              });
              textarea.value = manualText;
              const counter = createEl("div", {
                className: "ep-muted ep-small",
                text: `${(() => {
                  try {
                    return parseBulkTopicLines(manualText).length;
                  } catch {
                    return 0;
                  }
                })()} t\xE9tel felismerve`
              });
              textarea.addEventListener(
                "input",
                () => {
                  manualText = textarea.value;
                  try {
                    const parsed = parseBulkTopicLines(manualText);
                    counter.textContent = `${parsed.length} t\xE9tel felismerve`;
                    inlineErrorText = null;
                  } catch (error) {
                    counter.textContent = formatErrorMessage(error);
                  }
                },
                { signal: rSignal }
              );
              root.append(textarea, counter);
              const footer = createEl("div", { className: "ep-dialog-footer" });
              const cancelSlot = createEl("span");
              const submitSlot = createEl("span");
              footer.append(cancelSlot, submitSlot);
              root.appendChild(footer);
              ctx.ui.mountButton(
                cancelSlot,
                { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
                { signal: rSignal }
              );
              ctx.ui.mountButton(
                submitSlot,
                {
                  label: saving ? "Ment\xE9s..." : "T\xE9telek hozz\xE1ad\xE1sa",
                  variant: "default",
                  disabled: saving,
                  onClick: async () => {
                    if (saving) return;
                    inlineErrorText = null;
                    saving = true;
                    requestSeq += 1;
                    renderDialog();
                    try {
                      const next = await ctx.call("bulk-add-topics", {
                        courseId: course.id,
                        text: manualText,
                        todayIso: localTodayIso()
                      });
                      if (!mountSignal.aborted) {
                        adoptSnapshot(next);
                        showInfo("T\xE9telsor sikeresen hozz\xE1adva.");
                      }
                      dialogHandle.dispose();
                    } catch (error) {
                      if (!dialogSignal.aborted) {
                        inlineErrorText = formatErrorMessage(error);
                        saving = false;
                        renderDialog();
                      }
                    }
                  }
                },
                { signal: rSignal }
              );
            }
            dialogContainer.replaceChildren(root);
          };
          dialogSignal.addEventListener(
            "abort",
            () => {
              tabRenderAbort?.abort();
              tabRenderAbort = null;
            },
            { once: true }
          );
          renderDialog();
        }
      },
      { signal: mountSignal }
    );
  }
  function openTopicDialog(course, editing) {
    if (mountSignal.aborted || !snapshot) return;
    const currentSnapshot = snapshot;
    const title = editing ? "T\xE9tel szerkeszt\xE9se \xE9s kapcsolatok" : `\xDAj t\xE9tel \u2014 ${course.name}`;
    const dialogHandle = ctx.ui.openDialog(
      {
        title,
        content: (dialogContainer, dialogSignal) => {
          const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
          root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
          const inlineError = createEl("div", { className: "ep-inline-error" });
          inlineError.hidden = true;
          root.appendChild(inlineError);
          const titleInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "text", maxlength: "300", placeholder: "T\xE9tel c\xEDme" }
          });
          titleInput.value = editing?.title ?? "";
          const statusSelect = createEl("select", { className: "ep-select" });
          for (const st of TOPIC_STATUSES) {
            const opt = createEl("option", { text: TOPIC_STATUS_META[st].label, attrs: { value: st } });
            if (st === (editing?.status ?? "not_started")) opt.selected = true;
            statusSelect.appendChild(opt);
          }
          const confWidget = createConfidenceSelectWidget({
            value: editing?.confidence ?? 1,
            ariaLabel: "Magabiztoss\xE1g",
            selectId: "ep-topic-confidence-select",
            signal: dialogSignal
          });
          const reviewedInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "date" }
          });
          reviewedInput.value = editing?.lastReviewedAt ?? "";
          const notesInput = createEl("textarea", {
            className: "ep-textarea",
            attrs: {
              rows: "4",
              maxlength: String(MAX_TOPIC_NOTES_LEN),
              placeholder: "Kulcspontok, buktat\xF3k, saj\xE1t jegyzet..."
            }
          });
          notesInput.value = editing?.notes ?? "";
          const topicNotesMeta = createNotesMetaRow(notesInput, {
            maxLen: MAX_TOPIC_NOTES_LEN,
            softBudget: LAUNCH_TOPIC_NOTES_BUDGET,
            signal: dialogSignal
          });
          const selectedSessions = new Set(editing?.linkedSessionIds ?? []);
          const sessionsBox = createEl("div", { className: "ep-picker-box" });
          const knownSessionIds = new Set(currentSnapshot.availableSessions.map((s) => s.id));
          if (currentSnapshot.availableSessions.length === 0 && selectedSessions.size === 0) {
            sessionsBox.appendChild(createEl("span", { className: "ep-muted ep-small", text: "M\xE9g nincs mentett LearnHarness session." }));
          } else {
            for (const session of currentSnapshot.availableSessions) {
              const cb = createEl("input", { attrs: { type: "checkbox" } });
              cb.checked = selectedSessions.has(session.id);
              cb.addEventListener(
                "change",
                () => {
                  if (cb.checked) selectedSessions.add(session.id);
                  else selectedSessions.delete(session.id);
                },
                { signal: dialogSignal }
              );
              const row = createEl(
                "label",
                { className: "ep-check-row" },
                cb,
                createEl("span", { text: `${session.title} (${session.kind === "practice" ? "gyakorl\xE1s" : "tan\xEDt\xE1s"})` })
              );
              sessionsBox.appendChild(row);
            }
            for (const missingId of [...selectedSessions]) {
              if (knownSessionIds.has(missingId)) continue;
              const cb = createEl("input", { attrs: { type: "checkbox" } });
              cb.checked = true;
              cb.addEventListener(
                "change",
                () => {
                  if (cb.checked) selectedSessions.add(missingId);
                  else selectedSessions.delete(missingId);
                },
                { signal: dialogSignal }
              );
              sessionsBox.appendChild(
                createEl(
                  "label",
                  { className: "ep-check-row ep-muted" },
                  cb,
                  createEl("span", { text: `T\xF6r\xF6lt session (${missingId})` })
                )
              );
            }
          }
          let selectedNodeIds = [...editing?.linkedNodeIds ?? []];
          const knowledgePickerHost = createEl("div", { className: "ep-knowledge-picker-host" });
          const knowledgeHandle = ctx.ui.mountKnowledgePicker(
            knowledgePickerHost,
            {
              value: selectedNodeIds,
              onChange: (nextIds) => {
                selectedNodeIds = [...nextIds];
                knowledgeHandle.update({ value: selectedNodeIds });
              }
            },
            { signal: dialogSignal }
          );
          const form = createEl("div", { className: "ep-form" });
          form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "T\xE9tel c\xEDme" }), titleInput));
          const row2 = createEl("div", { className: "ep-form-grid" });
          row2.append(
            createEl("label", { className: "ep-field" }, createEl("span", { text: "St\xE1tusz" }), statusSelect),
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Utolj\xE1ra \xE1tn\xE9zve" }), reviewedInput)
          );
          form.appendChild(row2);
          form.appendChild(
            createEl(
              "div",
              { className: "ep-field" },
              createEl("label", {
                text: "Magabiztoss\xE1g",
                attrs: { for: "ep-topic-confidence-select" }
              }),
              confWidget.root
            )
          );
          form.appendChild(
            createEl(
              "label",
              { className: "ep-field" },
              createEl("span", { text: "Jegyzetek" }),
              notesInput,
              topicNotesMeta
            )
          );
          form.appendChild(
            createEl("div", { className: "ep-field" }, createEl("span", { text: "Kapcsolt LearnHarness session\xF6k" }), sessionsBox)
          );
          form.appendChild(
            createEl("div", { className: "ep-field" }, createEl("span", { text: "Kapcsolt tud\xE1sgr\xE1f fogalmak" }), knowledgePickerHost)
          );
          root.appendChild(form);
          const footer = createEl("div", { className: "ep-dialog-footer" });
          const cancelSlot = createEl("span");
          const saveSlot = createEl("span");
          footer.append(cancelSlot, saveSlot);
          root.appendChild(footer);
          dialogContainer.appendChild(root);
          ctx.ui.mountButton(
            cancelSlot,
            { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
            { signal: dialogSignal }
          );
          let saving = false;
          const saveBtn = ctx.ui.mountButton(
            saveSlot,
            {
              label: editing ? "Ment\xE9s" : "Hozz\xE1ad\xE1s",
              variant: "default",
              onClick: async () => {
                if (saving) return;
                inlineError.hidden = true;
                saving = true;
                saveBtn.update({ disabled: true });
                requestSeq += 1;
                try {
                  const next = await ctx.call("save-topic", {
                    ...editing ? { id: editing.id } : {},
                    courseId: course.id,
                    title: titleInput.value,
                    status: statusSelect.value,
                    confidence: confWidget.getValue(),
                    notes: notesInput.value,
                    lastReviewedAt: reviewedInput.value ? reviewedInput.value : null,
                    linkedSessionIds: [...selectedSessions],
                    linkedNodeIds: selectedNodeIds,
                    todayIso: localTodayIso()
                  });
                  if (!mountSignal.aborted) adoptSnapshot(next);
                  dialogHandle.dispose();
                } catch (error) {
                  inlineError.textContent = formatErrorMessage(error);
                  inlineError.hidden = false;
                  saving = false;
                  saveBtn.update({ disabled: false });
                }
              }
            },
            { signal: dialogSignal }
          );
          titleInput.focus();
        }
      },
      { signal: mountSignal }
    );
  }
  function openConfirmDeleteDialog(label, description, onConfirm) {
    if (mountSignal.aborted) return;
    const dialogHandle = ctx.ui.openDialog(
      {
        title: label,
        content: (dialogContainer, dialogSignal) => {
          const root = createEl("div", { className: "ep-dialog" });
          root.appendChild(createEl("h2", { className: "ep-dialog-title", text: label }));
          root.appendChild(createEl("p", { className: "ep-muted", text: description }));
          const footer = createEl("div", { className: "ep-dialog-footer" });
          const cancelSlot = createEl("span");
          const delSlot = createEl("span");
          footer.append(cancelSlot, delSlot);
          root.appendChild(footer);
          dialogContainer.appendChild(root);
          ctx.ui.mountButton(
            cancelSlot,
            { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
            { signal: dialogSignal }
          );
          ctx.ui.mountButton(
            delSlot,
            {
              label: "T\xF6rl\xE9s",
              variant: "destructive",
              onClick: async () => {
                await onConfirm();
                dialogHandle.dispose();
              }
            },
            { signal: dialogSignal }
          );
        }
      },
      { signal: mountSignal }
    );
  }
  async function openExportDialog() {
    if (mountSignal.aborted) return;
    try {
      const result = await ctx.call("export-backup", {});
      if (mountSignal.aborted) return;
      const dialogHandle = ctx.ui.openDialog(
        {
          title: "Biztons\xE1gi ment\xE9s (Export)",
          content: (dialogContainer, dialogSignal) => {
            const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
            root.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Biztons\xE1gi ment\xE9s (Export)" }));
            root.appendChild(
              createEl("p", {
                className: "ep-muted",
                text: `${result.backup.courses.length} tant\xE1rgy, ${result.backup.topics.length} t\xE9tel. Mentsd el JSON f\xE1jlk\xE9nt vagy m\xE1sold v\xE1g\xF3lapra.`
              })
            );
            const textarea = createEl("textarea", {
              className: "ep-textarea ep-mono",
              attrs: { readonly: "true", rows: "12" }
            });
            textarea.value = result.json;
            root.appendChild(textarea);
            const footer = createEl("div", { className: "ep-dialog-footer" });
            const copySlot = createEl("span");
            const downloadSlot = createEl("span");
            const closeSlot = createEl("span");
            footer.append(copySlot, downloadSlot, closeSlot);
            root.appendChild(footer);
            dialogContainer.appendChild(root);
            ctx.ui.mountButton(
              copySlot,
              {
                label: "JSON m\xE1sol\xE1sa",
                icon: STATIC_COPY_SVG,
                variant: "secondary",
                onClick: async () => {
                  const mode = await copyTextWithDialogFallback(
                    ctx,
                    "Backup JSON m\xE1sol\xE1sa",
                    result.json,
                    dialogSignal
                  );
                  if (mode === "copied") showInfo("Backup JSON a v\xE1g\xF3lapra m\xE1solva.");
                }
              },
              { signal: dialogSignal }
            );
            ctx.ui.mountButton(
              downloadSlot,
              {
                label: "Let\xF6lt\xE9s (.json)",
                icon: STATIC_EXPORT_SVG,
                variant: "default",
                onClick: () => {
                  const blob = new Blob([result.json], { type: "application/json;charset=utf-8" });
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = `exam-planner-backup-${localTodayIso()}.json`;
                  link.click();
                  setTimeout(() => URL.revokeObjectURL(url), 1e3);
                }
              },
              { signal: dialogSignal }
            );
            ctx.ui.mountButton(
              closeSlot,
              { label: "Bez\xE1r\xE1s", variant: "ghost", onClick: () => dialogHandle.dispose() },
              { signal: dialogSignal }
            );
          }
        },
        { signal: mountSignal }
      );
    } catch (error) {
      setError(error);
    }
  }
  function openImportDialog() {
    if (mountSignal.aborted) return;
    const dialogHandle = ctx.ui.openDialog(
      {
        title: "Biztons\xE1gi ment\xE9s import\xE1l\xE1sa",
        content: (dialogContainer, dialogSignal) => {
          const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
          root.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Biztons\xE1gi ment\xE9s import\xE1l\xE1sa" }));
          root.appendChild(
            createEl("p", {
              className: "ep-muted",
              text: `V\xE1lassz egy export\xE1lt .json f\xE1jlt vagy illeszd be a tartalm\xE1t. Max. ${Math.round(MAX_BACKUP_BYTES / (1024 * 1024))} MiB, 100 tant\xE1rgy, 5000 t\xE9tel.`
            })
          );
          const inlineError = createEl("div", { className: "ep-inline-error" });
          inlineError.hidden = true;
          root.appendChild(inlineError);
          const modeSelect = createEl("select", { className: "ep-select" });
          modeSelect.append(
            createEl("option", { text: "\xD6sszef\xE9s\xFCl\xE9s (merge \u2014 megl\xE9v\u0151k megtart\xE1sa)", attrs: { value: "merge" } }),
            createEl("option", { text: "Teljes csere (replace \u2014 jelenlegi adatok fel\xFCl\xEDr\xE1sa)", attrs: { value: "replace" } })
          );
          const fileInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "file", accept: ".json,application/json" }
          });
          const textarea = createEl("textarea", {
            className: "ep-textarea ep-mono",
            attrs: { rows: "10", placeholder: '{"format":"learnharness-exam-planner-backup","version":2,...}' }
          });
          fileInput.addEventListener(
            "change",
            async () => {
              const file = fileInput.files?.[0];
              if (!file) return;
              try {
                textarea.value = await file.text();
                inlineError.hidden = true;
              } catch (error) {
                inlineError.textContent = formatErrorMessage(error);
                inlineError.hidden = false;
              }
            },
            { signal: dialogSignal }
          );
          const form = createEl("div", { className: "ep-form" });
          form.append(
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Import m\xF3d" }), modeSelect),
            createEl("label", { className: "ep-field" }, createEl("span", { text: "JSON f\xE1jl kiv\xE1laszt\xE1sa" }), fileInput),
            createEl("label", { className: "ep-field" }, createEl("span", { text: "vagy JSON tartalom" }), textarea)
          );
          root.appendChild(form);
          const footer = createEl("div", { className: "ep-dialog-footer" });
          const cancelSlot = createEl("span");
          const importSlot = createEl("span");
          footer.append(cancelSlot, importSlot);
          root.appendChild(footer);
          dialogContainer.appendChild(root);
          ctx.ui.mountButton(
            cancelSlot,
            { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
            { signal: dialogSignal }
          );
          let importing = false;
          const importBtn = ctx.ui.mountButton(
            importSlot,
            {
              label: "Import\xE1l\xE1s",
              icon: STATIC_IMPORT_SVG,
              variant: "default",
              onClick: async () => {
                if (importing) return;
                inlineError.hidden = true;
                importing = true;
                importBtn.update({ disabled: true });
                requestSeq += 1;
                try {
                  const next = await ctx.call("import-backup", {
                    mode: modeSelect.value,
                    rawJson: textarea.value,
                    todayIso: localTodayIso()
                  });
                  if (!mountSignal.aborted) {
                    adoptSnapshot(next);
                    showInfo("Biztons\xE1gi ment\xE9s sikeresen import\xE1lva.");
                  }
                  dialogHandle.dispose();
                } catch (error) {
                  inlineError.textContent = formatErrorMessage(error);
                  inlineError.hidden = false;
                  importing = false;
                  importBtn.update({ disabled: false });
                }
              }
            },
            { signal: dialogSignal }
          );
        }
      },
      { signal: mountSignal }
    );
  }
  function openPathConfigDialog(sp) {
    if (mountSignal.aborted) return;
    const title = `Vizsgad\xE1tum \xE9s puffer \u2014 ${sp.title}`;
    const dialogHandle = ctx.ui.openDialog(
      {
        title,
        content: (dialogContainer, dialogSignal) => {
          const root = createEl("div", { className: "ep-dialog" });
          root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
          root.appendChild(
            createEl("p", {
              className: "ep-muted ep-small",
              text: "A vizsgad\xE1tum \xE9s a puffernap automatikusan \xF6r\xF6kl\u0151dik a Learning Path \xF6sszes csom\xF3pontj\xE1ra a napi gyakorl\xE1si rangsorhoz."
            })
          );
          const inlineError = createEl("div", { className: "ep-inline-error" });
          inlineError.hidden = true;
          root.appendChild(inlineError);
          const dateInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "date" }
          });
          dateInput.value = sp.config.examDate ?? "";
          const bufferInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "number", min: "0", max: "365", step: "1" }
          });
          bufferInput.value = String(sp.config.bufferDays ?? DEFAULT_BUFFER_DAYS);
          const initialPathTarget = sp.config.dailyTarget ?? DEFAULT_DAILY_TARGET;
          const autoPathTargetCheck = createEl("input", { attrs: { type: "checkbox" } });
          autoPathTargetCheck.checked = initialPathTarget === 0;
          const targetInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "number", min: "1", max: "100", step: "1" }
          });
          targetInput.value = String(initialPathTarget > 0 ? initialPathTarget : 3);
          targetInput.disabled = autoPathTargetCheck.checked;
          autoPathTargetCheck.addEventListener(
            "change",
            () => {
              targetInput.disabled = autoPathTargetCheck.checked;
            },
            { signal: dialogSignal }
          );
          const hiddenCheckbox = createEl("input", { attrs: { type: "checkbox" } });
          hiddenCheckbox.checked = sp.config.hidden;
          const form = createEl("div", { className: "ep-form" });
          form.appendChild(
            createEl(
              "label",
              { className: "ep-field" },
              createEl("span", { text: "Vizsga d\xE1tuma (\xFCres = vizsga n\xE9lk\xFCli folyamatos gyakorl\xE1s)" }),
              dateInput
            )
          );
          const twoCol = createEl("div", { className: "ep-form-grid" });
          twoCol.append(
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Ism\xE9tl\xE9si puffer (nap)" }), bufferInput),
            createEl(
              "div",
              { className: "ep-field" },
              createEl("span", { text: "Napi t\xE9telc\xE9l" }),
              createEl(
                "label",
                { className: "ep-check-row ep-small" },
                autoPathTargetCheck,
                createEl("span", { text: "Automatikus (0 \u2014 GPS)" })
              ),
              targetInput
            )
          );
          form.appendChild(twoCol);
          form.appendChild(
            createEl(
              "label",
              { className: "ep-check-row" },
              hiddenCheckbox,
              createEl("span", { text: "Elrejt\xE9s a Vizsgatervez\u0151b\u0151l (a Learning Path s\xE9rtetlen marad)" })
            )
          );
          root.appendChild(form);
          const footer = createEl("div", { className: "ep-dialog-footer" });
          const clearSlot = createEl("span");
          const cancelSlot = createEl("span");
          const saveSlot = createEl("span");
          footer.append(clearSlot, cancelSlot, saveSlot);
          root.appendChild(footer);
          dialogContainer.appendChild(root);
          if (sp.config.examDate) {
            ctx.ui.mountButton(
              clearSlot,
              {
                label: "D\xE1tum t\xF6rl\xE9se",
                variant: "outline",
                onClick: () => {
                  dateInput.value = "";
                }
              },
              { signal: dialogSignal }
            );
          }
          ctx.ui.mountButton(
            cancelSlot,
            { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
            { signal: dialogSignal }
          );
          let saving = false;
          const saveBtn = ctx.ui.mountButton(
            saveSlot,
            {
              label: "Ment\xE9s",
              variant: "default",
              onClick: async () => {
                if (saving) return;
                inlineError.hidden = true;
                saving = true;
                saveBtn.update({ disabled: true });
                requestSeq += 1;
                try {
                  const next = await ctx.call("set-path-config", {
                    pathId: sp.id,
                    examDate: dateInput.value.trim() ? dateInput.value.trim() : null,
                    bufferDays: Number.parseInt(bufferInput.value, 10),
                    dailyTarget: autoPathTargetCheck.checked ? 0 : Number.parseInt(targetInput.value, 10),
                    hidden: hiddenCheckbox.checked,
                    ...sp.config.color ? { color: sp.config.color } : {},
                    todayIso: localTodayIso()
                  });
                  if (!mountSignal.aborted) {
                    adoptSnapshot(next);
                    showInfo(`Mentve: ${sp.title}`);
                  }
                  dialogHandle.dispose();
                } catch (error) {
                  inlineError.textContent = formatErrorMessage(error);
                  inlineError.hidden = false;
                  saving = false;
                  saveBtn.update({ disabled: false });
                }
              }
            },
            { signal: dialogSignal }
          );
        }
      },
      { signal: mountSignal }
    );
  }
  function renderTopicRow(course, topic, snap, signal, showCourseTag) {
    const enrichment = snap.enrichmentsByTopic[topic.id];
    const metrics = snap.metricsByCourse[course.id];
    const card = createEl("div", { className: "ep-topic-card" });
    card.style.borderLeftColor = course.color;
    const topRow = createEl("div", { className: "ep-topic-top" });
    const titleCol = createEl("div", { className: "ep-topic-title-col" });
    if (showCourseTag) {
      const metaLine = createEl("div", { className: "ep-topic-course-line" });
      const dot = createEl("span", { className: "ep-color-dot" });
      dot.style.backgroundColor = course.color;
      metaLine.append(dot, createEl("span", { className: "ep-course-tag-name", text: course.name }));
      if (metrics) {
        const dayBadgeSlot = createEl("span");
        ctx.ui.mountBadge(
          dayBadgeSlot,
          {
            text: formatDaysUntilExam(metrics.daysUntilExam),
            color: PACE_STATUS_META[metrics.paceStatus].color
          },
          { signal }
        );
        metaLine.appendChild(dayBadgeSlot);
      }
      titleCol.appendChild(metaLine);
    }
    const titleLine = createEl("div", { className: "ep-hero-row-title-line" });
    titleLine.appendChild(createEl("div", { className: "ep-topic-title", text: topic.title }));
    const topicKey = `topic:${topic.id}`;
    const proj = snap.smartDashboard.projectionsByKey[topicKey];
    if (proj?.badge) {
      const badgeMeta = PRACTICE_BADGE_META[proj.badge];
      const bSlot = createEl("span");
      ctx.ui.mountBadge(bSlot, { text: badgeMeta.label, color: badgeMeta.color }, { signal });
      titleLine.appendChild(bSlot);
      if (proj.badge === "due_today" && proj.reasonTag) {
        titleLine.appendChild(
          createEl("span", { className: "ep-reason-pill", text: PRACTICE_REASON_LABELS[proj.reasonTag] })
        );
      }
    }
    const evidenceBadge = describeTopicEvidenceBadge(topic, proj?.evidence);
    if (evidenceBadge) {
      titleLine.appendChild(
        createEl("span", {
          className: `ep-evidence-pill ep-evidence-${evidenceBadge.tone}`,
          text: evidenceBadge.label,
          title: evidenceBadge.tooltip
        })
      );
    }
    titleCol.appendChild(titleLine);
    if (topic.notes.trim()) {
      titleCol.appendChild(createEl("div", { className: "ep-topic-notes-preview", text: topic.notes.trim() }));
    }
    topRow.appendChild(titleCol);
    const controls = createEl("div", { className: "ep-topic-controls" });
    const statusSelect = createEl("select", {
      className: "ep-select ep-select-compact",
      attrs: { "aria-label": `St\xE1tusz: ${topic.title}` }
    });
    for (const st of TOPIC_STATUSES) {
      const opt = createEl("option", { text: TOPIC_STATUS_META[st].label, attrs: { value: st } });
      if (st === topic.status) opt.selected = true;
      statusSelect.appendChild(opt);
    }
    statusSelect.addEventListener(
      "change",
      () => {
        void runMutation("save-topic", {
          id: topic.id,
          courseId: topic.courseId,
          title: topic.title,
          status: statusSelect.value
        });
      },
      { signal }
    );
    controls.appendChild(statusSelect);
    const confPill = createConfidencePill({
      value: topic.confidence,
      signal,
      onSelect: (lvl) => {
        void runMutation("save-topic", {
          id: topic.id,
          courseId: topic.courseId,
          title: topic.title,
          confidence: lvl
        });
      }
    });
    controls.appendChild(confPill);
    const isLaunching = launchingKeys.has(topicKey);
    const teachSlot = createEl("span");
    ctx.ui.mountButton(
      teachSlot,
      {
        label: isLaunching ? "Ind\xEDt\xE1s..." : "Tanul\xE1s",
        icon: STATIC_PLAY_SVG,
        variant: "default",
        size: "xs",
        disabled: isLaunching,
        title: "\xDAj LearnHarness tanul\xE1si munkamenet ind\xEDt\xE1sa ehhez a t\xE9telhez",
        onClick: () => handleLaunchSmart({ kind: "topic", topicId: topic.id }, "teach", topicKey)
      },
      { signal }
    );
    controls.appendChild(teachSlot);
    const practiceSlot = createEl("span");
    ctx.ui.mountButton(
      practiceSlot,
      {
        label: "Gyakorl\xE1s",
        icon: STATIC_TARGET_SVG,
        variant: "secondary",
        size: "xs",
        disabled: isLaunching,
        title: "1-t\xE9m\xE1s c\xE9lzott gyakorl\xE1s ind\xEDt\xE1sa ehhez a t\xE9telhez",
        onClick: () => handleLaunchSmart({ kind: "topic", topicId: topic.id }, "practice", topicKey)
      },
      { signal }
    );
    controls.appendChild(practiceSlot);
    const menuAnchor = createEl("span");
    ctx.ui.mountButton(
      menuAnchor,
      {
        label: "T\xE9tel m\u0171veletek",
        icon: STATIC_MORE_SVG,
        iconOnly: true,
        variant: "ghost",
        size: "icon-sm",
        onClick: () => {
          ctx.ui.openMenu(
            menuAnchor,
            {
              label: topic.title,
              items: [
                {
                  key: "edit",
                  label: "Szerkeszt\xE9s \xE9s linkek",
                  onSelect: () => openTopicDialog(course, topic)
                },
                {
                  key: "prompt-teach",
                  label: "Tanul\xE1si prompt m\xE1sol\xE1sa",
                  onSelect: async () => {
                    const prompt = buildStudyPrompt(course, topic, metrics);
                    const res = await copyTextWithDialogFallback(
                      ctx,
                      `Tanul\xE1si prompt \u2014 ${topic.title}`,
                      prompt,
                      mountSignal
                    );
                    if (res === "copied") showInfo("Tanul\xE1si prompt a v\xE1g\xF3lapra m\xE1solva.");
                  }
                },
                {
                  key: "prompt-practice",
                  label: "Gyakorl\xE1si prompt m\xE1sol\xE1sa",
                  onSelect: async () => {
                    let prompt;
                    try {
                      const prepared = await ctx.call("prepare-session-launch", {
                        topicId: topic.id,
                        kind: "practice",
                        todayIso: localTodayIso()
                      });
                      prompt = prepared.prompt;
                    } catch {
                      prompt = buildPracticePrompt(course, topic, metrics);
                    }
                    if (mountSignal.aborted) return;
                    const res = await copyTextWithDialogFallback(
                      ctx,
                      `Gyakorl\xE1si prompt \u2014 ${topic.title}`,
                      prompt,
                      mountSignal
                    );
                    if (res === "copied") showInfo("Gyakorl\xE1si prompt a v\xE1g\xF3lapra m\xE1solva.");
                  }
                },
                {
                  key: "delete",
                  label: "T\xE9tel t\xF6rl\xE9se",
                  onSelect: () => openConfirmDeleteDialog(
                    "T\xE9tel t\xF6rl\xE9se",
                    `Biztosan t\xF6rl\xF6d ezt a t\xE9telt: \u201E${topic.title}\u201D?`,
                    async () => {
                      await runMutation("delete-topic", { id: topic.id });
                    }
                  )
                }
              ]
            },
            { signal }
          );
        }
      },
      { signal }
    );
    controls.appendChild(menuAnchor);
    topRow.appendChild(controls);
    card.appendChild(topRow);
    if (enrichment) {
      const live = enrichment.live;
      const cardHealth = live.cardHealth && live.cardHealth.totalCards > 0 ? live.cardHealth : null;
      const hasLinks = enrichment.resolvedSessions.length > 0 || enrichment.resolvedNodes.length > 0 || enrichment.resolvedDerivedNodes.length > 0 || live.pendingProposalCount > 0 || topic.lastReviewedAt !== null || cardHealth !== null;
      if (hasLinks) {
        const linkRow = createEl("div", { className: "ep-links-row" });
        if (topic.lastReviewedAt) {
          linkRow.appendChild(
            createEl("span", { className: "ep-meta-pill", text: `\xC1tn\xE9zve: ${topic.lastReviewedAt}` })
          );
        }
        if (live.activeBusy) {
          const busySlot = createEl("span");
          ctx.ui.mountBadge(busySlot, { text: "Akt\xEDv chat", color: "#3b82f6" }, { signal });
          linkRow.appendChild(busySlot);
        }
        if (live.totalMessages > 0) {
          linkRow.appendChild(
            createEl("span", { className: "ep-meta-pill", text: `${live.totalMessages} \xFCzenet` })
          );
        }
        if (live.totalUniquePropositionCount > 0) {
          linkRow.appendChild(
            createEl("span", {
              className: "ep-meta-pill",
              text: `${live.totalUniquePropositionCount} \xE1ll\xEDt\xE1s`
            })
          );
        }
        if (cardHealth) {
          const pillClass = cardHealth.relearningCount > 0 ? "ep-meta-pill ep-card-health-pill ep-card-health-warn" : "ep-meta-pill ep-card-health-pill";
          linkRow.appendChild(
            createEl("span", {
              className: pillClass,
              text: formatTopicCardHealthText(cardHealth),
              title: `FSRS-6 k\xE1rtya\xE1llapot (csak olvashat\xF3): ${cardHealth.totalCards} akt\xEDv, ${cardHealth.strongCount} stabil, ${cardHealth.dueCount} esed\xE9kes, ${cardHealth.relearningCount} \xFAjratanul\xE1s, ${cardHealth.lapsedCount} felejtett, ma \xE1tn\xE9zve: ${cardHealth.reviewedTodayCount}`,
              attrs: { "data-ep-topic-card-health": "true" }
            })
          );
        }
        if (live.needsPracticeHint) {
          const hintSlot = createEl("span");
          ctx.ui.mountBadge(hintSlot, { text: "Gyakorl\xE1s javasolt", color: "var(--lh-warning)" }, { signal });
          linkRow.appendChild(hintSlot);
        }
        if (live.pendingProposalCount > 0) {
          const propSlot = createEl("span");
          ctx.ui.mountBadge(
            propSlot,
            { text: `${live.pendingProposalCount} f\xFCgg\u0151 AI javaslat`, color: "var(--lh-warning)" },
            { signal }
          );
          linkRow.appendChild(propSlot);
        }
        for (const sess of enrichment.resolvedSessions) {
          if (sess.missing) {
            const slot = createEl("span");
            ctx.ui.mountBadge(
              slot,
              { text: `T\xF6r\xF6lt session (${sess.id.slice(0, 8)})`, color: "var(--lh-warning)" },
              { signal }
            );
            linkRow.appendChild(slot);
          } else {
            const kindTag = sess.kind === "practice" ? "Gyakorl\xE1s" : "Tanul\xE1s";
            const btn = createEl("button", {
              className: "ep-link-chip",
              text: `${kindTag}: ${sess.title ?? sess.id}${sess.messageCount > 0 ? ` (${sess.messageCount})` : ""}`,
              title: "Megnyit\xE1s a LearnHarness-ben",
              attrs: { type: "button" }
            });
            btn.addEventListener("click", () => ctx.app.openSession(sess.id), { signal });
            linkRow.appendChild(btn);
          }
        }
        const manualNodeIds = new Set(topic.linkedNodeIds);
        for (const node of enrichment.resolvedNodes) {
          const slot = createEl("span");
          ctx.ui.mountBadge(
            slot,
            node.missing ? { text: `T\xF6r\xF6lt fogalom (${node.id.slice(0, 8)})`, color: "var(--lh-warning)" } : { text: `Fogalom: ${node.name ?? node.id}`, color: "var(--lh-accent)" },
            { signal }
          );
          linkRow.appendChild(slot);
        }
        for (const derived of enrichment.resolvedDerivedNodes) {
          if (manualNodeIds.has(derived.id)) continue;
          const slot = createEl("span");
          ctx.ui.mountBadge(
            slot,
            { text: `Sessionb\u0151l: ${derived.name ?? derived.id}` },
            { signal }
          );
          linkRow.appendChild(slot);
        }
        card.appendChild(linkRow);
      }
    }
    return card;
  }
  function renderContainerSubTabs(topicCount, questionCount, signal) {
    const bar = createEl("div", { className: "ep-subtabs", attrs: { role: "tablist" } });
    const defs = [
      { id: "topics", label: `T\xE9telek (${topicCount})` },
      { id: "questions", label: `Vizsgak\xE9rd\xE9sek (${questionCount})` }
    ];
    for (const def of defs) {
      const btn = createEl("button", {
        className: `ep-subtab${courseSubTab === def.id ? " ep-subtab-active" : ""}`,
        text: def.label,
        attrs: { type: "button", role: "tab", "aria-selected": String(courseSubTab === def.id) }
      });
      btn.addEventListener(
        "click",
        () => {
          courseSubTab = def.id;
          render();
        },
        { signal }
      );
      bar.appendChild(btn);
    }
    return bar;
  }
  function renderPathDetail(sp, snap, signal) {
    const detail = createEl("div", { className: "ep-course-detail" });
    const detailHeader = createEl("div", { className: "ep-detail-header" });
    const titleBlock = createEl("div");
    const titleRow = createEl("div", { className: "ep-hero-row-title-line" });
    titleRow.appendChild(createEl("h2", { className: "ep-detail-title", text: sp.title }));
    titleRow.appendChild(createEl("span", { className: "ep-source-tag", text: "Learning Path" }));
    titleBlock.appendChild(titleRow);
    const subParts = [`${sp.secureNodes}/${sp.totalNodes} biztos`];
    if (sp.config.examDate && sp.daysUntilExam !== null) {
      subParts.push(`Vizsga: ${sp.config.examDate} (${formatDaysUntilExam(sp.daysUntilExam)})`);
      subParts.push(`Puffer: ${sp.config.bufferDays} nap`);
      if (sp.dailyTeachQuota > 0) subParts.push(`\xDAj anyag kv\xF3ta: ${sp.dailyTeachQuota}/nap`);
    } else {
      subParts.push("Nincs vizsgad\xE1tum be\xE1ll\xEDtva");
    }
    titleBlock.appendChild(createEl("div", { className: "ep-muted ep-small", text: subParts.join(" \xB7 ") }));
    if (sp.goal) {
      titleBlock.appendChild(createEl("div", { className: "ep-muted ep-small", text: sp.goal }));
    }
    detailHeader.appendChild(titleBlock);
    const actionSlot = createEl("span");
    ctx.ui.mountButton(
      actionSlot,
      {
        label: sp.config.examDate ? "Vizsgad\xE1tum szerkeszt\xE9se" : "Vizsgad\xE1tum be\xE1ll\xEDt\xE1sa",
        variant: "secondary",
        size: "sm",
        onClick: () => openPathConfigDialog(sp)
      },
      { signal }
    );
    detailHeader.appendChild(actionSlot);
    detail.appendChild(detailHeader);
    const pathQCount = snap.questionBankSummary?.questionCountByContainer?.[sp.id] ?? 0;
    detail.appendChild(renderContainerSubTabs(sp.totalNodes, pathQCount, signal));
    if (courseSubTab === "questions") {
      const pathTargets = sp.modules.flatMap(
        (m) => m.nodes.map((n) => ({ targetKey: `lp:${sp.id}:${n.id}`, title: n.title }))
      );
      detail.appendChild(
        renderQuestionBankPanel(ctx, sp.id, sp.title, pathTargets, signal, {
          onSnapshotUpdated: (next, msg) => {
            adoptSnapshot(next);
            if (msg) showInfo(msg);
          },
          onError: setError
        })
      );
      return detail;
    }
    const color = sp.config.color ?? COURSE_COLOR_PALETTE[0];
    if (sp.modules.length === 0) {
      detail.appendChild(
        createEl("div", { className: "ep-empty-inline ep-muted", text: "Ez a Learning Path m\xE9g nem tartalmaz csom\xF3pontokat." })
      );
      return detail;
    }
    for (const mod of sp.modules) {
      const modBox = createEl("div", { className: "ep-path-module" });
      modBox.appendChild(createEl("h3", { className: "ep-path-module-title", text: mod.title }));
      const list = createEl("div", { className: "ep-topic-list" });
      for (const node of mod.nodes) {
        const nodeKey = `lp:${sp.id}:${node.id}`;
        const proj = snap.smartDashboard.projectionsByKey[nodeKey];
        const tooltip = proj ? proj.reps > 0 ? `S=${proj.stability.toFixed(1)}n \xB7 D=${proj.difficulty.toFixed(1)}${proj.rToday !== null ? ` \xB7 R(ma)=${Math.round(proj.rToday * 100)}%` : ""}${proj.rExamSkip !== null ? ` \xB7 R(vizsga)=${Math.round(proj.rExamSkip * 100)}%` : ""}` : "M\xE9g nincs FSRS gyakorl\xE1si el\u0151zm\xE9ny" : "";
        const card = createEl("div", { className: "ep-topic-card", title: tooltip });
        card.style.borderLeftColor = color;
        const topRow = createEl("div", { className: "ep-topic-top" });
        const titleCol = createEl("div", { className: "ep-topic-title-col" });
        const titleLine = createEl("div", { className: "ep-hero-row-title-line" });
        titleLine.appendChild(createEl("span", { className: "ep-topic-title", text: node.title }));
        if (proj?.badge) {
          const badgeMeta = PRACTICE_BADGE_META[proj.badge];
          const bSlot = createEl("span", { title: tooltip });
          ctx.ui.mountBadge(bSlot, { text: badgeMeta.label, color: badgeMeta.color }, { signal });
          titleLine.appendChild(bSlot);
          if (proj.badge === "due_today" && proj.reasonTag) {
            titleLine.appendChild(
              createEl("span", {
                className: "ep-reason-pill",
                text: PRACTICE_REASON_LABELS[proj.reasonTag]
              })
            );
          }
        } else {
          titleLine.appendChild(createEl("span", { className: "ep-muted ep-small", text: "M\xE9g nem kezdett" }));
        }
        titleCol.appendChild(titleLine);
        if (node.goal) {
          titleCol.appendChild(createEl("div", { className: "ep-topic-notes-preview", text: node.goal }));
        }
        topRow.appendChild(titleCol);
        const controls = createEl("div", { className: "ep-topic-controls" });
        const isLaunching = launchingKeys.has(nodeKey);
        const teachSlot = createEl("span");
        const pracSlot = createEl("span");
        controls.append(teachSlot, pracSlot);
        ctx.ui.mountButton(
          teachSlot,
          {
            label: isLaunching ? "Ind\xEDt\xE1s..." : "Tanul\xE1s",
            icon: STATIC_PLAY_SVG,
            variant: proj?.lifecycle === "unstarted" ? "default" : "outline",
            size: "xs",
            disabled: isLaunching,
            onClick: () => handleLaunchSmart({ kind: "path-node", pathId: sp.id, nodeId: node.id }, "teach", nodeKey)
          },
          { signal }
        );
        ctx.ui.mountButton(
          pracSlot,
          {
            label: "Gyakorl\xE1s",
            icon: STATIC_TARGET_SVG,
            variant: proj?.dueToday ? "default" : "secondary",
            size: "xs",
            disabled: isLaunching,
            onClick: () => handleLaunchSmart({ kind: "path-node", pathId: sp.id, nodeId: node.id }, "practice", nodeKey)
          },
          { signal }
        );
        topRow.appendChild(controls);
        card.appendChild(topRow);
        list.appendChild(card);
      }
      modBox.appendChild(list);
      detail.appendChild(modBox);
    }
    return detail;
  }
  function renderCoursesTab(snap, signal) {
    const wrapper = createEl("section", { className: "ep-section" });
    const visiblePaths = snap.smartDashboard.syncedPaths.filter((p) => !p.config.hidden);
    const hiddenPaths = snap.smartDashboard.syncedPaths.filter((p) => p.config.hidden);
    if (snap.state.courses.length === 0 && visiblePaths.length === 0 && hiddenPaths.length === 0) {
      return renderTodayView(ctx, snap, signal, {
        launchingKeys,
        onLaunchSmart: (t, k, key) => {
          void handleLaunchSmart(t, k, key);
        },
        onOpenNewCourse: () => openCourseDialog(null),
        onOpenCoursesTab: () => {
          activeTab = "courses";
          render();
        }
      });
    }
    const layout = createEl("div", { className: "ep-courses-layout" });
    const sortedCourses = [...snap.state.courses].sort((a, b) => a.examDate.localeCompare(b.examDate));
    const sidebar = createEl("div", { className: "ep-course-list" });
    for (const course of sortedCourses) {
      const metrics = snap.metricsByCourse[course.id];
      const isSelected = selected?.kind === "course" && selected.id === course.id;
      const card = createEl("div", {
        className: `ep-course-card${isSelected ? " ep-course-card-selected" : ""}`
      });
      card.style.borderLeftColor = course.color;
      const cardHeader = createEl("div", { className: "ep-course-card-header" });
      const selectBtn = createEl("button", {
        className: "ep-course-select-btn",
        attrs: { type: "button" }
      });
      selectBtn.appendChild(createEl("div", { className: "ep-course-name", text: course.name }));
      selectBtn.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: `Vizsga: ${course.examDate} \u2022 ${metrics ? formatDaysUntilExam(metrics.daysUntilExam) : ""}`
        })
      );
      selectBtn.addEventListener(
        "click",
        () => {
          selected = { kind: "course", id: course.id };
          render();
        },
        { signal }
      );
      cardHeader.appendChild(selectBtn);
      const menuAnchor = createEl("span");
      ctx.ui.mountButton(
        menuAnchor,
        {
          label: `${course.name} m\u0171veletek`,
          icon: STATIC_MORE_SVG,
          iconOnly: true,
          variant: "ghost",
          size: "icon-sm",
          onClick: () => {
            ctx.ui.openMenu(
              menuAnchor,
              {
                label: course.name,
                items: [
                  {
                    key: "edit",
                    label: "Tant\xE1rgy szerkeszt\xE9se",
                    onSelect: () => openCourseDialog(course)
                  },
                  {
                    key: "bulk-ai",
                    label: "Tematika import (AI / PDF)",
                    onSelect: () => openSyllabusImportDialog(course, "ai")
                  },
                  {
                    key: "bulk-manual",
                    label: "Soronk\xE9nti beilleszt\xE9s (0 AI)",
                    onSelect: () => openSyllabusImportDialog(course, "manual")
                  },
                  {
                    key: "export-bundle",
                    label: "Vizsgacsomag export (.zip)",
                    onSelect: () => openBundleExportDialog(course.id)
                  },
                  {
                    key: "delete",
                    label: "Tant\xE1rgy t\xF6rl\xE9se",
                    onSelect: () => openConfirmDeleteDialog(
                      "Tant\xE1rgy t\xF6rl\xE9se",
                      `Biztosan t\xF6rl\xF6d a(z) \u201E${course.name}\u201D tant\xE1rgyat \xE9s az \xF6sszes hozz\xE1 tartoz\xF3 t\xE9telt?`,
                      async () => {
                        await runMutation("delete-course", { id: course.id });
                      }
                    )
                  }
                ]
              },
              { signal }
            );
          }
        },
        { signal }
      );
      cardHeader.appendChild(menuAnchor);
      card.appendChild(cardHeader);
      if (metrics) {
        const badgeRow = createEl("div", { className: "ep-course-badges" });
        const paceSlot = createEl("span");
        ctx.ui.mountBadge(
          paceSlot,
          {
            text: PACE_STATUS_META[metrics.paceStatus].label,
            color: PACE_STATUS_META[metrics.paceStatus].color
          },
          { signal }
        );
        badgeRow.appendChild(paceSlot);
        badgeRow.appendChild(
          createEl("span", {
            className: "ep-muted ep-small",
            text: `${metrics.understoodTopics}/${metrics.totalTopics} k\xE9sz`
          })
        );
        card.appendChild(badgeRow);
        const progressTrack = createEl("div", { className: "ep-progress-track" });
        const progressFill = createEl("div", { className: "ep-progress-fill" });
        progressFill.style.width = `${metrics.progressPct}%`;
        progressFill.style.backgroundColor = course.color;
        progressTrack.appendChild(progressFill);
        card.appendChild(progressTrack);
      }
      sidebar.appendChild(card);
    }
    const pathsToShow = showHiddenPaths ? snap.smartDashboard.syncedPaths : visiblePaths;
    for (const sp of pathsToShow) {
      const isSelected = selected?.kind === "path" && selected.id === sp.id;
      const color = sp.config.color ?? COURSE_COLOR_PALETTE[0];
      const card = createEl("div", {
        className: `ep-course-card${isSelected ? " ep-course-card-selected" : ""}${sp.config.hidden ? " ep-card-hidden" : ""}`
      });
      card.style.borderLeftColor = color;
      const cardHeader = createEl("div", { className: "ep-course-card-header" });
      const selectBtn = createEl("button", {
        className: "ep-course-select-btn",
        attrs: { type: "button" }
      });
      const nameRow = createEl("div", { className: "ep-hero-row-title-line" });
      nameRow.append(
        createEl("span", { className: "ep-course-name", text: sp.title }),
        createEl("span", { className: "ep-source-tag", text: "Learning Path" })
      );
      selectBtn.appendChild(nameRow);
      selectBtn.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: sp.config.examDate && sp.daysUntilExam !== null ? `Vizsga: ${sp.config.examDate} \u2022 ${formatDaysUntilExam(sp.daysUntilExam)}` : `${sp.secureNodes}/${sp.totalNodes} biztos \xB7 Vizsgad\xE1tum nincs be\xE1ll\xEDtva`
        })
      );
      selectBtn.addEventListener(
        "click",
        () => {
          selected = { kind: "path", id: sp.id };
          render();
        },
        { signal }
      );
      cardHeader.appendChild(selectBtn);
      const menuAnchor = createEl("span");
      ctx.ui.mountButton(
        menuAnchor,
        {
          label: `${sp.title} m\u0171veletek`,
          icon: STATIC_MORE_SVG,
          iconOnly: true,
          variant: "ghost",
          size: "icon-sm",
          onClick: () => {
            ctx.ui.openMenu(
              menuAnchor,
              {
                label: sp.title,
                items: [
                  {
                    key: "config",
                    label: "Vizsgad\xE1tum \xE9s puffer",
                    onSelect: () => openPathConfigDialog(sp)
                  },
                  {
                    key: "toggle-hidden",
                    label: sp.config.hidden ? "Megjelen\xEDt\xE9s a tervez\u0151ben" : "Elrejt\xE9s",
                    onSelect: async () => {
                      await runMutation("set-path-config", {
                        pathId: sp.id,
                        hidden: !sp.config.hidden
                      });
                    }
                  }
                ]
              },
              { signal }
            );
          }
        },
        { signal }
      );
      cardHeader.appendChild(menuAnchor);
      card.appendChild(cardHeader);
      const metaRow = createEl("div", { className: "ep-course-badges" });
      metaRow.appendChild(
        createEl("span", {
          className: "ep-muted ep-small",
          text: `${sp.secureNodes}/${sp.totalNodes} biztos${sp.dueNodes > 0 ? ` \xB7 ${sp.dueNodes} esed\xE9kes` : ""}`
        })
      );
      if (!sp.config.examDate && !sp.config.hidden) {
        const setDateSlot = createEl("span");
        ctx.ui.mountButton(
          setDateSlot,
          {
            label: "Vizsgad\xE1tum be\xE1ll\xEDt\xE1sa",
            variant: "outline",
            size: "xs",
            onClick: () => openPathConfigDialog(sp)
          },
          { signal }
        );
        metaRow.appendChild(setDateSlot);
      }
      card.appendChild(metaRow);
      const pct = sp.totalNodes > 0 ? Math.round(sp.secureNodes / sp.totalNodes * 100) : 0;
      const progressTrack = createEl("div", { className: "ep-progress-track" });
      const progressFill = createEl("div", { className: "ep-progress-fill" });
      progressFill.style.width = `${pct}%`;
      progressFill.style.backgroundColor = color;
      progressTrack.appendChild(progressFill);
      card.appendChild(progressTrack);
      sidebar.appendChild(card);
    }
    if (hiddenPaths.length > 0) {
      const toggleBtn = createEl("button", {
        className: "ep-link-chip ep-small",
        text: showHiddenPaths ? "Rejtett Learning Path-ok elrejt\xE9se" : `Rejtett Learning Path-ok megjelen\xEDt\xE9se (${hiddenPaths.length})`,
        attrs: { type: "button" }
      });
      toggleBtn.addEventListener(
        "click",
        () => {
          showHiddenPaths = !showHiddenPaths;
          render();
        },
        { signal }
      );
      sidebar.appendChild(toggleBtn);
    }
    layout.appendChild(sidebar);
    const selectedPath = selected?.kind === "path" ? snap.smartDashboard.syncedPaths.find((p) => p.id === selected.id) ?? null : null;
    const selectedCourse = selected?.kind === "course" ? snap.state.courses.find((c) => c.id === selected.id) ?? null : !selectedPath && sortedCourses.length > 0 ? sortedCourses[0] : null;
    if (selectedPath) {
      layout.appendChild(renderPathDetail(selectedPath, snap, signal));
      wrapper.appendChild(layout);
      return wrapper;
    }
    if (!selectedCourse) {
      const fallbackPath = visiblePaths[0] ?? pathsToShow[0] ?? null;
      if (fallbackPath) {
        layout.appendChild(renderPathDetail(fallbackPath, snap, signal));
      }
      wrapper.appendChild(layout);
      return wrapper;
    }
    const selectedMetrics = snap.metricsByCourse[selectedCourse.id];
    const detail = createEl("div", { className: "ep-course-detail" });
    const detailHeader = createEl("div", { className: "ep-detail-header" });
    const titleBlock = createEl("div");
    titleBlock.appendChild(createEl("h2", { className: "ep-detail-title", text: selectedCourse.name }));
    if (selectedMetrics) {
      const selectedLive = snap.liveSummaryByCourse[selectedCourse.id];
      const liveText = selectedLive && (selectedLive.linkedSessionCount > 0 || selectedLive.uniquePropositionCount > 0) ? ` \u2022 \xC9l\u0151: ${selectedLive.studiedTopicsCount} tanult, ${selectedLive.practicedTopicsCount} gyakorolt, ${selectedLive.uniquePropositionCount} \xE1ll\xEDt\xE1s` : "";
      const courseCardHealth = selectedLive?.cardHealth && selectedLive.cardHealth.totalCards > 0 ? selectedLive.cardHealth : null;
      titleBlock.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: `Vizsga: ${selectedCourse.examDate} (${formatDaysUntilExam(selectedMetrics.daysUntilExam)}) \u2022 Puffer: ${selectedCourse.bufferDays} nap \u2022 Hat\xE9kony tanul\xE1si napok: ${selectedMetrics.effectiveStudyDays} \u2022 Napi kv\xF3ta: ${selectedMetrics.dailyQuota} t\xE9tel${liveText}`
        })
      );
      if (courseCardHealth) {
        titleBlock.appendChild(
          createEl("div", {
            className: "ep-course-card-health ep-small ep-muted",
            attrs: { "data-ep-course-card-health": "true" },
            text: formatCourseCardHealthSegment(courseCardHealth)
          })
        );
      }
    }
    detailHeader.appendChild(titleBlock);
    const allTopicsOfCourse = snap.state.topics.filter((t) => t.courseId === selectedCourse.id).sort((a, b) => a.order - b.order);
    const hasCourseTopics = allTopicsOfCourse.length > 0;
    const detailActions = createEl("div", { className: "ep-action-group" });
    const mockSlot = createEl("span", {
      title: hasCourseTopics ? "Konfigur\xE1lhat\xF3, t\xF6bbt\xE9m\xE1s Vizsga-f\u0151pr\xF3ba ind\xEDt\xE1sa ehhez a tant\xE1rgyhoz" : "Adj hozz\xE1 legal\xE1bb 1 t\xE9telt a Vizsga-f\u0151pr\xF3ba ind\xEDt\xE1s\xE1hoz."
    });
    const bulkSlot = createEl("span");
    const addTopicSlot = createEl("span");
    detailActions.append(mockSlot, bulkSlot, addTopicSlot);
    ctx.ui.mountButton(
      mockSlot,
      {
        label: "Vizsga-f\u0151pr\xF3ba (Practice)",
        icon: STATIC_TARGET_SVG,
        variant: "secondary",
        size: "sm",
        disabled: !hasCourseTopics,
        onClick: () => handleOpenCourseMock(selectedCourse.id)
      },
      { signal }
    );
    ctx.ui.mountButton(
      bulkSlot,
      {
        label: "Tematika import (AI / PDF)",
        icon: STATIC_SPARKLES_SVG,
        variant: "secondary",
        size: "sm",
        onClick: () => openSyllabusImportDialog(selectedCourse, "ai")
      },
      { signal }
    );
    ctx.ui.mountButton(
      addTopicSlot,
      {
        label: "\xDAj t\xE9tel",
        icon: STATIC_PLUS_SVG,
        variant: "default",
        size: "sm",
        onClick: () => openTopicDialog(selectedCourse, null)
      },
      { signal }
    );
    detailHeader.appendChild(detailActions);
    detail.appendChild(detailHeader);
    const courseQCount = snap.questionBankSummary?.questionCountByContainer?.[selectedCourse.id] ?? 0;
    const courseSources = selectedCourse.sources ?? [];
    const sourcesBox = createEl("section", { className: "ep-sources-card" });
    const sourcesHead = createEl("div", { className: "ep-sources-head" });
    sourcesHead.appendChild(
      createEl("div", {
        className: "ep-sources-title",
        text: `Forr\xE1sok (${courseSources.length})`
      })
    );
    const isAttachingHere = attachingSourceCourseId === selectedCourse.id;
    const sourceFileInput = createEl("input", {
      className: "ep-sr-only",
      attrs: { type: "file", accept: ".md,.markdown,.pdf,text/markdown,application/pdf" }
    });
    sourceFileInput.disabled = isAttachingHere || indexingSourceId !== null;
    sourceFileInput.addEventListener(
      "change",
      () => {
        const f = sourceFileInput.files?.[0];
        sourceFileInput.value = "";
        if (f) void handleAttachSourceFile(selectedCourse, f);
      },
      { signal }
    );
    const attachLabel = createEl(
      "label",
      { className: "ep-file-picker-btn" },
      sourceFileInput,
      createEl("span", { text: isAttachingHere ? "Feldolgoz\xE1s..." : "+ Forr\xE1s (.md / .pdf)" })
    );
    sourcesHead.appendChild(attachLabel);
    sourcesBox.appendChild(sourcesHead);
    if (courseSources.length === 0) {
      sourcesBox.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: "Csatolj .md vagy .pdf tananyagot, hogy az \xE1gens fejezet vagy oldal alapj\xE1n tudjon pontosan olvasni bel\u0151le."
        })
      );
    } else {
      const srcList = createEl("div", { className: "ep-sources-list" });
      for (const src of courseSources) {
        const row = createEl("div", { className: "ep-source-row" });
        const info = createEl("div", { className: "ep-source-info" });
        info.appendChild(createEl("span", { className: "ep-source-tag", text: src.kind.toUpperCase() }));
        info.appendChild(createEl("span", { className: "ep-small ep-source-name", text: src.title }));
        const metaParts = [];
        if (src.indexed) {
          metaParts.push(
            src.sectionCount !== void 0 ? `${src.sectionCount} szakasz` : "Indexelt"
          );
          if (src.totalPages !== void 0) metaParts.push(`${src.totalPages} oldal`);
        } else {
          metaParts.push("Nincs indexelve");
        }
        info.appendChild(createEl("span", { className: "ep-muted ep-small", text: metaParts.join(" \xB7 ") }));
        row.appendChild(info);
        const rowActions = createEl("div", { className: "ep-action-group" });
        if (src.kind === "pdf" && !src.indexed) {
          const idxSlot = createEl("span");
          const isIdxBusy = indexingSourceId === src.id;
          ctx.ui.mountButton(
            idxSlot,
            {
              label: isIdxBusy ? "Indexel\xE9s..." : "Indexel\xE9s",
              variant: "secondary",
              size: "xs",
              disabled: isIdxBusy || indexingSourceId !== null,
              onClick: () => {
                void handleIndexUnindexedPdf(selectedCourse.id, src);
              }
            },
            { signal }
          );
          rowActions.appendChild(idxSlot);
        }
        const delSlot = createEl("span");
        ctx.ui.mountButton(
          delSlot,
          {
            label: "T\xF6rl\xE9s",
            variant: "ghost",
            size: "xs",
            onClick: () => openConfirmDeleteDialog(
              "Forr\xE1s t\xF6rl\xE9se",
              `Biztosan t\xF6rl\xF6d ezt a forr\xE1st: \u201E${src.title}\u201D?`,
              async () => {
                await runMutation("delete-course-source", {
                  courseId: selectedCourse.id,
                  sourceId: src.id
                });
                showInfo(`Forr\xE1s t\xF6r\xF6lve: ${src.title}`);
              }
            )
          },
          { signal }
        );
        rowActions.appendChild(delSlot);
        row.appendChild(rowActions);
        srcList.appendChild(row);
      }
      sourcesBox.appendChild(srcList);
    }
    detail.appendChild(sourcesBox);
    detail.appendChild(renderContainerSubTabs(allTopicsOfCourse.length, courseQCount, signal));
    if (courseSubTab === "questions") {
      const courseTargets = allTopicsOfCourse.map((t) => ({
        targetKey: `topic:${t.id}`,
        title: t.title
      }));
      detail.appendChild(
        renderQuestionBankPanel(ctx, selectedCourse.id, selectedCourse.name, courseTargets, signal, {
          onSnapshotUpdated: (next, msg) => {
            adoptSnapshot(next);
            if (msg) showInfo(msg);
          },
          onError: setError
        })
      );
      layout.appendChild(detail);
      wrapper.appendChild(layout);
      return wrapper;
    }
    const filterBar = createEl("div", { className: "ep-filter-bar" });
    const searchInput = createEl("input", {
      className: "ep-input",
      attrs: { type: "search", placeholder: "Keres\xE9s a t\xE9telek k\xF6z\xF6tt...", "data-ep-search": "true" }
    });
    searchInput.value = topicSearch;
    searchInput.addEventListener(
      "input",
      () => {
        topicSearch = searchInput.value;
        render();
      },
      { signal }
    );
    const statusFilter = createEl("select", { className: "ep-select ep-filter-select" });
    statusFilter.appendChild(createEl("option", { text: "\xD6sszes st\xE1tusz", attrs: { value: "all" } }));
    for (const st of TOPIC_STATUSES) {
      const opt = createEl("option", { text: TOPIC_STATUS_META[st].label, attrs: { value: st } });
      if (st === topicStatusFilter) opt.selected = true;
      statusFilter.appendChild(opt);
    }
    statusFilter.addEventListener(
      "change",
      () => {
        topicStatusFilter = statusFilter.value;
        render();
      },
      { signal }
    );
    filterBar.append(searchInput, statusFilter);
    detail.appendChild(filterBar);
    const needle = topicSearch.trim().toLowerCase();
    const courseTopics = snap.state.topics.filter((t) => t.courseId === selectedCourse.id).filter((t) => topicStatusFilter === "all" ? true : t.status === topicStatusFilter).filter(
      (t) => needle ? t.title.toLowerCase().includes(needle) || t.notes.toLowerCase().includes(needle) : true
    ).sort((a, b) => a.order - b.order);
    if (courseTopics.length === 0) {
      detail.appendChild(
        createEl("div", {
          className: "ep-empty-inline ep-muted",
          text: snap.state.topics.some((t) => t.courseId === selectedCourse.id) ? "Nincs a sz\u0171r\xE9snek megfelel\u0151 t\xE9tel." : "Ehhez a tant\xE1rgyhoz m\xE9g nincs felvett t\xE9tel. Haszn\xE1ld a \u201ETematika import\u201D vagy az \u201E\xDAj t\xE9tel\u201D gombot!"
        })
      );
    } else {
      const list = createEl("div", { className: "ep-topic-list" });
      for (const topic of courseTopics) {
        list.appendChild(renderTopicRow(selectedCourse, topic, snap, signal, false));
      }
      detail.appendChild(list);
    }
    layout.appendChild(detail);
    wrapper.appendChild(layout);
    return wrapper;
  }
  function render() {
    if (mountSignal.aborted) return;
    const activeEl = document.activeElement;
    let restoreSearchSelection = null;
    if (activeEl instanceof HTMLInputElement && activeEl.dataset.epSearch === "true") {
      restoreSearchSelection = { start: activeEl.selectionStart, end: activeEl.selectionEnd };
    }
    renderAbort?.abort();
    renderAbort = new AbortController();
    const signal = renderAbort.signal;
    container.replaceChildren();
    const root = createEl("div", { className: "ep-root" });
    const header = createEl("header", { className: "ep-header" });
    const headerTitle = createEl("div");
    headerTitle.appendChild(createEl("h1", { className: "ep-title", text: "Vizsgatervez\u0151" }));
    header.appendChild(headerTitle);
    const headerActions = createEl("div", { className: "ep-action-group" });
    const addCourseSlot = createEl("span");
    const moreMenuSlot = createEl("span");
    headerActions.append(addCourseSlot, moreMenuSlot);
    ctx.ui.mountButton(
      addCourseSlot,
      {
        label: "+ T\xE1rgy",
        variant: "default",
        size: "sm",
        onClick: () => openCourseDialog(null)
      },
      { signal }
    );
    ctx.ui.mountButton(
      moreMenuSlot,
      {
        label: "Tov\xE1bbi m\u0171veletek",
        icon: STATIC_MORE_SVG,
        iconOnly: true,
        variant: "outline",
        size: "icon-sm",
        onClick: () => {
          ctx.ui.openMenu(
            moreMenuSlot,
            {
              label: "Vizsgatervez\u0151",
              items: [
                {
                  key: "settings",
                  label: "AI \xE9s gyakorl\xE1s be\xE1ll\xEDt\xE1sok",
                  onSelect: () => ctx.app.openSettings()
                },
                {
                  key: "export",
                  label: "Export (.json)",
                  onSelect: () => openExportDialog()
                },
                {
                  key: "import",
                  label: "Import (.json)",
                  onSelect: () => openImportDialog()
                },
                {
                  key: "export-bundle",
                  label: "Vizsgacsomag export (.zip)",
                  onSelect: () => openBundleExportDialog()
                },
                {
                  key: "import-bundle",
                  label: "Vizsgacsomag import (.zip)",
                  onSelect: () => openBundleImportDialog()
                }
              ]
            },
            { signal }
          );
        }
      },
      { signal }
    );
    header.appendChild(headerActions);
    root.appendChild(header);
    if (snapshot) {
      const summaryWrap = createEl("div", { className: "ep-summary-wrap" });
      summaryWrap.appendChild(
        createEl("div", {
          className: "ep-summary-line",
          text: snapshot.smartDashboard.summary.text
        })
      );
      if (snapshot.smartDashboard.summary.gpsPulseText) {
        summaryWrap.appendChild(
          createEl("span", {
            className: "ep-gps-pulse-pill",
            text: snapshot.smartDashboard.summary.gpsPulseText
          })
        );
      }
      root.appendChild(summaryWrap);
    }
    if (snapshot?.recoveryWarning) {
      const warn = snapshot.recoveryWarning;
      const banner = createEl("div", { className: "ep-banner ep-banner-warning" });
      const textBox = createEl("div");
      const hasCorruptFile = Boolean(warn.corruptBackupFile);
      textBox.appendChild(
        createEl("strong", {
          text: hasCorruptFile ? "S\xE9r\xFClt adatf\xE1jl helyre\xE1ll\xEDtva" : "Adatform\xE1tum-figyelmeztet\xE9s"
        })
      );
      textBox.appendChild(
        createEl("div", {
          className: "ep-small",
          text: hasCorruptFile ? `Az el\u0151z\u0151 adatf\xE1jl mentve lett ide: ${warn.corruptBackupFile} (${warn.reason}). Friss \xFCres \xE1llapot indult.` : warn.reason
        })
      );
      const dismissSlot = createEl("span");
      ctx.ui.mountButton(
        dismissSlot,
        {
          label: "Rendben",
          variant: "secondary",
          size: "sm",
          onClick: async () => {
            await runMutation("dismiss-recovery-warning", {});
          }
        },
        { signal }
      );
      banner.append(textBox, dismissSlot);
      root.appendChild(banner);
    }
    if (errorBanner) {
      const errEl = createEl("div", { className: "ep-banner ep-banner-error" });
      errEl.appendChild(createEl("span", { text: errorBanner }));
      const closeSlot = createEl("span");
      ctx.ui.mountButton(
        closeSlot,
        {
          label: "Bez\xE1r\xE1s",
          variant: "ghost",
          size: "xs",
          onClick: () => {
            errorBanner = null;
            render();
          }
        },
        { signal }
      );
      errEl.appendChild(closeSlot);
      root.appendChild(errEl);
    }
    if (infoBanner) {
      root.appendChild(createEl("div", { className: "ep-banner ep-banner-info", text: infoBanner }));
    }
    if (snapshot && snapshot.pendingProposals.length > 0) {
      const proposalsBox = createEl("section", { className: "ep-pending-proposals-bar" });
      const barHead = createEl("div", { className: "ep-pending-proposals-head" });
      barHead.appendChild(
        createEl("strong", {
          text: `F\xFCgg\u0151 AI halad\xE1s-javaslatok (${snapshot.pendingProposals.length})`
        })
      );
      barHead.appendChild(
        createEl("span", {
          className: "ep-muted ep-small",
          text: "A tervez\u0151 csak j\xF3v\xE1hagy\xE1sod ut\xE1n friss\xFCl."
        })
      );
      proposalsBox.appendChild(barHead);
      const listEl = createEl("div", { className: "ep-pending-proposals-list" });
      for (const prop of snapshot.pendingProposals.slice(0, 5)) {
        const isBusy = busyProposalIds.has(prop.id);
        const item = createEl("div", { className: "ep-pending-proposal-item" });
        const info = createEl("div", { className: "ep-pending-proposal-info" });
        info.appendChild(
          createEl("div", {
            className: "ep-small",
            text: `${prop.courseNameSnapshot} \xB7 ${prop.topicTitleSnapshot}: ${TOPIC_STATUS_META[prop.beforeStatus].label} (${prop.beforeConfidence}/10) \u2192 ${TOPIC_STATUS_META[prop.proposedStatus].label} (${prop.proposedConfidence}/10)`,
            title: `${formatConfidenceOption(prop.beforeConfidence)} \u2192 ${formatConfidenceOption(prop.proposedConfidence)}`
          })
        );
        info.appendChild(createEl("div", { className: "ep-muted ep-small", text: prop.reason }));
        item.appendChild(info);
        const itemActions = createEl("div", { className: "ep-action-group" });
        const okSlot = createEl("span");
        const noSlot = createEl("span");
        const chatSlot = createEl("span");
        itemActions.append(okSlot, noSlot, chatSlot);
        ctx.ui.mountButton(
          okSlot,
          {
            label: isBusy ? "..." : "J\xF3v\xE1hagy\xE1s",
            variant: "default",
            size: "xs",
            disabled: isBusy,
            onClick: () => handleQuickProposalAction(prop, "apply")
          },
          { signal }
        );
        ctx.ui.mountButton(
          noSlot,
          {
            label: "Elvet\xE9s",
            variant: "ghost",
            size: "xs",
            disabled: isBusy,
            onClick: () => handleQuickProposalAction(prop, "dismiss")
          },
          { signal }
        );
        ctx.ui.mountButton(
          chatSlot,
          {
            label: "Chat",
            variant: "outline",
            size: "xs",
            onClick: () => ctx.app.openSession(prop.chatId)
          },
          { signal }
        );
        item.appendChild(itemActions);
        listEl.appendChild(item);
      }
      proposalsBox.appendChild(listEl);
      root.appendChild(proposalsBox);
    }
    if (loading && !snapshot) {
      root.appendChild(createEl("div", { className: "ep-muted ep-loading", text: "Vizsgatervez\u0151 bet\xF6lt\xE9se..." }));
      container.appendChild(root);
      return;
    }
    if (!snapshot) {
      container.appendChild(root);
      return;
    }
    const visiblePathsCount = snapshot.smartDashboard.syncedPaths.filter((p) => !p.config.hidden).length;
    const totalContainers = snapshot.state.courses.length + visiblePathsCount;
    const tabs = createEl("nav", { className: "ep-tabs", attrs: { role: "tablist" } });
    const tabDefs = [
      { id: "today", label: "Ma" },
      { id: "roadmap", label: "\xDCtemterv" },
      { id: "courses", label: `Tant\xE1rgyak (${totalContainers})` }
    ];
    for (const tab of tabDefs) {
      const btn = createEl("button", {
        className: `ep-tab${activeTab === tab.id ? " ep-tab-active" : ""}`,
        text: tab.label,
        attrs: { type: "button", role: "tab", "aria-selected": String(activeTab === tab.id) }
      });
      btn.addEventListener(
        "click",
        () => {
          activeTab = tab.id;
          render();
        },
        { signal }
      );
      tabs.appendChild(btn);
    }
    root.appendChild(tabs);
    if (activeTab === "today") {
      root.appendChild(
        renderTodayView(ctx, snapshot, signal, {
          launchingKeys,
          onLaunchSmart: (t, k, key) => {
            void handleLaunchSmart(t, k, key);
          },
          onOpenNewCourse: () => openCourseDialog(null),
          onOpenCoursesTab: () => {
            activeTab = "courses";
            render();
          },
          onOpenCourseMock: (courseId) => handleOpenCourseMock(courseId),
          onOpenRoadmapStrategy: () => {
            activeTab = "roadmap";
            render();
            void handleGenerateStrategy();
          },
          onDismissStrategyTrigger: (key) => {
            void handleDismissTrigger(key);
          }
        })
      );
    } else if (activeTab === "roadmap") {
      root.appendChild(
        renderRoadmapView(
          ctx,
          snapshot,
          {
            selectedContainerId: roadmapSelectedId,
            whatIfMinutes,
            strategyPreview,
            generatingStrategy,
            applyingStrategy
          },
          signal,
          {
            launchingKeys,
            onSelectContainer: (cid) => {
              roadmapSelectedId = cid;
            },
            onChangeWhatIfMinutes: (mins) => {
              whatIfMinutes = mins;
            },
            onGenerateStrategy: () => {
              void handleGenerateStrategy();
            },
            onApplyStrategy: (prev) => {
              void handleApplyStrategy(prev);
            },
            onDismissPreview: () => {
              strategyPreview = null;
              render();
            },
            onResetOverlay: () => {
              void handleResetOverlay();
            },
            onLaunchSmart: (t, k, key) => {
              void handleLaunchSmart(t, k, key);
            },
            onOpenNewCourse: () => openCourseDialog(null)
          }
        )
      );
    } else {
      root.appendChild(renderCoursesTab(snapshot, signal));
    }
    container.appendChild(root);
    if (restoreSearchSelection) {
      const nextSearch = container.querySelector('input[data-ep-search="true"]');
      if (nextSearch) {
        nextSearch.focus();
        if (restoreSearchSelection.start !== null && restoreSearchSelection.end !== null) {
          nextSearch.setSelectionRange(restoreSearchSelection.start, restoreSearchSelection.end);
        }
      }
    }
  }
  const onMountAbort = () => {
    renderAbort?.abort();
    renderAbort = null;
    if (appEventDebounce) {
      clearTimeout(appEventDebounce);
      appEventDebounce = null;
    }
    if (infoTimer) {
      clearTimeout(infoTimer);
      infoTimer = null;
    }
  };
  mountSignal.addEventListener("abort", onMountAbort, { once: true });
  const unsubNotif = ctx.onNotification((event) => {
    if (event.topic === "state-changed") {
      void refreshState();
    } else if (event.topic === "momentum-updated" && isMomentumSnapshot(event.data)) {
      if (snapshot) {
        snapshot = { ...snapshot, momentum: event.data };
        if (activeTab === "today") {
          render();
        }
      }
    }
  });
  const unsubResync = ctx.onResync(() => {
    void refreshState();
  });
  const unsubApp = ctx.onAppEvent((event) => {
    if (event.type === "turn-started" || event.type === "turn-settled" || event.type === "record-changed" || event.type === "chats-changed" || event.type === "activity-changed") {
      if (appEventDebounce) clearTimeout(appEventDebounce);
      appEventDebounce = setTimeout(() => {
        appEventDebounce = null;
        void refreshState();
      }, 200);
    }
  });
  render();
  void refreshState();
  return () => {
    mountSignal.removeEventListener("abort", onMountAbort);
    onMountAbort();
    unsubNotif();
    unsubResync();
    unsubApp();
    container.replaceChildren();
  };
}

// src/main.ts
function activate(ctx) {
  const unregisterView = ctx.registerView({
    id: "planner",
    name: "Vizsgatervez\u0151",
    mount: (container, signal) => mountPlannerView(ctx, container, signal)
  });
  const unregisterAction = ctx.registerAction({
    id: "open-planner",
    name: "Vizsgatervez\u0151",
    icon: STATIC_CALENDAR_SVG,
    run: () => {
      ctx.app.openView("planner");
    }
  });
  const unregisterPlacement = ctx.placeAction({
    id: "exam-planner-sidebar",
    actionId: "open-planner",
    location: "sidebar"
  });
  const momentumController = registerMomentumTopBar(ctx);
  const unregisterToolRenderers = registerExamPlannerToolRenderers(ctx);
  const unregisterSettings = registerExamPlannerSettings(ctx);
  return () => {
    unregisterSettings();
    unregisterToolRenderers();
    momentumController.dispose();
    unregisterPlacement();
    unregisterAction();
    unregisterView();
  };
}
export {
  activate
};
