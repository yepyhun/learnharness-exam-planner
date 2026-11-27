"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/backend.ts
var backend_exports = {};
__export(backend_exports, {
  activate: () => activate
});
module.exports = __toCommonJS(backend_exports);
var import_node_crypto2 = require("node:crypto");

// src/types.ts
var TOPIC_STATUSES = [
  "not_started",
  "in_progress",
  "understood",
  "needs_review"
];
var CONFIDENCE_LEVELS = [1, 2, 3, 4, 5];
var MAX_COURSES = 100;
var MAX_TOPICS = 5e3;
var MAX_BACKUP_BYTES = 2 * 1024 * 1024;
var MAX_COURSE_NAME_LEN = 120;
var MAX_TOPIC_TITLE_LEN = 300;
var MAX_TOPIC_NOTES_LEN = 5e3;
var MAX_BUFFER_DAYS = 365;
var MAX_DAILY_TARGET = 100;
var DEFAULT_BUFFER_DAYS = 3;
var DEFAULT_DAILY_TARGET = 3;
var BACKUP_FORMAT = "learnharness-exam-planner-backup";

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
function resolveTodayIso(clientTodayIso, now = /* @__PURE__ */ new Date()) {
  if (clientTodayIso === void 0 || clientTodayIso === null || clientTodayIso === "") {
    return localTodayIso(now);
  }
  if (!isValidCalendarDate(clientTodayIso)) {
    throw new Error("\xC9rv\xE9nytelen todayIso d\xE1tumform\xE1tum (val\xF3s YYYY-MM-DD sz\xFCks\xE9ges).");
  }
  return clientTodayIso;
}
function calculateCourseMetrics(course, courseTopics, todayIso) {
  const daysUntilExam = diffCalendarDays(todayIso, course.examDate);
  const totalTopics = courseTopics.length;
  let understoodTopics = 0;
  let inProgressTopics = 0;
  let needsReviewTopics = 0;
  let notStartedTopics = 0;
  let confidenceSum = 0;
  for (const topic of courseTopics) {
    confidenceSum += topic.confidence;
    switch (topic.status) {
      case "understood":
        understoodTopics += 1;
        break;
      case "in_progress":
        inProgressTopics += 1;
        break;
      case "needs_review":
        needsReviewTopics += 1;
        break;
      case "not_started":
        notStartedTopics += 1;
        break;
    }
  }
  const remainingTopics = totalTopics - understoodTopics;
  const progressPct = totalTopics === 0 ? 0 : Math.round(understoodTopics / totalTopics * 100);
  const averageConfidence = totalTopics === 0 ? 0 : Math.round(confidenceSum / totalTopics * 10) / 10;
  let paceStatus;
  let dailyQuota;
  let inBufferWindow;
  let effectiveStudyDays;
  if (totalTopics === 0) {
    paceStatus = "empty";
    dailyQuota = 0;
    inBufferWindow = false;
    effectiveStudyDays = Math.max(0, daysUntilExam - course.bufferDays);
  } else if (remainingTopics === 0) {
    paceStatus = "done";
    dailyQuota = 0;
    inBufferWindow = false;
    effectiveStudyDays = Math.max(0, daysUntilExam - course.bufferDays);
  } else if (daysUntilExam < 0) {
    paceStatus = "expired";
    effectiveStudyDays = 0;
    dailyQuota = remainingTopics;
    inBufferWindow = false;
  } else if (daysUntilExam === 0) {
    paceStatus = "urgent";
    effectiveStudyDays = 0;
    dailyQuota = remainingTopics;
    inBufferWindow = true;
  } else {
    const studyRaw = daysUntilExam - course.bufferDays;
    inBufferWindow = studyRaw <= 0;
    effectiveStudyDays = studyRaw > 0 ? studyRaw : daysUntilExam;
    dailyQuota = Math.ceil(remainingTopics / effectiveStudyDays);
    if (inBufferWindow || dailyQuota > course.dailyTarget * 1.5) {
      paceStatus = "urgent";
    } else if (dailyQuota > course.dailyTarget) {
      paceStatus = "behind";
    } else {
      paceStatus = "on_track";
    }
  }
  return {
    courseId: course.id,
    totalTopics,
    understoodTopics,
    inProgressTopics,
    needsReviewTopics,
    notStartedTopics,
    remainingTopics,
    progressPct,
    daysUntilExam,
    effectiveStudyDays,
    dailyQuota,
    inBufferWindow,
    paceStatus,
    averageConfidence
  };
}
var PACE_PRIORITY = {
  urgent: 0,
  behind: 1,
  on_track: 2,
  expired: 3,
  done: 4,
  empty: 5
};
var TOPIC_PRIORITY = {
  needs_review: 0,
  in_progress: 1,
  not_started: 2,
  understood: 3
};
function buildTodayFocus(courses, topics, metricsByCourse) {
  const topicsByCourse = /* @__PURE__ */ new Map();
  for (const topic of topics) {
    let list = topicsByCourse.get(topic.courseId);
    if (!list) {
      list = [];
      topicsByCourse.set(topic.courseId, list);
    }
    list.push(topic);
  }
  const activeCourses = courses.map((course) => ({ course, metrics: metricsByCourse[course.id] })).filter(
    (entry) => entry.metrics !== void 0 && entry.metrics.remainingTopics > 0 && entry.metrics.daysUntilExam >= 0
  ).sort((a, b) => {
    const paceDiff = PACE_PRIORITY[a.metrics.paceStatus] - PACE_PRIORITY[b.metrics.paceStatus];
    if (paceDiff !== 0) return paceDiff;
    const daysDiff = a.metrics.daysUntilExam - b.metrics.daysUntilExam;
    if (daysDiff !== 0) return daysDiff;
    return a.course.name.localeCompare(b.course.name, "hu");
  });
  const focus = [];
  for (const { course, metrics } of activeCourses) {
    const remaining = (topicsByCourse.get(course.id) ?? []).filter((t) => t.status !== "understood").sort((a, b) => {
      const statusDiff = TOPIC_PRIORITY[a.status] - TOPIC_PRIORITY[b.status];
      if (statusDiff !== 0) return statusDiff;
      if (a.status === "needs_review" || a.status === "in_progress") {
        const confDiff = a.confidence - b.confidence;
        if (confDiff !== 0) return confDiff;
      }
      return a.order - b.order;
    });
    const quota = Math.max(0, metrics.dailyQuota);
    for (const topic of remaining.slice(0, quota)) {
      focus.push({
        courseId: course.id,
        courseName: course.name,
        courseColor: course.color,
        examDate: course.examDate,
        daysUntilExam: metrics.daysUntilExam,
        paceStatus: metrics.paceStatus,
        topic
      });
    }
  }
  return focus;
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

// src/store.ts
var import_node_crypto = require("node:crypto");
var fs = __toESM(require("node:fs"), 1);
var path = __toESM(require("node:path"), 1);
var STATE_FILENAME = "exam-planner.json";
var BACKUP_FILENAME = "exam-planner.json.bak";
var HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
var FORBIDDEN_KEYS = /* @__PURE__ */ new Set(["__proto__", "constructor", "prototype"]);
var RETRYABLE_RENAME_CODES = /* @__PURE__ */ new Set(["EPERM", "EBUSY", "EACCES"]);
var MAX_JSON_DEPTH = 32;
function sleepSync(delayMs) {
  if (delayMs <= 0) return;
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, delayMs);
  } catch {
    const deadline = Date.now() + delayMs;
    while (Date.now() < deadline) {
    }
  }
}
function renameWithRetrySync(fromPath, toPath, options = {}) {
  const maxRetries = options.maxRetries ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 15;
  const renameFn = options.renameFn ?? fs.renameSync;
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameFn(fromPath, toPath);
      return;
    } catch (error) {
      const code = error?.code;
      if (code && RETRYABLE_RENAME_CODES.has(code) && attempt < maxRetries) {
        sleepSync(baseDelayMs * Math.pow(2, attempt));
        continue;
      }
      throw error;
    }
  }
}
function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function assertNoForbiddenKeys(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error("T\xFAl m\xE9lyen be\xE1gyazott JSON adatstrukt\xFAra.");
  }
  if (Array.isArray(value)) {
    for (const item of value) assertNoForbiddenKeys(item, depth + 1);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Tiltott JSON kulcs \xE9szlelve: "${key}".`);
      }
      assertNoForbiddenKeys(value[key], depth + 1);
    }
  }
}
function validateHexColor(color) {
  if (typeof color !== "string" || !HEX_COLOR_RE.test(color)) {
    throw new Error("\xC9rv\xE9nytelen hex sz\xEDnk\xF3d (elv\xE1rt form\xE1tum: #rrggbb).");
  }
  return color.toLowerCase();
}
function validateCourseName(name) {
  if (typeof name !== "string") throw new Error("A tant\xE1rgy neve sz\xF6veg kell legyen.");
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_COURSE_NAME_LEN) {
    throw new Error(`A tant\xE1rgy neve 1 \xE9s ${MAX_COURSE_NAME_LEN} karakter k\xF6z\xF6tt legyen.`);
  }
  return trimmed;
}
function validateBufferDays(value) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_BUFFER_DAYS) {
    throw new Error(`Az ism\xE9tl\xE9si puffer napok sz\xE1ma 0 \xE9s ${MAX_BUFFER_DAYS} k\xF6z\xF6tti eg\xE9sz sz\xE1m legyen.`);
  }
  return value;
}
function validateDailyTarget(value) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_DAILY_TARGET) {
    throw new Error(`A napi t\xE9telc\xE9l 1 \xE9s ${MAX_DAILY_TARGET} k\xF6z\xF6tti eg\xE9sz sz\xE1m legyen.`);
  }
  return value;
}
function validateTopicTitle(title) {
  if (typeof title !== "string") throw new Error("A t\xE9tel c\xEDme sz\xF6veg kell legyen.");
  const trimmed = title.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_TOPIC_TITLE_LEN) {
    throw new Error(`A t\xE9tel c\xEDme 1 \xE9s ${MAX_TOPIC_TITLE_LEN} karakter k\xF6z\xF6tt legyen.`);
  }
  return trimmed;
}
function validateTopicStatus(status) {
  if (typeof status !== "string" || !TOPIC_STATUSES.includes(status)) {
    throw new Error("\xC9rv\xE9nytelen t\xE9tel st\xE1tusz.");
  }
  return status;
}
function validateConfidence(confidence) {
  if (typeof confidence !== "number" || !CONFIDENCE_LEVELS.includes(confidence)) {
    throw new Error("A magabiztoss\xE1g 1 \xE9s 5 k\xF6z\xF6tti eg\xE9sz sz\xE1m legyen.");
  }
  return confidence;
}
function validateTopicNotes(notes) {
  if (typeof notes !== "string") throw new Error("A jegyzet sz\xF6veg kell legyen.");
  if (notes.length > MAX_TOPIC_NOTES_LEN) {
    throw new Error(`A jegyzet legfeljebb ${MAX_TOPIC_NOTES_LEN} karakter lehet.`);
  }
  return notes;
}
function validateIdArray(value, fieldName) {
  if (!Array.isArray(value)) throw new Error(`A(z) ${fieldName} mez\u0151 t\xF6mb kell legyen.`);
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim() || item.length > 200) {
      throw new Error(`\xC9rv\xE9nytelen azonos\xEDt\xF3 a(z) ${fieldName} list\xE1ban.`);
    }
    const trimmed = item.trim();
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}
function validateNonEmptyId(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > 128) {
    throw new Error(`\xC9rv\xE9nytelen ${label} azonos\xEDt\xF3.`);
  }
  return value.trim();
}
function validateIsoTimestamp(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > 64) {
    throw new Error(`\xC9rv\xE9nytelen ${label} id\u0151b\xE9lyeg.`);
  }
  return value;
}
function validateCourseRecord(raw) {
  if (!isPlainObject(raw)) throw new Error("A tant\xE1rgy rekord objektum kell legyen.");
  const id = validateNonEmptyId(raw.id, "tant\xE1rgy");
  const name = validateCourseName(raw.name);
  const color = validateHexColor(raw.color);
  if (!isValidCalendarDate(raw.examDate)) {
    throw new Error("\xC9rv\xE9nytelen examDate d\xE1tum (val\xF3s YYYY-MM-DD sz\xFCks\xE9ges).");
  }
  const bufferDays = validateBufferDays(raw.bufferDays);
  const dailyTarget = validateDailyTarget(raw.dailyTarget);
  const createdAt = validateIsoTimestamp(raw.createdAt, "createdAt");
  const updatedAt = validateIsoTimestamp(raw.updatedAt, "updatedAt");
  return { id, name, color, examDate: raw.examDate, bufferDays, dailyTarget, createdAt, updatedAt };
}
function validateTopicRecord(raw) {
  if (!isPlainObject(raw)) throw new Error("A t\xE9tel rekord objektum kell legyen.");
  const id = validateNonEmptyId(raw.id, "t\xE9tel");
  const courseId = validateNonEmptyId(raw.courseId, "courseId");
  if (typeof raw.order !== "number" || !Number.isInteger(raw.order) || raw.order < 0) {
    throw new Error("A t\xE9tel sorrendje nemnegat\xEDv eg\xE9sz sz\xE1m legyen.");
  }
  const title = validateTopicTitle(raw.title);
  const status = validateTopicStatus(raw.status);
  const confidence = validateConfidence(raw.confidence);
  const notes = validateTopicNotes(raw.notes);
  let lastReviewedAt;
  if (raw.lastReviewedAt === null) {
    lastReviewedAt = null;
  } else if (isValidCalendarDate(raw.lastReviewedAt)) {
    lastReviewedAt = raw.lastReviewedAt;
  } else {
    throw new Error("\xC9rv\xE9nytelen lastReviewedAt d\xE1tum (null vagy val\xF3s YYYY-MM-DD sz\xFCks\xE9ges).");
  }
  const linkedSessionIds = validateIdArray(raw.linkedSessionIds, "linkedSessionIds");
  const linkedNodeIds = validateIdArray(raw.linkedNodeIds, "linkedNodeIds");
  const createdAt = validateIsoTimestamp(raw.createdAt, "createdAt");
  const updatedAt = validateIsoTimestamp(raw.updatedAt, "updatedAt");
  return {
    id,
    courseId,
    order: raw.order,
    title,
    status,
    confidence,
    notes,
    lastReviewedAt,
    linkedSessionIds,
    linkedNodeIds,
    createdAt,
    updatedAt
  };
}
function validateCoursesAndTopics(rawCourses, rawTopics) {
  if (!Array.isArray(rawCourses)) throw new Error("A courses mez\u0151 t\xF6mb kell legyen.");
  if (!Array.isArray(rawTopics)) throw new Error("A topics mez\u0151 t\xF6mb kell legyen.");
  if (rawCourses.length > MAX_COURSES) {
    throw new Error(`T\xFAl sok tant\xE1rgy: legfeljebb ${MAX_COURSES} enged\xE9lyezett.`);
  }
  if (rawTopics.length > MAX_TOPICS) {
    throw new Error(`T\xFAl sok t\xE9tel: legfeljebb ${MAX_TOPICS} enged\xE9lyezett.`);
  }
  const courseIds = /* @__PURE__ */ new Set();
  const courses = [];
  for (const item of rawCourses) {
    const course = validateCourseRecord(item);
    if (courseIds.has(course.id)) {
      throw new Error(`Duplik\xE1lt tant\xE1rgy azonos\xEDt\xF3: "${course.id}".`);
    }
    courseIds.add(course.id);
    courses.push(course);
  }
  const topicIds = /* @__PURE__ */ new Set();
  const topics = [];
  for (const item of rawTopics) {
    const topic = validateTopicRecord(item);
    if (topicIds.has(topic.id)) {
      throw new Error(`Duplik\xE1lt t\xE9tel azonos\xEDt\xF3: "${topic.id}".`);
    }
    if (!courseIds.has(topic.courseId)) {
      throw new Error(`\xC1rva t\xE9tel courseId hivatkoz\xE1s: "${topic.courseId}" (t\xE9tel: "${topic.id}").`);
    }
    topicIds.add(topic.id);
    topics.push(topic);
  }
  return { courses, topics };
}
function validateStateRecords(raw) {
  if (!isPlainObject(raw)) throw new Error("Az \xE1llapotf\xE1jl gy\xF6kere objektum kell legyen.");
  if (raw.version !== 1) throw new Error(`Nem t\xE1mogatott \xE1llapotverzi\xF3: ${String(raw.version)}.`);
  if (typeof raw.revision !== "number" || !Number.isInteger(raw.revision) || raw.revision < 0) {
    throw new Error("\xC9rv\xE9nytelen revision sz\xE1ml\xE1l\xF3.");
  }
  const { courses, topics } = validateCoursesAndTopics(raw.courses, raw.topics);
  return {
    version: 1,
    revision: raw.revision,
    courses,
    topics
  };
}
function validateBackupPayload(rawJson) {
  if (typeof rawJson !== "string") {
    throw new Error("A backup bemenet JSON sz\xF6veg kell legyen.");
  }
  if (Buffer.byteLength(rawJson, "utf8") > MAX_BACKUP_BYTES) {
    throw new Error("A backup f\xE1jl meghaladja a 2 MiB m\xE9retkorl\xE1tot.");
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("A backup nem \xE9rv\xE9nyes JSON form\xE1tum\xFA.");
  }
  assertNoForbiddenKeys(parsed);
  if (!isPlainObject(parsed)) {
    throw new Error("A backup gy\xF6kere egyszer\u0171 JSON objektum kell legyen.");
  }
  if (parsed.format !== BACKUP_FORMAT) {
    throw new Error(`Ismeretlen backup form\xE1tum (elv\xE1rt: "${BACKUP_FORMAT}").`);
  }
  if (parsed.version !== 1) {
    throw new Error(`Nem t\xE1mogatott backup verzi\xF3: ${String(parsed.version)}.`);
  }
  const exportedAt = validateIsoTimestamp(parsed.exportedAt, "exportedAt");
  const { courses, topics } = validateCoursesAndTopics(parsed.courses, parsed.topics);
  return {
    format: BACKUP_FORMAT,
    version: 1,
    exportedAt,
    courses,
    topics
  };
}
function createEmptyState() {
  return {
    version: 1,
    revision: 0,
    courses: [],
    topics: []
  };
}
function assertNotSymlinkDirectory(dirPath) {
  const stat = fs.lstatSync(dirPath, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Symlink vagy nem-k\xF6nyvt\xE1r adatk\xF6nyvt\xE1r elutas\xEDtva: ${dirPath}`);
  }
}
function assertSafeChildFile(rootDir, filePath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedFile = path.resolve(filePath);
  const rel = path.relative(resolvedRoot, resolvedFile);
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    throw new Error(`K\xF6nyvt\xE1ron k\xEDv\xFCli f\xE1jlel\xE9r\xE9s elutas\xEDtva: ${filePath}`);
  }
  assertNotSymlinkDirectory(resolvedRoot);
  const stat = fs.lstatSync(resolvedFile, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Symlink vagy nem-f\xE1jl \xE1llapot\xFAtvonal elutas\xEDtva: ${filePath}`);
  }
}
function writeFileAtomicSync(dataDirectory, targetPath, serialized) {
  assertSafeChildFile(dataDirectory, targetPath);
  const tmpPath = path.join(dataDirectory, `.exam-planner.${(0, import_node_crypto.randomUUID)()}.tmp`);
  assertSafeChildFile(dataDirectory, tmpPath);
  let fd = null;
  let renamed = false;
  try {
    fd = fs.openSync(tmpPath, "wx", 384);
    fs.writeFileSync(fd, serialized, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    renameWithRetrySync(tmpPath, targetPath);
    renamed = true;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
      }
    }
    if (!renamed) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
      }
    }
  }
}
var ExamPlannerStore = class {
  dataDirectory;
  statePath;
  backupPath;
  constructor(dataDirectory) {
    this.dataDirectory = path.resolve(dataDirectory);
    this.statePath = path.join(this.dataDirectory, STATE_FILENAME);
    this.backupPath = path.join(this.dataDirectory, BACKUP_FILENAME);
  }
  load() {
    assertNotSymlinkDirectory(this.dataDirectory);
    assertSafeChildFile(this.dataDirectory, this.statePath);
    const stat = fs.lstatSync(this.statePath, { throwIfNoEntry: false });
    if (!stat) {
      return { state: createEmptyState(), recoveryWarning: null };
    }
    const rawText = fs.readFileSync(this.statePath, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      return this.recoverCorruptFile(
        error instanceof Error ? `Hib\xE1s JSON: ${error.message}` : "Hib\xE1s JSON szintaxis."
      );
    }
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rawVersion = parsed.version;
      if (typeof rawVersion === "number" && rawVersion > 1) {
        throw new Error(
          `Az adatf\xE1jl \xFAjabb verzi\xF3j\xFA (version: ${String(rawVersion)}), mint amit ez a plugin t\xE1mogat (v1). Friss\xEDtsd a plugint; az adatf\xE1jl \xE9rintetlen maradt.`
        );
      }
    }
    try {
      assertNoForbiddenKeys(parsed);
      const state = validateStateRecords(parsed);
      return { state, recoveryWarning: null };
    } catch (error) {
      return this.recoverCorruptFile(
        error instanceof Error ? error.message : "\xC9rv\xE9nytelen v1 adatstrukt\xFAra."
      );
    }
  }
  tryLoadLastKnownGoodBackup() {
    assertSafeChildFile(this.dataDirectory, this.backupPath);
    const bakStat = fs.lstatSync(this.backupPath, { throwIfNoEntry: false });
    if (!bakStat) return null;
    const rawBak = fs.readFileSync(this.backupPath, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(rawBak);
    } catch {
      return null;
    }
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rawVersion = parsed.version;
      if (typeof rawVersion === "number" && rawVersion > 1) {
        throw new Error(
          `A biztons\xE1gi .bak f\xE1jl \xFAjabb verzi\xF3j\xFA (version: ${String(rawVersion)}), mint amit ez a plugin t\xE1mogat (v1).`
        );
      }
    }
    try {
      assertNoForbiddenKeys(parsed);
      return validateStateRecords(parsed);
    } catch {
      return null;
    }
  }
  recoverCorruptFile(reason) {
    const timestamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const shortId = (0, import_node_crypto.randomUUID)().slice(0, 8);
    const backupName = `exam-planner.corrupt-${timestamp}-${shortId}.json`;
    const corruptPath = path.join(this.dataDirectory, backupName);
    assertSafeChildFile(this.dataDirectory, this.statePath);
    assertSafeChildFile(this.dataDirectory, corruptPath);
    renameWithRetrySync(this.statePath, corruptPath);
    const restoredFromBak = this.tryLoadLastKnownGoodBackup();
    if (restoredFromBak) {
      this.save(restoredFromBak);
      return {
        state: restoredFromBak,
        recoveryWarning: {
          corruptBackupFile: backupName,
          reason: `${reason} (Vissza\xE1ll\xEDtva a biztons\xE1gi .bak m\xE1solatb\xF3l.)`,
          recoveredAt: (/* @__PURE__ */ new Date()).toISOString()
        }
      };
    }
    const fresh = createEmptyState();
    this.save(fresh);
    return {
      state: fresh,
      recoveryWarning: {
        corruptBackupFile: backupName,
        reason,
        recoveredAt: (/* @__PURE__ */ new Date()).toISOString()
      }
    };
  }
  save(state) {
    const validated = validateStateRecords(state);
    assertNotSymlinkDirectory(this.dataDirectory);
    fs.mkdirSync(this.dataDirectory, { recursive: true });
    assertNotSymlinkDirectory(this.dataDirectory);
    assertSafeChildFile(this.dataDirectory, this.statePath);
    assertSafeChildFile(this.dataDirectory, this.backupPath);
    const serialized = JSON.stringify(validated, null, "	") + "\n";
    const existingStat = fs.lstatSync(this.statePath, { throwIfNoEntry: false });
    if (existingStat) {
      try {
        const prevRaw = fs.readFileSync(this.statePath, "utf8");
        const prevParsed = JSON.parse(prevRaw);
        assertNoForbiddenKeys(prevParsed);
        validateStateRecords(prevParsed);
        writeFileAtomicSync(this.dataDirectory, this.backupPath, prevRaw);
      } catch {
      }
    }
    writeFileAtomicSync(this.dataDirectory, this.statePath, serialized);
    writeFileAtomicSync(this.dataDirectory, this.backupPath, serialized);
  }
};

// src/backend.ts
function asInputObject(input) {
  if (input === void 0 || input === null) return {};
  assertNoForbiddenKeys(input);
  if (!isPlainObject(input)) {
    throw new Error("A m\u0171velet bemenete JSON objektum kell legyen.");
  }
  return input;
}
function buildSnapshot(ctx, state, recoveryWarning, todayIso) {
  const sessions = ctx.learning.listSessions();
  const graph = ctx.learning.graph();
  const propositions = Array.isArray(graph.propositions) ? graph.propositions : [];
  const propositionMap = /* @__PURE__ */ new Map();
  for (const prop of propositions) {
    propositionMap.set(prop.id, prop);
  }
  const sessionMap = /* @__PURE__ */ new Map();
  for (const session of sessions) {
    sessionMap.set(session.id, session);
  }
  const propIdsByChatId = /* @__PURE__ */ new Map();
  const addChatProp = (chatId, propId) => {
    if (!propositionMap.has(propId)) return;
    let set = propIdsByChatId.get(chatId);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      propIdsByChatId.set(chatId, set);
    }
    set.add(propId);
  };
  for (const prop of propositions) {
    if (Array.isArray(prop.provenance)) {
      for (const point of prop.provenance) {
        if (typeof point.chatId === "string" && point.chatId) {
          addChatProp(point.chatId, prop.id);
        }
      }
    }
  }
  if (graph.nodeSessions && typeof graph.nodeSessions === "object") {
    for (const [nodeId, chatIds] of Object.entries(graph.nodeSessions)) {
      if (!propositionMap.has(nodeId) || !Array.isArray(chatIds)) continue;
      for (const chatId of chatIds) {
        if (typeof chatId === "string" && chatId) {
          addChatProp(chatId, nodeId);
        }
      }
    }
  }
  const metricsByCourse = {};
  for (const course of state.courses) {
    const courseTopics = state.topics.filter((t) => t.courseId === course.id);
    metricsByCourse[course.id] = calculateCourseMetrics(course, courseTopics, todayIso);
  }
  const todayFocus = buildTodayFocus(state.courses, state.topics, metricsByCourse);
  const enrichmentsByTopic = {};
  for (const topic of state.topics) {
    const resolvedSessions = topic.linkedSessionIds.map((id) => {
      const found = sessionMap.get(id);
      if (!found) {
        return { id, title: null, kind: null, updatedAt: null, missing: true };
      }
      return {
        id: found.id,
        title: found.title,
        kind: found.kind,
        updatedAt: found.updatedAt,
        missing: false
      };
    });
    const resolvedNodes = topic.linkedNodeIds.map((id) => {
      const found = propositionMap.get(id);
      if (!found) {
        return { id, name: null, statement: null, missing: true };
      }
      return {
        id: found.id,
        name: found.name,
        statement: found.statement,
        missing: false
      };
    });
    const derivedSet = /* @__PURE__ */ new Set();
    for (const sessionId of topic.linkedSessionIds) {
      const derivedForChat = propIdsByChatId.get(sessionId);
      if (!derivedForChat) continue;
      for (const propId of derivedForChat) {
        derivedSet.add(propId);
      }
    }
    const derivedNodeIds = [...derivedSet];
    const resolvedDerivedNodes = derivedNodeIds.map((id) => {
      const found = propositionMap.get(id);
      return {
        id: found.id,
        name: found.name,
        statement: found.statement,
        missing: false
      };
    });
    enrichmentsByTopic[topic.id] = {
      topicId: topic.id,
      resolvedSessions,
      resolvedNodes,
      derivedNodeIds,
      resolvedDerivedNodes
    };
  }
  const availableSessions = sessions.map((s) => ({
    id: s.id,
    title: s.title,
    kind: s.kind,
    updatedAt: s.updatedAt
  })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const availableNodes = propositions.map((p) => ({
    id: p.id,
    name: p.name,
    statement: p.statement
  })).sort((a, b) => a.name.localeCompare(b.name, "hu"));
  return {
    todayIso,
    state,
    metricsByCourse,
    todayFocus,
    enrichmentsByTopic,
    availableSessions,
    availableNodes,
    recoveryWarning
  };
}
function activate(ctx) {
  const store = new ExamPlannerStore(ctx.dataDirectory);
  const loaded = store.load();
  let state = loaded.state;
  let recoveryWarning = loaded.recoveryWarning;
  let queue = Promise.resolve();
  function enqueue(task) {
    const next = queue.then(async () => {
      if (ctx.signal.aborted) {
        throw new Error("A plugin deaktiv\xE1lva lett, a m\u0171velet megszak\xEDtva.");
      }
      return await task();
    });
    queue = next.then(
      () => void 0,
      () => void 0
    );
    return next;
  }
  function commit(nextState) {
    if (ctx.signal.aborted) {
      throw new Error("A plugin deaktiv\xE1lva lett, a ment\xE9s megszak\xEDtva.");
    }
    store.save(nextState);
    state = nextState;
    ctx.events.emit("state-changed", { revision: state.revision });
  }
  const unregisters = [];
  unregisters.push(
    ctx.handle("get-state", (rawInput) => {
      const input = asInputObject(rawInput);
      const todayIso = resolveTodayIso(input.todayIso);
      return buildSnapshot(ctx, state, recoveryWarning, todayIso);
    })
  );
  unregisters.push(
    ctx.handle(
      "save-course",
      (rawInput) => enqueue(() => {
        const input = asInputObject(rawInput);
        const todayIso = resolveTodayIso(input.todayIso);
        const name = validateCourseName(input.name);
        const color = validateHexColor(input.color);
        if (!isValidCalendarDate(input.examDate)) {
          throw new Error("\xC9rv\xE9nytelen vizsgad\xE1tum (val\xF3s YYYY-MM-DD sz\xFCks\xE9ges).");
        }
        const bufferDays = input.bufferDays === void 0 ? DEFAULT_BUFFER_DAYS : validateBufferDays(input.bufferDays);
        const dailyTarget = input.dailyTarget === void 0 ? DEFAULT_DAILY_TARGET : validateDailyTarget(input.dailyTarget);
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const existingId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;
        let nextCourses;
        if (existingId) {
          const idx = state.courses.findIndex((c) => c.id === existingId);
          if (idx === -1) {
            throw new Error(`Nem tal\xE1lhat\xF3 tant\xE1rgy: "${existingId}".`);
          }
          const prev = state.courses[idx];
          const updated = {
            ...prev,
            name,
            color,
            examDate: input.examDate,
            bufferDays,
            dailyTarget,
            updatedAt: nowIso
          };
          nextCourses = [...state.courses];
          nextCourses[idx] = updated;
        } else {
          if (state.courses.length >= MAX_COURSES) {
            throw new Error(`El\xE9rted a maxim\xE1lis tant\xE1rgysz\xE1mot (${MAX_COURSES}).`);
          }
          const created = {
            id: `course_${(0, import_node_crypto2.randomUUID)()}`,
            name,
            color,
            examDate: input.examDate,
            bufferDays,
            dailyTarget,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          nextCourses = [...state.courses, created];
        }
        const nextState = {
          version: 1,
          revision: state.revision + 1,
          courses: nextCourses,
          topics: state.topics
        };
        commit(nextState);
        return buildSnapshot(ctx, state, recoveryWarning, todayIso);
      })
    )
  );
  unregisters.push(
    ctx.handle(
      "delete-course",
      (rawInput) => enqueue(() => {
        const input = asInputObject(rawInput);
        const todayIso = resolveTodayIso(input.todayIso);
        if (typeof input.id !== "string" || !input.id.trim()) {
          throw new Error("Hi\xE1nyz\xF3 tant\xE1rgy azonos\xEDt\xF3.");
        }
        const id = input.id.trim();
        if (!state.courses.some((c) => c.id === id)) {
          throw new Error(`Nem tal\xE1lhat\xF3 tant\xE1rgy: "${id}".`);
        }
        const nextState = {
          version: 1,
          revision: state.revision + 1,
          courses: state.courses.filter((c) => c.id !== id),
          topics: state.topics.filter((t) => t.courseId !== id)
        };
        commit(nextState);
        return buildSnapshot(ctx, state, recoveryWarning, todayIso);
      })
    )
  );
  unregisters.push(
    ctx.handle(
      "save-topic",
      (rawInput) => enqueue(() => {
        const input = asInputObject(rawInput);
        const todayIso = resolveTodayIso(input.todayIso);
        if (typeof input.courseId !== "string" || !input.courseId.trim()) {
          throw new Error("Hi\xE1nyz\xF3 courseId.");
        }
        const courseId = input.courseId.trim();
        if (!state.courses.some((c) => c.id === courseId)) {
          throw new Error(`Nem l\xE9tez\u0151 tant\xE1rgy hivatkoz\xE1s: "${courseId}".`);
        }
        const title = validateTopicTitle(input.title);
        const existingId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        let nextTopics;
        if (existingId) {
          const idx = state.topics.findIndex((t) => t.id === existingId);
          if (idx === -1) {
            throw new Error(`Nem tal\xE1lhat\xF3 t\xE9tel: "${existingId}".`);
          }
          const prev = state.topics[idx];
          const status = input.status === void 0 ? prev.status : validateTopicStatus(input.status);
          const confidence = input.confidence === void 0 ? prev.confidence : validateConfidence(input.confidence);
          const notes = input.notes === void 0 ? prev.notes : validateTopicNotes(input.notes);
          const order = input.order === void 0 ? prev.order : (() => {
            if (typeof input.order !== "number" || !Number.isInteger(input.order) || input.order < 0) {
              throw new Error("A t\xE9tel sorrendje nemnegat\xEDv eg\xE9sz sz\xE1m legyen.");
            }
            return input.order;
          })();
          let lastReviewedAt = prev.lastReviewedAt;
          if (input.lastReviewedAt !== void 0) {
            if (input.lastReviewedAt === null || input.lastReviewedAt === "") {
              lastReviewedAt = null;
            } else if (isValidCalendarDate(input.lastReviewedAt)) {
              lastReviewedAt = input.lastReviewedAt;
            } else {
              throw new Error("\xC9rv\xE9nytelen lastReviewedAt d\xE1tum.");
            }
          } else if (status !== prev.status && status !== "not_started") {
            lastReviewedAt = todayIso;
          }
          const linkedSessionIds = input.linkedSessionIds === void 0 ? prev.linkedSessionIds : validateIdArray(input.linkedSessionIds, "linkedSessionIds");
          const linkedNodeIds = input.linkedNodeIds === void 0 ? prev.linkedNodeIds : validateIdArray(input.linkedNodeIds, "linkedNodeIds");
          const updated = {
            ...prev,
            courseId,
            order,
            title,
            status,
            confidence,
            notes,
            lastReviewedAt,
            linkedSessionIds,
            linkedNodeIds,
            updatedAt: nowIso
          };
          nextTopics = [...state.topics];
          nextTopics[idx] = updated;
        } else {
          if (state.topics.length >= MAX_TOPICS) {
            throw new Error(`El\xE9rted a maxim\xE1lis t\xE9telsz\xE1mot (${MAX_TOPICS}).`);
          }
          const courseTopics = state.topics.filter((t) => t.courseId === courseId);
          const maxOrder = courseTopics.reduce((acc, t) => Math.max(acc, t.order), -1);
          const order = input.order === void 0 ? maxOrder + 1 : (() => {
            if (typeof input.order !== "number" || !Number.isInteger(input.order) || input.order < 0) {
              throw new Error("A t\xE9tel sorrendje nemnegat\xEDv eg\xE9sz sz\xE1m legyen.");
            }
            return input.order;
          })();
          const status = input.status === void 0 ? "not_started" : validateTopicStatus(input.status);
          const confidence = input.confidence === void 0 ? 1 : validateConfidence(input.confidence);
          const notes = input.notes === void 0 ? "" : validateTopicNotes(input.notes);
          let lastReviewedAt = null;
          if (input.lastReviewedAt !== void 0 && input.lastReviewedAt !== null && input.lastReviewedAt !== "") {
            if (!isValidCalendarDate(input.lastReviewedAt)) {
              throw new Error("\xC9rv\xE9nytelen lastReviewedAt d\xE1tum.");
            }
            lastReviewedAt = input.lastReviewedAt;
          } else if (status !== "not_started") {
            lastReviewedAt = todayIso;
          }
          const linkedSessionIds = input.linkedSessionIds === void 0 ? [] : validateIdArray(input.linkedSessionIds, "linkedSessionIds");
          const linkedNodeIds = input.linkedNodeIds === void 0 ? [] : validateIdArray(input.linkedNodeIds, "linkedNodeIds");
          const created = {
            id: `topic_${(0, import_node_crypto2.randomUUID)()}`,
            courseId,
            order,
            title,
            status,
            confidence,
            notes,
            lastReviewedAt,
            linkedSessionIds,
            linkedNodeIds,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          nextTopics = [...state.topics, created];
        }
        const nextState = {
          version: 1,
          revision: state.revision + 1,
          courses: state.courses,
          topics: nextTopics
        };
        commit(nextState);
        return buildSnapshot(ctx, state, recoveryWarning, todayIso);
      })
    )
  );
  unregisters.push(
    ctx.handle(
      "bulk-add-topics",
      (rawInput) => enqueue(() => {
        const input = asInputObject(rawInput);
        const todayIso = resolveTodayIso(input.todayIso);
        if (typeof input.courseId !== "string" || !input.courseId.trim()) {
          throw new Error("Hi\xE1nyz\xF3 courseId.");
        }
        const courseId = input.courseId.trim();
        if (!state.courses.some((c) => c.id === courseId)) {
          throw new Error(`Nem l\xE9tez\u0151 tant\xE1rgy hivatkoz\xE1s: "${courseId}".`);
        }
        const titles = parseBulkTopicLines(input.text);
        if (titles.length === 0) {
          throw new Error("Nem tal\xE1lhat\xF3 egyetlen hozz\xE1adhat\xF3 t\xE9tel sem a megadott sz\xF6vegben.");
        }
        if (state.topics.length + titles.length > MAX_TOPICS) {
          throw new Error(
            `T\xFAl sok t\xE9tel keletkezne (${state.topics.length + titles.length} > ${MAX_TOPICS}).`
          );
        }
        const maxOrder = state.topics.filter((t) => t.courseId === courseId).reduce((acc, t) => Math.max(acc, t.order), -1);
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const created = titles.map((title, idx) => ({
          id: `topic_${(0, import_node_crypto2.randomUUID)()}`,
          courseId,
          order: maxOrder + 1 + idx,
          title,
          status: "not_started",
          confidence: 1,
          notes: "",
          lastReviewedAt: null,
          linkedSessionIds: [],
          linkedNodeIds: [],
          createdAt: nowIso,
          updatedAt: nowIso
        }));
        const nextState = {
          version: 1,
          revision: state.revision + 1,
          courses: state.courses,
          topics: [...state.topics, ...created]
        };
        commit(nextState);
        return buildSnapshot(ctx, state, recoveryWarning, todayIso);
      })
    )
  );
  unregisters.push(
    ctx.handle(
      "delete-topic",
      (rawInput) => enqueue(() => {
        const input = asInputObject(rawInput);
        const todayIso = resolveTodayIso(input.todayIso);
        if (typeof input.id !== "string" || !input.id.trim()) {
          throw new Error("Hi\xE1nyz\xF3 t\xE9tel azonos\xEDt\xF3.");
        }
        const id = input.id.trim();
        if (!state.topics.some((t) => t.id === id)) {
          throw new Error(`Nem tal\xE1lhat\xF3 t\xE9tel: "${id}".`);
        }
        const nextState = {
          version: 1,
          revision: state.revision + 1,
          courses: state.courses,
          topics: state.topics.filter((t) => t.id !== id)
        };
        commit(nextState);
        return buildSnapshot(ctx, state, recoveryWarning, todayIso);
      })
    )
  );
  unregisters.push(
    ctx.handle("export-backup", () => {
      const backup = {
        format: BACKUP_FORMAT,
        version: 1,
        exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
        courses: state.courses,
        topics: state.topics
      };
      return {
        backup,
        json: JSON.stringify(backup, null, "	") + "\n"
      };
    })
  );
  unregisters.push(
    ctx.handle(
      "import-backup",
      (rawInput) => enqueue(() => {
        const input = asInputObject(rawInput);
        const todayIso = resolveTodayIso(input.todayIso);
        const mode = input.mode;
        if (mode !== "replace" && mode !== "merge") {
          throw new Error('\xC9rv\xE9nytelen import m\xF3d (elv\xE1rt: "replace" vagy "merge").');
        }
        if (typeof input.rawJson !== "string") {
          throw new Error("Hi\xE1nyz\xF3 rawJson backup tartalom.");
        }
        const payload = validateBackupPayload(input.rawJson);
        let nextCourses;
        let nextTopics;
        if (mode === "replace") {
          nextCourses = payload.courses;
          nextTopics = payload.topics;
        } else {
          const courseMap = /* @__PURE__ */ new Map();
          for (const c of state.courses) courseMap.set(c.id, c);
          for (const c of payload.courses) courseMap.set(c.id, c);
          const topicMap = /* @__PURE__ */ new Map();
          for (const t of state.topics) topicMap.set(t.id, t);
          for (const t of payload.topics) topicMap.set(t.id, t);
          nextCourses = [...courseMap.values()];
          nextTopics = [...topicMap.values()];
          if (nextCourses.length > MAX_COURSES) {
            throw new Error(
              `Az \xF6sszevont tant\xE1rgysz\xE1m meghaladja a plafont (${nextCourses.length} > ${MAX_COURSES}).`
            );
          }
          if (nextTopics.length > MAX_TOPICS) {
            throw new Error(
              `Az \xF6sszevont t\xE9telsz\xE1m meghaladja a plafont (${nextTopics.length} > ${MAX_TOPICS}).`
            );
          }
        }
        const nextState = {
          version: 1,
          revision: state.revision + 1,
          courses: nextCourses,
          topics: nextTopics
        };
        commit(nextState);
        return buildSnapshot(ctx, state, recoveryWarning, todayIso);
      })
    )
  );
  unregisters.push(
    ctx.handle(
      "dismiss-recovery-warning",
      (rawInput) => enqueue(() => {
        const input = asInputObject(rawInput);
        const todayIso = resolveTodayIso(input.todayIso);
        recoveryWarning = null;
        ctx.events.emit("state-changed", { revision: state.revision });
        return buildSnapshot(ctx, state, recoveryWarning, todayIso);
      })
    )
  );
  return () => {
    for (const unregister of unregisters) {
      unregister();
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate
});
