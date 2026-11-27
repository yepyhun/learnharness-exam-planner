// src/ui-helpers.ts
var STATIC_CALENDAR_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/></svg>';
var STATIC_PLUS_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
var STATIC_COPY_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
var STATIC_MORE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>';
var STATIC_LIST_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>';
var STATIC_EXPORT_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
var STATIC_IMPORT_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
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

// src/types.ts
var TOPIC_STATUSES = [
  "not_started",
  "in_progress",
  "understood",
  "needs_review"
];
var CONFIDENCE_LEVELS = [1, 2, 3, 4, 5];
var MAX_BACKUP_BYTES = 2 * 1024 * 1024;
var MAX_TOPIC_TITLE_LEN = 300;
var DEFAULT_BUFFER_DAYS = 3;
var DEFAULT_DAILY_TARGET = 3;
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
function localTodayIso(now = /* @__PURE__ */ new Date()) {
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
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
function buildStudyPrompt(course, topic, metrics) {
  const lines = [
    `Vizsgafelk\xE9sz\xFCl\xE9s \u2014 ${course.name}`,
    `T\xE9tel: ${topic.title}`,
    `Vizsga d\xE1tuma: ${course.examDate}${metrics ? ` (${metrics.daysUntilExam >= 0 ? `${metrics.daysUntilExam} nap van h\xE1tra` : `${Math.abs(metrics.daysUntilExam)} napja lej\xE1rt`})` : ""}`,
    `Jelenlegi \xE1llapot: ${STATUS_LABEL_HU[topic.status]}, magabiztoss\xE1g: ${topic.confidence}/5`
  ];
  if (topic.notes.trim()) {
    lines.push(`Saj\xE1t jegyzetek: ${topic.notes.trim()}`);
  }
  lines.push(
    "",
    "K\xE9rlek, seg\xEDts ezt a vizsgat\xE9telt m\xE9lyen, \xF6sszef\xFCgg\xE9seiben meg\xE9rteni:",
    "1. El\u0151sz\xF6r r\xF6viden m\xE9rd fel, mit tudok bel\u0151le akt\xEDv visszah\xEDv\xE1ssal.",
    "2. Magyar\xE1zd el az alapvet\u0151 fogalmakat, \xF6sszef\xFCgg\xE9seket \xE9s mechanizmusokat l\xE9p\xE9sr\u0151l l\xE9p\xE9sre.",
    "3. Emeld ki a tipikus vizsgabuktat\xF3kat \xE9s k\xE9rdezz vissza r\xF6vid ellen\u0151rz\u0151 k\xE9rd\xE9sekkel."
  );
  return lines.join("\n");
}

// src/view.ts
function mountPlannerView(ctx, container, mountSignal) {
  let snapshot = null;
  let activeTab = "focus";
  let selectedCourseId = null;
  let topicSearch = "";
  let topicStatusFilter = "all";
  let errorBanner = null;
  let infoBanner = null;
  let loading = true;
  let requestSeq = 0;
  let renderAbort = null;
  let appEventDebounce = null;
  let infoTimer = null;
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
    if (selectedCourseId && !next.state.courses.some((c) => c.id === selectedCourseId)) {
      selectedCourseId = null;
    }
    if (!selectedCourseId && next.state.courses.length > 0) {
      selectedCourseId = next.state.courses[0].id;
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
          bufferInput.value = String(editing?.bufferDays ?? DEFAULT_BUFFER_DAYS);
          const targetInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "number", min: "1", max: "100", step: "1" }
          });
          targetInput.value = String(editing?.dailyTarget ?? DEFAULT_DAILY_TARGET);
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
          const form = createEl("div", { className: "ep-form" });
          form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Tant\xE1rgy neve" }), nameInput));
          form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Vizsga d\xE1tuma" }), dateInput));
          const twoCol = createEl("div", { className: "ep-form-grid" });
          twoCol.appendChild(
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Ism\xE9tl\xE9si puffer (nap)" }), bufferInput)
          );
          twoCol.appendChild(
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Napi t\xE9telc\xE9l (db/nap)" }), targetInput)
          );
          form.appendChild(twoCol);
          form.appendChild(createEl("div", { className: "ep-field" }, createEl("span", { text: "Sz\xEDn" }), paletteRow));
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
                const dailyTarget = Number.parseInt(targetInput.value, 10);
                saving = true;
                saveBtn.update({ disabled: true });
                requestSeq += 1;
                try {
                  const next = await ctx.call("save-course", {
                    ...editing ? { id: editing.id } : {},
                    name: nameInput.value,
                    color: hexInput.value.trim(),
                    examDate: dateInput.value,
                    bufferDays,
                    dailyTarget,
                    todayIso: localTodayIso()
                  });
                  if (!mountSignal.aborted) {
                    if (!editing && next.state.courses.length > 0) {
                      selectedCourseId = next.state.courses[next.state.courses.length - 1].id;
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
  function openBulkTopicsDialog(course) {
    if (mountSignal.aborted) return;
    const title = `T\xE9telsor bem\xE1sol\xE1sa \u2014 ${course.name}`;
    const dialogHandle = ctx.ui.openDialog(
      {
        title,
        content: (dialogContainer, dialogSignal) => {
          const root = createEl("div", { className: "ep-dialog" });
          root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
          root.appendChild(
            createEl("p", {
              className: "ep-muted",
              text: "Illeszd be soronk\xE9nt a t\xE9teleket (60+ sor is mehet egyszerre). Az \xFCres sorok kihagy\xE1sra ker\xFClnek."
            })
          );
          const inlineError = createEl("div", { className: "ep-inline-error" });
          inlineError.hidden = true;
          root.appendChild(inlineError);
          const textarea = createEl("textarea", {
            className: "ep-textarea",
            attrs: { rows: "12", placeholder: "1. Vektorterek \xE9s line\xE1ris lek\xE9pez\xE9sek\n2. Saj\xE1t\xE9rt\xE9kek \xE9s saj\xE1tvektorok\n..." }
          });
          const counter = createEl("div", { className: "ep-muted ep-small", text: "0 t\xE9tel felismerve" });
          textarea.addEventListener(
            "input",
            () => {
              try {
                const parsed = parseBulkTopicLines(textarea.value);
                counter.textContent = `${parsed.length} t\xE9tel felismerve`;
                inlineError.hidden = true;
              } catch (error) {
                inlineError.textContent = formatErrorMessage(error);
                inlineError.hidden = false;
              }
            },
            { signal: dialogSignal }
          );
          root.append(textarea, counter);
          const footer = createEl("div", { className: "ep-dialog-footer" });
          const cancelSlot = createEl("span");
          const submitSlot = createEl("span");
          footer.append(cancelSlot, submitSlot);
          root.appendChild(footer);
          dialogContainer.appendChild(root);
          ctx.ui.mountButton(
            cancelSlot,
            { label: "M\xE9gse", variant: "ghost", onClick: () => dialogHandle.dispose() },
            { signal: dialogSignal }
          );
          let submitting = false;
          const submitBtn = ctx.ui.mountButton(
            submitSlot,
            {
              label: "T\xE9telek hozz\xE1ad\xE1sa",
              variant: "default",
              onClick: async () => {
                if (submitting) return;
                inlineError.hidden = true;
                submitting = true;
                submitBtn.update({ disabled: true });
                requestSeq += 1;
                try {
                  const next = await ctx.call("bulk-add-topics", {
                    courseId: course.id,
                    text: textarea.value,
                    todayIso: localTodayIso()
                  });
                  if (!mountSignal.aborted) {
                    adoptSnapshot(next);
                    showInfo("T\xE9telsor sikeresen hozz\xE1adva.");
                  }
                  dialogHandle.dispose();
                } catch (error) {
                  inlineError.textContent = formatErrorMessage(error);
                  inlineError.hidden = false;
                  submitting = false;
                  submitBtn.update({ disabled: false });
                }
              }
            },
            { signal: dialogSignal }
          );
          textarea.focus();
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
          const confSelect = createEl("select", { className: "ep-select" });
          for (const lvl of CONFIDENCE_LEVELS) {
            const opt = createEl("option", { text: `${lvl} / 5`, attrs: { value: String(lvl) } });
            if (lvl === (editing?.confidence ?? 1)) opt.selected = true;
            confSelect.appendChild(opt);
          }
          const reviewedInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "date" }
          });
          reviewedInput.value = editing?.lastReviewedAt ?? "";
          const notesInput = createEl("textarea", {
            className: "ep-textarea",
            attrs: { rows: "4", maxlength: "5000", placeholder: "Kulcspontok, buktat\xF3k, saj\xE1t jegyzet..." }
          });
          notesInput.value = editing?.notes ?? "";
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
          const row3 = createEl("div", { className: "ep-form-grid-3" });
          row3.append(
            createEl("label", { className: "ep-field" }, createEl("span", { text: "St\xE1tusz" }), statusSelect),
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Magabiztoss\xE1g" }), confSelect),
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Utolj\xE1ra \xE1tn\xE9zve" }), reviewedInput)
          );
          form.appendChild(row3);
          form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Jegyzetek" }), notesInput));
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
                    confidence: Number.parseInt(confSelect.value, 10),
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
              text: "V\xE1lassz egy export\xE1lt .json f\xE1jlt vagy illeszd be a tartalm\xE1t. Max. 2 MiB, 100 tant\xE1rgy, 5000 t\xE9tel."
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
            attrs: { rows: "10", placeholder: '{"format":"learnharness-exam-planner-backup","version":1,...}' }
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
    titleCol.appendChild(createEl("div", { className: "ep-topic-title", text: topic.title }));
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
    const confGroup = createEl("div", { className: "ep-conf-group", attrs: { role: "group", "aria-label": "Magabiztoss\xE1g" } });
    for (const lvl of CONFIDENCE_LEVELS) {
      const btn = createEl("button", {
        className: `ep-conf-btn${lvl <= topic.confidence ? " ep-conf-active" : ""}`,
        text: String(lvl),
        title: `Magabiztoss\xE1g: ${lvl}/5`,
        attrs: { type: "button" }
      });
      btn.addEventListener(
        "click",
        () => {
          void runMutation("save-topic", {
            id: topic.id,
            courseId: topic.courseId,
            title: topic.title,
            confidence: lvl
          });
        },
        { signal }
      );
      confGroup.appendChild(btn);
    }
    controls.appendChild(confGroup);
    const promptSlot = createEl("span");
    ctx.ui.mountButton(
      promptSlot,
      {
        label: "Tanul\xE1si prompt m\xE1sol\xE1sa",
        icon: STATIC_COPY_SVG,
        iconOnly: true,
        variant: "ghost",
        size: "icon-sm",
        title: "Tanul\xE1si prompt m\xE1sol\xE1sa LearnHarness chathez",
        onClick: async () => {
          const prompt = buildStudyPrompt(course, topic, metrics);
          const res = await copyTextWithDialogFallback(ctx, `Tanul\xE1si prompt \u2014 ${topic.title}`, prompt, mountSignal);
          if (res === "copied") showInfo("Tanul\xE1si prompt a v\xE1g\xF3lapra m\xE1solva.");
        }
      },
      { signal }
    );
    controls.appendChild(promptSlot);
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
                  key: "prompt",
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
      const hasLinks = enrichment.resolvedSessions.length > 0 || enrichment.resolvedNodes.length > 0 || enrichment.resolvedDerivedNodes.length > 0 || topic.lastReviewedAt !== null;
      if (hasLinks) {
        const linkRow = createEl("div", { className: "ep-links-row" });
        if (topic.lastReviewedAt) {
          linkRow.appendChild(
            createEl("span", { className: "ep-meta-pill", text: `\xC1tn\xE9zve: ${topic.lastReviewedAt}` })
          );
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
            const btn = createEl("button", {
              className: "ep-link-chip",
              text: `Session: ${sess.title ?? sess.id}`,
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
  function renderFocusTab(snap, signal) {
    const section = createEl("section", { className: "ep-section" });
    if (snap.state.courses.length === 0) {
      const empty = createEl("div", { className: "ep-empty-state" });
      empty.appendChild(createEl("h3", { text: "M\xE9g nincs felvett vizsgat\xE1rgyad" }));
      empty.appendChild(
        createEl("p", {
          className: "ep-muted",
          text: "Add hozz\xE1 az els\u0151 tant\xE1rgyat a vizsgaid\u0151ponttal, majd m\xE1sold be a t\xE9telsort \u2014 a tervez\u0151 automatikusan kisz\xE1molja a napi kv\xF3t\xE1t \xE9s a mai f\xF3kuszt."
        })
      );
      const btnSlot = createEl("div");
      ctx.ui.mountButton(
        btnSlot,
        {
          label: "Els\u0151 tant\xE1rgy felv\xE9tele",
          icon: STATIC_PLUS_SVG,
          variant: "default",
          onClick: () => openCourseDialog(null)
        },
        { signal }
      );
      empty.appendChild(btnSlot);
      section.appendChild(empty);
      return section;
    }
    if (snap.todayFocus.length === 0) {
      const empty = createEl("div", { className: "ep-empty-state" });
      empty.appendChild(createEl("h3", { text: "M\xE1ra nincs nyitott f\xF3kusz-t\xE9tel" }));
      empty.appendChild(
        createEl("p", {
          className: "ep-muted",
          text: "Minden akt\xEDv vizsg\xE1d k\xE9sz van, vagy m\xE9g nem adt\xE1l hozz\xE1 t\xE9teleket a k\xF6zelg\u0151 vizsg\xE1khoz."
        })
      );
      section.appendChild(empty);
      return section;
    }
    section.appendChild(
      createEl("p", {
        className: "ep-muted ep-section-hint",
        text: `A mai (${snap.todayIso}) prioritiz\xE1lt sorrended a vizsgaid\u0151pontok, az ism\xE9tl\xE9si puffer-ablakok \xE9s a magabiztoss\xE1gi szintek alapj\xE1n:`
      })
    );
    const courseMap = new Map(snap.state.courses.map((c) => [c.id, c]));
    const list = createEl("div", { className: "ep-topic-list" });
    for (const item of snap.todayFocus) {
      const course = courseMap.get(item.courseId);
      if (!course) continue;
      list.appendChild(renderTopicRow(course, item.topic, snap, signal, true));
    }
    section.appendChild(list);
    return section;
  }
  function renderCoursesTab(snap, signal) {
    const layout = createEl("div", { className: "ep-courses-layout" });
    if (snap.state.courses.length === 0) {
      return renderFocusTab(snap, signal);
    }
    const sortedCourses = [...snap.state.courses].sort((a, b) => a.examDate.localeCompare(b.examDate));
    const sidebar = createEl("div", { className: "ep-course-list" });
    for (const course of sortedCourses) {
      const metrics = snap.metricsByCourse[course.id];
      const isSelected = course.id === selectedCourseId;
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
          selectedCourseId = course.id;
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
                    key: "bulk",
                    label: "T\xE9telsor bem\xE1sol\xE1sa",
                    onSelect: () => openBulkTopicsDialog(course)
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
        if (metrics.inBufferWindow && metrics.remainingTopics > 0) {
          const bufSlot = createEl("span");
          ctx.ui.mountBadge(bufSlot, { text: "Puffer ablak", color: "var(--lh-error)" }, { signal });
          badgeRow.appendChild(bufSlot);
        }
        badgeRow.appendChild(
          createEl("span", {
            className: "ep-muted ep-small",
            text: `${metrics.understoodTopics}/${metrics.totalTopics} k\xE9sz \u2022 ${metrics.dailyQuota}/nap (c\xE9l: ${course.dailyTarget})`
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
    layout.appendChild(sidebar);
    const selectedCourse = snap.state.courses.find((c) => c.id === selectedCourseId) ?? sortedCourses[0];
    const selectedMetrics = snap.metricsByCourse[selectedCourse.id];
    const detail = createEl("div", { className: "ep-course-detail" });
    const detailHeader = createEl("div", { className: "ep-detail-header" });
    const titleBlock = createEl("div");
    titleBlock.appendChild(createEl("h2", { className: "ep-detail-title", text: selectedCourse.name }));
    if (selectedMetrics) {
      titleBlock.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: `Vizsga: ${selectedCourse.examDate} (${formatDaysUntilExam(selectedMetrics.daysUntilExam)}) \u2022 Puffer: ${selectedCourse.bufferDays} nap \u2022 Hat\xE9kony tanul\xE1si napok: ${selectedMetrics.effectiveStudyDays} \u2022 Napi kv\xF3ta: ${selectedMetrics.dailyQuota} t\xE9tel`
        })
      );
    }
    detailHeader.appendChild(titleBlock);
    const detailActions = createEl("div", { className: "ep-action-group" });
    const bulkSlot = createEl("span");
    const addTopicSlot = createEl("span");
    detailActions.append(bulkSlot, addTopicSlot);
    ctx.ui.mountButton(
      bulkSlot,
      {
        label: "T\xE9telsor bem\xE1sol\xE1sa",
        icon: STATIC_LIST_SVG,
        variant: "secondary",
        size: "sm",
        onClick: () => openBulkTopicsDialog(selectedCourse)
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
          text: snap.state.topics.some((t) => t.courseId === selectedCourse.id) ? "Nincs a sz\u0171r\xE9snek megfelel\u0151 t\xE9tel." : "Ehhez a tant\xE1rgyhoz m\xE9g nincs felvett t\xE9tel. Haszn\xE1ld a \u201ET\xE9telsor bem\xE1sol\xE1sa\u201D vagy az \u201E\xDAj t\xE9tel\u201D gombot!"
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
    return layout;
  }
  function renderTimelineTab(snap, signal) {
    const section = createEl("section", { className: "ep-section" });
    if (snap.state.courses.length === 0) {
      return renderFocusTab(snap, signal);
    }
    const sorted = [...snap.state.courses].sort((a, b) => a.examDate.localeCompare(b.examDate));
    const list = createEl("div", { className: "ep-timeline" });
    for (const course of sorted) {
      const metrics = snap.metricsByCourse[course.id];
      if (!metrics) continue;
      const row = createEl("div", { className: "ep-timeline-item" });
      row.style.borderLeftColor = course.color;
      const dateCol = createEl("div", { className: "ep-timeline-date" });
      dateCol.appendChild(createEl("div", { className: "ep-mono ep-timeline-iso", text: course.examDate }));
      dateCol.appendChild(createEl("div", { className: "ep-muted ep-small", text: formatDaysUntilExam(metrics.daysUntilExam) }));
      const bodyCol = createEl("div", { className: "ep-timeline-body" });
      const head = createEl("div", { className: "ep-timeline-head" });
      head.appendChild(createEl("strong", { text: course.name }));
      const paceSlot = createEl("span");
      ctx.ui.mountBadge(
        paceSlot,
        {
          text: PACE_STATUS_META[metrics.paceStatus].label,
          color: PACE_STATUS_META[metrics.paceStatus].color
        },
        { signal }
      );
      head.appendChild(paceSlot);
      bodyCol.appendChild(head);
      bodyCol.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: `Halad\xE1s: ${metrics.understoodTopics}/${metrics.totalTopics} (${metrics.progressPct}%) \u2022 H\xE1tral\xE9v\u0151: ${metrics.remainingTopics} \u2022 Napi kv\xF3ta: ${metrics.dailyQuota} t\xE9tel/nap \u2022 Puffer: ${course.bufferDays} nap \u2022 \xC1tlag magabiztoss\xE1g: ${metrics.averageConfidence}/5`
        })
      );
      const track = createEl("div", { className: "ep-progress-track" });
      const fill = createEl("div", { className: "ep-progress-fill" });
      fill.style.width = `${metrics.progressPct}%`;
      fill.style.backgroundColor = course.color;
      track.appendChild(fill);
      bodyCol.appendChild(track);
      const openBtnSlot = createEl("span");
      ctx.ui.mountButton(
        openBtnSlot,
        {
          label: "T\xE9telek",
          variant: "outline",
          size: "sm",
          onClick: () => {
            selectedCourseId = course.id;
            activeTab = "courses";
            render();
          }
        },
        { signal }
      );
      row.append(dateCol, bodyCol, openBtnSlot);
      list.appendChild(row);
    }
    section.appendChild(list);
    return section;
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
    headerTitle.appendChild(
      createEl("p", {
        className: "ep-muted ep-small",
        text: snapshot ? `Mai nap: ${snapshot.todayIso}` : "\xDCtemterv bet\xF6lt\xE9se..."
      })
    );
    header.appendChild(headerTitle);
    const headerActions = createEl("div", { className: "ep-action-group" });
    const addCourseSlot = createEl("span");
    const exportSlot = createEl("span");
    const importSlot = createEl("span");
    headerActions.append(addCourseSlot, exportSlot, importSlot);
    ctx.ui.mountButton(
      addCourseSlot,
      {
        label: "\xDAj tant\xE1rgy",
        icon: STATIC_PLUS_SVG,
        variant: "default",
        size: "sm",
        onClick: () => openCourseDialog(null)
      },
      { signal }
    );
    ctx.ui.mountButton(
      exportSlot,
      {
        label: "Export",
        icon: STATIC_EXPORT_SVG,
        variant: "outline",
        size: "sm",
        onClick: () => openExportDialog()
      },
      { signal }
    );
    ctx.ui.mountButton(
      importSlot,
      {
        label: "Import",
        icon: STATIC_IMPORT_SVG,
        variant: "outline",
        size: "sm",
        onClick: () => openImportDialog()
      },
      { signal }
    );
    header.appendChild(headerActions);
    root.appendChild(header);
    if (snapshot?.recoveryWarning) {
      const warn = snapshot.recoveryWarning;
      const banner = createEl("div", { className: "ep-banner ep-banner-warning" });
      const textBox = createEl("div");
      textBox.appendChild(
        createEl("strong", { text: "S\xE9r\xFClt adatf\xE1jl helyre\xE1ll\xEDtva" })
      );
      textBox.appendChild(
        createEl("div", {
          className: "ep-small",
          text: `Az el\u0151z\u0151 adatf\xE1jl mentve lett ide: ${warn.corruptBackupFile} (${warn.reason}). Friss \xFCres \xE1llapot indult.`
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
    if (loading && !snapshot) {
      root.appendChild(createEl("div", { className: "ep-muted ep-loading", text: "Vizsgatervez\u0151 bet\xF6lt\xE9se..." }));
      container.appendChild(root);
      return;
    }
    if (!snapshot) {
      container.appendChild(root);
      return;
    }
    const totalTopics = snapshot.state.topics.length;
    const understoodCount = snapshot.state.topics.filter((t) => t.status === "understood").length;
    const reviewCount = snapshot.state.topics.filter((t) => t.status === "needs_review").length;
    const statsRow = createEl("div", { className: "ep-stats-row" });
    const makeStat = (label, value) => createEl(
      "div",
      { className: "ep-stat-card" },
      createEl("div", { className: "ep-stat-value", text: value }),
      createEl("div", { className: "ep-stat-label ep-muted", text: label })
    );
    statsRow.append(
      makeStat("Tant\xE1rgyak", String(snapshot.state.courses.length)),
      makeStat("\xC9rtett t\xE9telek", `${understoodCount} / ${totalTopics}`),
      makeStat("Ism\xE9tlend\u0151", String(reviewCount)),
      makeStat("Mai f\xF3kusz", `${snapshot.todayFocus.length} t\xE9tel`)
    );
    root.appendChild(statsRow);
    const tabs = createEl("nav", { className: "ep-tabs", attrs: { role: "tablist" } });
    const tabDefs = [
      { id: "focus", label: `Mai f\xF3kusz (${snapshot.todayFocus.length})` },
      { id: "courses", label: `Tant\xE1rgyak & T\xE9telek (${snapshot.state.courses.length})` },
      { id: "timeline", label: "Vizsgaid\u0151rend" }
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
    if (activeTab === "focus") {
      root.appendChild(renderFocusTab(snapshot, signal));
    } else if (activeTab === "courses") {
      root.appendChild(renderCoursesTab(snapshot, signal));
    } else {
      root.appendChild(renderTimelineTab(snapshot, signal));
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
    }
  });
  const unsubResync = ctx.onResync(() => {
    void refreshState();
  });
  const unsubApp = ctx.onAppEvent((event) => {
    if (event.type === "chats-changed" || event.type === "activity-changed") {
      if (appEventDebounce) clearTimeout(appEventDebounce);
      appEventDebounce = setTimeout(() => {
        appEventDebounce = null;
        void refreshState();
      }, 150);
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
  return () => {
    unregisterPlacement();
    unregisterAction();
    unregisterView();
  };
}
export {
  activate
};
