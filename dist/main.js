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
var DEFAULT_DAILY_PRACTICE_CAP = 3;
var MIN_DAILY_PRACTICE_CAP = 1;
var MAX_DAILY_PRACTICE_CAP = 4;
var DEFAULT_TARGET_RETENTION = 0.9;
var DEFAULT_DAY_START_HOUR = 4;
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
function buildPracticePrompt(course, topic, metrics) {
  const lines = [
    `Vizsgagyakorl\xE1s \u2014 ${course.name}`,
    `T\xE9tel: ${topic.title}`,
    `Vizsga d\xE1tuma: ${course.examDate}${metrics ? ` (${metrics.daysUntilExam >= 0 ? `${metrics.daysUntilExam} nap van h\xE1tra` : `${Math.abs(metrics.daysUntilExam)} napja lej\xE1rt`})` : ""}`,
    `Jelenlegi \xE1llapot: ${STATUS_LABEL_HU[topic.status]}, magabiztoss\xE1g: ${topic.confidence}/5`
  ];
  if (topic.notes.trim()) {
    lines.push(`Saj\xE1t jegyzetek: ${topic.notes.trim()}`);
  }
  lines.push(
    "",
    "K\xE9rlek, \xE1ll\xEDts \xF6ssze c\xE9lzott vizsgaszer\u0171 gyakorl\xF3feladatokat ehhez a t\xE9telhez:",
    "1. Kezdj az aktu\xE1lis magabiztoss\xE1gi szintemhez illeszked\u0151, akt\xEDv gondolkod\xE1st ig\xE9nyl\u0151 feladattal.",
    "2. F\xF3kusz\xE1lj a kulcs\xF6sszef\xFCgg\xE9sekre, alkalmaz\xE1sokra \xE9s tipikus vizsgak\xE9rd\xE9sekre.",
    "3. Adj r\xE9szletes visszajelz\xE9st a megold\xE1somra, \xE9s fokozatosan nehez\xEDtsd a feladatokat."
  );
  return lines.join("\n");
}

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
  let draftConfidence = details?.proposedConfidence ?? 3;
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
      const fallbackLine = details?.proposedStatus ? `Javasolt: ${statusLabel(details.beforeStatus)} (${details.beforeConfidence ?? "?"}/5) \u2192 ${statusLabel(details.proposedStatus)} (${details.proposedConfidence ?? "?"}/5)` : "A javaslat m\xE1r nincs a t\xE1rol\xF3ban (t\xF6r\xF6lt t\xE9tel vagy archiv\xE1lt \xE1llapot).";
      card.appendChild(createEl("div", { className: "ep-muted ep-small", text: fallbackLine }));
    } else if (proposal.status === "applied") {
      const appliedSt = proposal.appliedStatus ?? proposal.proposedStatus;
      const appliedCf = proposal.appliedConfidence ?? proposal.proposedConfidence;
      card.appendChild(
        createEl("div", {
          className: "ep-small",
          text: `Alkalmazva: ${statusLabel(proposal.beforeStatus)} (${proposal.beforeConfidence}/5) \u2192 ${statusLabel(appliedSt)} (${appliedCf}/5)`
        })
      );
    } else if (proposal.status === "dismissed") {
      card.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: `Elvetve (eredeti javaslat: ${statusLabel(proposal.proposedStatus)}, ${proposal.proposedConfidence}/5).`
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
          text: `Jelenlegi: ${statusLabel(proposal.beforeStatus)} (${proposal.beforeConfidence}/5) \u2192 Javasolt: ${statusLabel(proposal.proposedStatus)} (${proposal.proposedConfidence}/5)`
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
      const confGroup = createEl("div", {
        className: "ep-conf-group",
        attrs: { role: "group", "aria-label": "Javasolt magabiztoss\xE1g" }
      });
      for (const lvl of CONFIDENCE_LEVELS) {
        const btn = createEl("button", {
          className: `ep-conf-btn${lvl <= draftConfidence ? " ep-conf-active" : ""}`,
          text: String(lvl),
          title: `Magabiztoss\xE1g: ${lvl}/5`,
          attrs: { type: "button" }
        });
        btn.disabled = busy;
        btn.addEventListener(
          "click",
          () => {
            draftConfidence = lvl;
            render();
          },
          { signal: rSignal }
        );
        confGroup.appendChild(btn);
      }
      editGrid.appendChild(confGroup);
      card.appendChild(editGrid);
      const noteArea = createEl("textarea", {
        className: "ep-textarea ep-proposal-note",
        attrs: {
          rows: "2",
          maxlength: "2000",
          placeholder: "Opcion\xE1lis jegyzet-kieg\xE9sz\xEDt\xE9s (a megl\xE9v\u0151 jegyzethez f\u0171z\u0151dik hozz\xE1)..."
        }
      });
      noteArea.value = draftNoteAppend;
      noteArea.disabled = busy;
      noteArea.addEventListener(
        "input",
        () => {
          draftNoteAppend = noteArea.value;
        },
        { signal: rSignal }
      );
      card.appendChild(noteArea);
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
function mountPlannerView(ctx, container, mountSignal) {
  let snapshot = null;
  let activeTab = "today";
  let selected = null;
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
                    attrs: { type: "text", maxlength: "5000", placeholder: "R\xF6vid jegyzet / alpontok (opcion\xE1lis)" }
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
          const targetInput = createEl("input", {
            className: "ep-input",
            attrs: { type: "number", min: "1", max: "100", step: "1" }
          });
          targetInput.value = String(sp.config.dailyTarget ?? DEFAULT_DAILY_TARGET);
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
            createEl("label", { className: "ep-field" }, createEl("span", { text: "Napi t\xE9telc\xE9l (db/nap)" }), targetInput)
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
                    dailyTarget: Number.parseInt(targetInput.value, 10),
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
                    const prompt = buildPracticePrompt(course, topic, metrics);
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
      const hasLinks = enrichment.resolvedSessions.length > 0 || enrichment.resolvedNodes.length > 0 || enrichment.resolvedDerivedNodes.length > 0 || live.pendingProposalCount > 0 || topic.lastReviewedAt !== null;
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
  function renderExamTimelineStrip(snap, signal) {
    const entries = [];
    for (const course of snap.state.courses) {
      const m = snap.metricsByCourse[course.id];
      if (!m) continue;
      entries.push({
        kind: "course",
        id: course.id,
        name: course.name,
        color: course.color,
        examDate: course.examDate,
        daysUntilExam: m.daysUntilExam
      });
    }
    for (const sp of snap.smartDashboard.syncedPaths) {
      if (sp.config.hidden || !sp.config.examDate || sp.daysUntilExam === null) continue;
      entries.push({
        kind: "path",
        id: sp.id,
        name: sp.title,
        color: sp.config.color ?? COURSE_COLOR_PALETTE[0],
        examDate: sp.config.examDate,
        daysUntilExam: sp.daysUntilExam
      });
    }
    if (entries.length === 0) return null;
    entries.sort((a, b) => a.examDate.localeCompare(b.examDate));
    const strip = createEl("div", { className: "ep-exam-strip" });
    for (const entry of entries) {
      const isSelected = selected?.kind === entry.kind && selected.id === entry.id;
      const pill = createEl("button", {
        className: `ep-exam-strip-item${isSelected ? " ep-exam-strip-active" : ""}`,
        attrs: { type: "button" }
      });
      pill.style.borderLeftColor = entry.color;
      pill.append(
        createEl("span", { className: "ep-exam-strip-name", text: entry.name }),
        createEl("span", {
          className: "ep-muted ep-small ep-mono",
          text: `${entry.examDate} \xB7 ${formatDaysUntilExam(entry.daysUntilExam)}`
        })
      );
      pill.addEventListener(
        "click",
        () => {
          selected = { kind: entry.kind, id: entry.id };
          render();
        },
        { signal }
      );
      strip.appendChild(pill);
    }
    return strip;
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
    const examStrip = renderExamTimelineStrip(snap, signal);
    if (examStrip) wrapper.appendChild(examStrip);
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
      titleBlock.appendChild(
        createEl("div", {
          className: "ep-muted ep-small",
          text: `Vizsga: ${selectedCourse.examDate} (${formatDaysUntilExam(selectedMetrics.daysUntilExam)}) \u2022 Puffer: ${selectedCourse.bufferDays} nap \u2022 Hat\xE9kony tanul\xE1si napok: ${selectedMetrics.effectiveStudyDays} \u2022 Napi kv\xF3ta: ${selectedMetrics.dailyQuota} t\xE9tel${liveText}`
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
      root.appendChild(
        createEl("div", {
          className: "ep-summary-line",
          text: snapshot.smartDashboard.summary.text
        })
      );
    }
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
            text: `${prop.courseNameSnapshot} \xB7 ${prop.topicTitleSnapshot}: ${TOPIC_STATUS_META[prop.beforeStatus].label} (${prop.beforeConfidence}/5) \u2192 ${TOPIC_STATUS_META[prop.proposedStatus].label} (${prop.proposedConfidence}/5)`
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
          }
        })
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
  const unregisterToolRenderers = registerExamPlannerToolRenderers(ctx);
  const unregisterSettings = registerExamPlannerSettings(ctx);
  return () => {
    unregisterSettings();
    unregisterToolRenderers();
    unregisterPlacement();
    unregisterAction();
    unregisterView();
  };
}
export {
  activate
};
