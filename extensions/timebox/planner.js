import {
  STATE_KEY,
  TimeboxValidationError,
  addDays,
  applyMaintenance,
  blocksOverlap,
  copyBlocksToDateWithReport,
  createBlock,
  createExportPayload,
  createTemplate,
  dateKeyToOrdinal,
  dateMinuteToTimestamp,
  duplicateBlock,
  findAvailableStart,
  formatMinutes,
  formatTimeValue,
  getBlocksForDate,
  getWeekSummary,
  importStatePayload,
  instantiateTemplateWithReport,
  localDateKey,
  parseTimeValue,
  sanitizeState,
  setBlockStatus,
  updateBlockRecord,
  validateSettings
} from "./lib/core.js";
import { extensionApi, loadState, saveState } from "./lib/storage.js";

const SLOT_HEIGHT = 64;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

const elements = Object.fromEntries(
  [
    "previousDayButton",
    "todayButton",
    "nextDayButton",
    "settingsButton",
    "dayEyebrow",
    "dayTitle",
    "daySubtitle",
    "plannedTotal",
    "completedTotal",
    "openTotal",
    "weekTotal",
    "weekOverview",
    "globalError",
    "newBlockButton",
    "searchInput",
    "statusFilter",
    "clearFiltersButton",
    "copyYesterdayButton",
    "saveTemplateButton",
    "clearDayButton",
    "templateCount",
    "templateList",
    "templateEmpty",
    "exportButton",
    "importButton",
    "importInput",
    "overlapNotice",
    "timelineEmpty",
    "timelineScroll",
    "timelineCanvas",
    "timelineRuler",
    "timelineLane",
    "emptyTitle",
    "emptyCopy",
    "emptyAddButton",
    "blockDialog",
    "blockForm",
    "blockDialogEyebrow",
    "blockDialogTitle",
    "blockIdInput",
    "labelInput",
    "blockDateInput",
    "startInput",
    "durationInput",
    "tagInput",
    "colorInput",
    "blockFormError",
    "saveBlockButton",
    "settingsDialog",
    "settingsForm",
    "dayStartInput",
    "dayEndInput",
    "gridInput",
    "defaultDurationInput",
    "overlapPolicyInput",
    "weekStartsInput",
    "themeInput",
    "retentionInput",
    "reminderLeadInput",
    "remindersInput",
    "notificationsInput",
    "rolloverInput",
    "reducedMotionInput",
    "settingsFormError",
    "templateDialog",
    "templateForm",
    "templateNameInput",
    "templateFormError",
    "confirmDialog",
    "confirmTitle",
    "confirmMessage",
    "confirmButton",
    "toast"
  ].map((id) => [id, document.querySelector(`#${id}`)])
);

let state;
let selectedDate = localDateKey();
let toastTimer;
let confirmResolver = null;

const longDateFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric"
});
const shortWeekdayFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "short"
});
const clockFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit"
});

function dateAtNoon(date) {
  return new Date(dateMinuteToTimestamp(date, 12 * 60));
}

function formatClock(date, minute) {
  return clockFormatter.format(new Date(dateMinuteToTimestamp(date, minute)));
}

function getErrorMessage(error) {
  if (error instanceof TimeboxValidationError) {
    return error.errors.map((entry) => entry.message).join(" ");
  }
  return error instanceof Error ? error.message : "Timebox could not complete that action.";
}

function setFormError(element, message = "") {
  element.textContent = message;
  element.classList.toggle("hidden", !message);
}

function showGlobalError(message = "") {
  elements.globalError.textContent = message;
  elements.globalError.classList.toggle("hidden", !message);
}

function showToast(message, { error = false } = {}) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", error);
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => {
    elements.toast.classList.remove("visible");
  }, 3_200);
}

function applyPreferences() {
  document.documentElement.dataset.theme = state.settings.theme;
  document.documentElement.dataset.reducedMotion = String(
    state.settings.reducedMotion
  );
}

function getDayBlocks(date = selectedDate) {
  return getBlocksForDate(state.blocks, date);
}

function mergeOccupiedMinutes(blocks) {
  const ranges = blocks
    .filter((block) => block.status !== "skipped")
    .map((block) => [
      Math.max(state.settings.dayStart, block.startMinute),
      Math.min(state.settings.dayEnd, block.startMinute + block.duration)
    ])
    .filter((range) => range[1] > range[0])
    .sort((left, right) => left[0] - right[0]);
  let total = 0;
  let current = null;
  for (const range of ranges) {
    if (!current) {
      current = [...range];
      continue;
    }
    if (range[0] <= current[1]) {
      current[1] = Math.max(current[1], range[1]);
    } else {
      total += current[1] - current[0];
      current = [...range];
    }
  }
  return total + (current ? current[1] - current[0] : 0);
}

function isDateEditable(date = selectedDate) {
  const cutoff =
    dateKeyToOrdinal(localDateKey()) - state.settings.retentionDays;
  return dateKeyToOrdinal(date) >= cutoff;
}

function renderDayHeading() {
  const today = localDateKey();
  const relative =
    selectedDate === today
      ? "Today"
      : selectedDate === addDays(today, 1)
        ? "Tomorrow"
        : selectedDate === addDays(today, -1)
          ? "Yesterday"
          : "Your local day";
  elements.dayEyebrow.textContent = relative;
  elements.dayTitle.textContent = longDateFormatter.format(dateAtNoon(selectedDate));
  elements.daySubtitle.textContent =
    selectedDate === today
      ? "Shape the available hours before they shape you."
      : "Plan with boundaries, then return to what is in front of you.";
}

function renderDayStats() {
  const blocks = getDayBlocks();
  const planned = blocks
    .filter((block) => block.status !== "skipped")
    .reduce((total, block) => total + block.duration, 0);
  const completed = blocks
    .filter((block) => block.status === "completed")
    .reduce((total, block) => total + block.duration, 0);
  const workdayMinutes = state.settings.dayEnd - state.settings.dayStart;
  const open = Math.max(0, workdayMinutes - mergeOccupiedMinutes(blocks));
  elements.plannedTotal.textContent = formatMinutes(planned);
  elements.completedTotal.textContent = formatMinutes(completed);
  elements.openTotal.textContent = formatMinutes(open);
}

function makeWeekDay(summary) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "week-day";
  button.dataset.date = summary.date;
  button.classList.toggle("selected", summary.date === selectedDate);
  button.classList.toggle("today", summary.date === localDateKey());
  button.setAttribute(
    "aria-label",
    `${longDateFormatter.format(dateAtNoon(summary.date))}: ${formatMinutes(
      summary.plannedMinutes
    )} planned, ${formatMinutes(summary.completedMinutes)} completed`
  );

  const header = document.createElement("span");
  header.className = "week-day-header";
  const name = document.createElement("span");
  name.className = "week-name";
  name.textContent = shortWeekdayFormatter.format(dateAtNoon(summary.date));
  const date = document.createElement("span");
  date.className = "week-date";
  date.textContent = String(dateAtNoon(summary.date).getDate());
  header.append(name, date);

  const meter = document.createElement("span");
  meter.className = "week-meter";
  const fill = document.createElement("span");
  const completion = summary.plannedMinutes
    ? Math.min(100, (summary.completedMinutes / summary.plannedMinutes) * 100)
    : 0;
  fill.style.width = `${completion}%`;
  meter.append(fill);

  const total = document.createElement("small");
  total.textContent = `${formatMinutes(summary.plannedMinutes)} · ${summary.blockCount} ${
    summary.blockCount === 1 ? "block" : "blocks"
  }`;
  button.append(header, meter, total);
  return button;
}

function renderWeek() {
  const week = getWeekSummary(state, selectedDate);
  elements.weekOverview.replaceChildren(...week.map(makeWeekDay));
  const planned = week.reduce((total, day) => total + day.plannedMinutes, 0);
  const completed = week.reduce((total, day) => total + day.completedMinutes, 0);
  elements.weekTotal.textContent = `${formatMinutes(planned)} planned · ${formatMinutes(
    completed
  )} complete`;
}

function makeTemplateCard(template) {
  const card = document.createElement("article");
  card.className = "template-card";
  card.dataset.templateId = template.id;

  const copy = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = template.name;
  const details = document.createElement("small");
  const minutes = template.blocks.reduce(
    (total, block) => total + block.duration,
    0
  );
  details.textContent = `${template.blocks.length} ${
    template.blocks.length === 1 ? "block" : "blocks"
  } · ${formatMinutes(minutes)}`;
  copy.append(name, details);

  const actions = document.createElement("div");
  actions.className = "template-actions";
  const apply = document.createElement("button");
  apply.type = "button";
  apply.dataset.action = "apply-template";
  apply.textContent = "Use";
  apply.setAttribute("aria-label", `Use ${template.name} on ${selectedDate}`);
  const remove = document.createElement("button");
  remove.type = "button";
  remove.dataset.action = "delete-template";
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Delete ${template.name}`);
  actions.append(apply, remove);

  card.append(copy, actions);
  return card;
}

function renderTemplates() {
  elements.templateCount.textContent = String(state.templates.length);
  elements.templateList.replaceChildren(...state.templates.map(makeTemplateCard));
  elements.templateEmpty.classList.toggle("hidden", state.templates.length > 0);
}

function getFilteredBlocks() {
  const query = elements.searchInput.value.trim().toLowerCase();
  const status = elements.statusFilter.value;
  return getDayBlocks().filter(
    (block) =>
      (!query ||
        block.label.toLowerCase().includes(query) ||
        block.tag.toLowerCase().includes(query)) &&
      (status === "all" || block.status === status)
  );
}

function makeSlot(minute, index, lane = false) {
  const slot = document.createElement("div");
  slot.className = lane ? "lane-slot" : "ruler-slot";
  if (minute % 60 === 0) {
    slot.classList.add("hour");
  }
  slot.style.top = `${index * SLOT_HEIGHT}px`;
  slot.style.setProperty("--slot-height", `${SLOT_HEIGHT}px`);
  if (!lane) {
    const label = document.createElement("span");
    label.textContent = formatTimeValue(minute);
    slot.append(label);
  }
  return slot;
}

function assignVisualLanes(blocks) {
  const laneEnds = [];
  return blocks.map((block) => {
    let lane = laneEnds.findIndex((end) => end <= block.startMinute);
    if (lane === -1) {
      lane = laneEnds.length;
    }
    laneEnds[lane] = block.startMinute + block.duration;
    return { block, lane };
  });
}

function actionButton(action, text, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.action = action;
  button.textContent = text;
  button.setAttribute("aria-label", label);
  button.title = label;
  return button;
}

function makeTimelineBlock(item, overlapIds, viewStart) {
  const { block, lane } = item;
  const card = document.createElement("article");
  card.className = `timeline-block color-${block.color} ${block.status}`;
  card.classList.toggle("overlapping", overlapIds.has(block.id));
  card.dataset.blockId = block.id;
  card.style.top = `${
    ((block.startMinute - viewStart) / state.settings.gridMinutes) *
    SLOT_HEIGHT
  }px`;
  card.style.height = `${Math.max(
    56,
    (block.duration / state.settings.gridMinutes) * SLOT_HEIGHT - 4
  )}px`;
  card.style.setProperty("--lane-offset", `${lane * 18}px`);

  const copy = document.createElement("div");
  copy.className = "block-copy";
  const label = document.createElement("strong");
  label.className = "block-label";
  label.textContent = block.label;
  const meta = document.createElement("span");
  meta.className = "block-meta";
  const time = document.createElement("span");
  time.textContent = `${formatClock(block.date, block.startMinute)}–${formatClock(
    block.date,
    block.startMinute + block.duration
  )}`;
  const duration = document.createElement("span");
  duration.textContent = formatMinutes(block.duration);
  const status = document.createElement("span");
  status.className = "block-status";
  status.textContent = block.status;
  meta.append(time, duration, status);
  if (block.tag) {
    const tag = document.createElement("span");
    tag.className = "block-tag";
    tag.textContent = `#${block.tag}`;
    meta.append(tag);
  }
  copy.append(label, meta);

  const actions = document.createElement("div");
  actions.className = "block-actions";
  actions.append(
    actionButton("edit", "✎", `Edit ${block.label}`),
    actionButton(
      "shrink",
      "−",
      `Shorten ${block.label} by ${state.settings.gridMinutes} minutes`
    ),
    actionButton(
      "grow",
      "+",
      `Extend ${block.label} by ${state.settings.gridMinutes} minutes`
    ),
    actionButton("duplicate", "⧉", `Duplicate ${block.label}`),
    actionButton(
      "complete",
      block.status === "completed" ? "↺" : "✓",
      block.status === "completed"
        ? `Reopen ${block.label}`
        : `Complete ${block.label}`
    ),
    actionButton(
      "skip",
      block.status === "skipped" ? "↺" : "↷",
      block.status === "skipped" ? `Restore ${block.label}` : `Skip ${block.label}`
    ),
    actionButton("delete", "×", `Delete ${block.label}`)
  );

  card.setAttribute(
    "aria-label",
    `${block.label}, ${formatClock(block.date, block.startMinute)} to ${formatClock(
      block.date,
      block.startMinute + block.duration
    )}, ${block.status}`
  );
  card.append(copy, actions);
  return card;
}

function makeNowMarker(viewStart, viewEnd) {
  if (selectedDate !== localDateKey()) {
    return null;
  }
  const now = new Date();
  const minute = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  if (minute < viewStart || minute > viewEnd) {
    return null;
  }
  const marker = document.createElement("div");
  marker.className = "timeline-now";
  marker.style.top = `${
    ((minute - viewStart) / state.settings.gridMinutes) * SLOT_HEIGHT
  }px`;
  marker.setAttribute("aria-hidden", "true");
  return marker;
}

function renderTimeline() {
  const allDayBlocks = getDayBlocks();
  const filtered = getFilteredBlocks();
  const hasFilters =
    Boolean(elements.searchInput.value.trim()) || elements.statusFilter.value !== "all";
  const editable = isDateEditable();
  elements.clearFiltersButton.classList.toggle("hidden", !hasFilters);
  elements.timelineEmpty.classList.toggle("hidden", filtered.length > 0);
  elements.timelineScroll.classList.toggle("hidden", filtered.length === 0);
  elements.newBlockButton.disabled = !editable;
  elements.copyYesterdayButton.disabled = !editable;
  elements.saveTemplateButton.disabled = allDayBlocks.length === 0;
  elements.clearDayButton.disabled = allDayBlocks.length === 0;

  if (!filtered.length) {
    elements.emptyTitle.textContent = !editable
      ? "This day is outside local retention."
      : allDayBlocks.length
      ? "No blocks match this view."
      : "This day is still open.";
    elements.emptyCopy.textContent = !editable
      ? `Timebox keeps ${state.settings.retentionDays} past days. Older days are view-only and cannot receive new blocks.`
      : allDayBlocks.length
      ? "Clear the search or status filter to see the full timeline."
      : "Add a block and give one intention a boundary.";
    elements.emptyAddButton.classList.toggle(
      "hidden",
      allDayBlocks.length > 0 || !editable
    );
    elements.overlapNotice.classList.add("hidden");
    return;
  }

  const viewStart = Math.max(
    0,
    Math.min(
      state.settings.dayStart,
      ...allDayBlocks.map(
        (block) =>
          Math.floor(block.startMinute / state.settings.gridMinutes) *
          state.settings.gridMinutes
      )
    )
  );
  const viewEnd = Math.min(
    1_440,
    Math.max(
      state.settings.dayEnd,
      ...allDayBlocks.map(
        (block) =>
          Math.ceil(
            (block.startMinute + block.duration) / state.settings.gridMinutes
          ) * state.settings.gridMinutes
      )
    )
  );
  const totalMinutes = viewEnd - viewStart;
  const slotCount = Math.ceil(totalMinutes / state.settings.gridMinutes);
  const canvasHeight = slotCount * SLOT_HEIGHT;
  elements.timelineCanvas.style.height = `${canvasHeight}px`;
  elements.timelineCanvas.style.minHeight = `${canvasHeight}px`;

  const rulerSlots = [];
  const laneSlots = [];
  for (let index = 0; index <= slotCount; index += 1) {
    const minute = Math.min(
      viewEnd,
      viewStart + index * state.settings.gridMinutes
    );
    rulerSlots.push(makeSlot(minute, index));
    laneSlots.push(makeSlot(minute, index, true));
  }
  elements.timelineRuler.replaceChildren(...rulerSlots);

  const overlapIds = new Set();
  for (const block of allDayBlocks) {
    if (
      allDayBlocks.some(
        (candidate) => candidate.id !== block.id && blocksOverlap(block, candidate)
      )
    ) {
      overlapIds.add(block.id);
    }
  }
  elements.overlapNotice.classList.toggle("hidden", overlapIds.size === 0);
  elements.overlapNotice.textContent = overlapIds.size
    ? `${overlapIds.size} overlapping ${
        overlapIds.size === 1 ? "block is" : "blocks are"
      } deliberately visible. Change the overlap policy in Settings to reject new collisions.`
    : "";

  const cards = assignVisualLanes(filtered).map((item) =>
    makeTimelineBlock(item, overlapIds, viewStart)
  );
  const nowMarker = makeNowMarker(viewStart, viewEnd);
  elements.timelineLane.replaceChildren(
    ...laneSlots,
    ...cards,
    ...(nowMarker ? [nowMarker] : [])
  );
}

function render() {
  applyPreferences();
  renderDayHeading();
  renderDayStats();
  renderWeek();
  renderTemplates();
  renderTimeline();
}

async function persist(nextState, successMessage) {
  const maintained = applyMaintenance(nextState).state;
  state = await saveState(maintained);
  showGlobalError("");
  render();
  if (successMessage) {
    showToast(successMessage);
  }
  return state;
}

function openBlockDialog(block = null) {
  if (!block && !isDateEditable()) {
    showToast(
      `Timebox keeps ${state.settings.retentionDays} past days. Choose a newer day to add a block.`,
      { error: true }
    );
    return;
  }
  setFormError(elements.blockFormError);
  elements.blockForm.reset();
  elements.durationInput.step = String(state.settings.gridMinutes);
  elements.startInput.step = String(state.settings.gridMinutes * 60);
  if (block) {
    elements.blockDialogEyebrow.textContent = "Edit boundary";
    elements.blockDialogTitle.textContent = "Edit time block";
    elements.saveBlockButton.textContent = "Save changes";
    elements.blockIdInput.value = block.id;
    elements.labelInput.value = block.label;
    elements.blockDateInput.value = block.date;
    elements.startInput.value = formatTimeValue(block.startMinute);
    elements.durationInput.value = String(block.duration);
    elements.tagInput.value = block.tag;
    elements.colorInput.value = block.color;
  } else {
    const existing = getDayBlocks();
    const now = new Date();
    const currentMinute = now.getHours() * 60 + now.getMinutes();
    const preferred =
      selectedDate === localDateKey()
        ? Math.ceil(currentMinute / state.settings.gridMinutes) *
          state.settings.gridMinutes
        : state.settings.dayStart;
    const start =
      findAvailableStart(
        state.settings.defaultDuration,
        selectedDate,
        state.settings,
        existing,
        preferred
      ) ?? state.settings.dayStart;
    elements.blockDialogEyebrow.textContent = "New boundary";
    elements.blockDialogTitle.textContent = "Add a time block";
    elements.saveBlockButton.textContent = "Add block";
    elements.blockIdInput.value = "";
    elements.blockDateInput.value = selectedDate;
    elements.startInput.value = formatTimeValue(start);
    elements.durationInput.value = String(state.settings.defaultDuration);
    elements.colorInput.value = "cyan";
  }
  elements.blockDialog.showModal();
  elements.labelInput.focus();
}

function openSettingsDialog() {
  const settings = state.settings;
  setFormError(elements.settingsFormError);
  elements.dayStartInput.value = formatTimeValue(settings.dayStart);
  elements.dayEndInput.value =
    settings.dayEnd === 1_440 ? "23:59" : formatTimeValue(settings.dayEnd);
  elements.gridInput.value = String(settings.gridMinutes);
  elements.defaultDurationInput.value = String(settings.defaultDuration);
  elements.overlapPolicyInput.value = settings.overlapPolicy;
  elements.weekStartsInput.value = settings.weekStarts;
  elements.themeInput.value = settings.theme;
  elements.retentionInput.value = String(settings.retentionDays);
  elements.reminderLeadInput.value = String(settings.reminderLeadMinutes);
  elements.remindersInput.checked = settings.remindersEnabled;
  elements.notificationsInput.checked = settings.notificationsEnabled;
  elements.rolloverInput.checked = settings.rolloverIncomplete;
  elements.reducedMotionInput.checked = settings.reducedMotion;
  elements.settingsDialog.showModal();
}

function confirmAction(title, message, confirmLabel = "Confirm") {
  elements.confirmTitle.textContent = title;
  elements.confirmMessage.textContent = message;
  elements.confirmButton.textContent = confirmLabel;
  elements.confirmDialog.returnValue = "";
  elements.confirmDialog.showModal();
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

async function handleBlockAction(blockId, action) {
  const block = state.blocks.find((candidate) => candidate.id === blockId);
  if (!block) {
    throw new Error("That block no longer exists.");
  }
  if (action === "edit") {
    openBlockDialog(block);
    return;
  }
  if (action === "delete") {
    const confirmed = await confirmAction(
      "Delete this block?",
      `${block.label} will be removed from ${longDateFormatter.format(
        dateAtNoon(block.date)
      )}.`,
      "Delete block"
    );
    if (!confirmed) {
      return;
    }
    await persist(
      { ...state, blocks: state.blocks.filter((candidate) => candidate.id !== block.id) },
      "Block deleted."
    );
    return;
  }
  if (action === "duplicate") {
    const duplicate = duplicateBlock(block, state.settings, state.blocks);
    await persist(
      { ...state, blocks: [...state.blocks, duplicate] },
      "Block duplicated into the next available space."
    );
    return;
  }
  if (action === "shrink" || action === "grow") {
    const delta =
      state.settings.gridMinutes * (action === "grow" ? 1 : -1);
    const duration = block.duration + delta;
    if (duration < 1) {
      throw new Error("A block must keep at least one minute.");
    }
    const updated = updateBlockRecord(
      block,
      { duration },
      state.settings,
      state.blocks
    );
    await persist(
      {
        ...state,
        blocks: state.blocks.map((candidate) =>
          candidate.id === block.id ? updated : candidate
        )
      },
      `${block.label} is now ${formatMinutes(duration)}.`
    );
    return;
  }
  if (action === "complete") {
    const status = block.status === "completed" ? "planned" : "completed";
    const updated = setBlockStatus(block, status);
    await persist(
      {
        ...state,
        blocks: state.blocks.map((candidate) =>
          candidate.id === block.id ? updated : candidate
        )
      },
      status === "completed" ? "Block completed." : "Block reopened."
    );
    return;
  }
  if (action === "skip") {
    const status = block.status === "skipped" ? "planned" : "skipped";
    const updated = setBlockStatus(block, status);
    await persist(
      {
        ...state,
        blocks: state.blocks.map((candidate) =>
          candidate.id === block.id ? updated : candidate
        )
      },
      status === "skipped" ? "Block skipped." : "Block restored."
    );
  }
}

async function applyTemplate(templateId) {
  if (!isDateEditable()) {
    throw new Error(
      `Choose a day inside the ${state.settings.retentionDays}-day retention window.`
    );
  }
  const template = state.templates.find((candidate) => candidate.id === templateId);
  if (!template) {
    throw new Error("That template no longer exists.");
  }
  const { additions, skipped } = instantiateTemplateWithReport(
    template,
    selectedDate,
    state.settings,
    state.blocks
  );
  if (!additions.length) {
    throw new Error("Every template block conflicts with an existing block.");
  }
  await persist(
    { ...state, blocks: [...state.blocks, ...additions] },
    skipped.length
      ? `${additions.length} template ${
          additions.length === 1 ? "block" : "blocks"
        } added; ${skipped.length} skipped for overlaps.`
      : `${template.name} added to this day.`
  );
}

async function deleteTemplate(templateId) {
  const template = state.templates.find((candidate) => candidate.id === templateId);
  if (!template) {
    throw new Error("That template no longer exists.");
  }
  const confirmed = await confirmAction(
    "Delete this template?",
    `${template.name} will be removed. Existing dated blocks will not change.`,
    "Delete template"
  );
  if (!confirmed) {
    return;
  }
  await persist(
    {
      ...state,
      templates: state.templates.filter((candidate) => candidate.id !== template.id)
    },
    "Template deleted."
  );
}

async function exportData() {
  const payload = createExportPayload(state);
  const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `timebox-${localDateKey()}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast("Timebox JSON exported.");
}

async function importFile(file) {
  if (!file) {
    return;
  }
  if (file.size > MAX_IMPORT_BYTES) {
    throw new Error("Choose a Timebox JSON file smaller than 2 MB.");
  }
  let payload;
  try {
    payload = JSON.parse(await file.text());
  } catch {
    throw new Error("The selected file is not valid JSON.");
  }
  const imported = importStatePayload(payload);
  const confirmed = await confirmAction(
    "Replace local Timebox data?",
    `This import contains ${imported.state.blocks.length} blocks and ${imported.state.templates.length} templates. Your current local data will be replaced.`,
    "Import and replace"
  );
  if (!confirmed) {
    return;
  }
  await persist(imported.state);
  selectedDate = localDateKey();
  render();
  const repairCopy = imported.warnings.length
    ? ` ${imported.warnings.length} stored item ${
        imported.warnings.length === 1 ? "notice was" : "notices were"
      } handled.`
    : "";
  showToast(`Timebox data imported.${repairCopy}`);
}

elements.blockForm.addEventListener("submit", (event) => {
  event.preventDefault();
  setFormError(elements.blockFormError);
  const current = state.blocks.find(
    (block) => block.id === elements.blockIdInput.value
  );
  const input = {
    date: elements.blockDateInput.value,
    startMinute: parseTimeValue(elements.startInput.value),
    duration: Number(elements.durationInput.value),
    label: elements.labelInput.value,
    tag: elements.tagInput.value,
    color: elements.colorInput.value
  };
  if (!isDateEditable(input.date)) {
    throw new Error(
      `Choose a date inside the ${state.settings.retentionDays}-day retention window.`
    );
  }
  void (async () => {
    try {
      const block = current
        ? updateBlockRecord(current, input, state.settings, state.blocks)
        : createBlock(input, state.settings, state.blocks);
      const blocks = current
        ? state.blocks.map((candidate) =>
            candidate.id === current.id ? block : candidate
          )
        : [...state.blocks, block];
      selectedDate = block.date;
      await persist(
        { ...state, blocks },
        current ? "Block updated." : "Block added."
      );
      elements.blockDialog.close();
    } catch (error) {
      setFormError(elements.blockFormError, getErrorMessage(error));
    }
  })();
});

elements.settingsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  setFormError(elements.settingsFormError);
  void (async () => {
    try {
      const settings = {
        ...state.settings,
        dayStart: parseTimeValue(elements.dayStartInput.value),
        dayEnd:
          state.settings.dayEnd === 1_440 &&
          elements.dayEndInput.value === "23:59"
            ? 1_440
            : parseTimeValue(elements.dayEndInput.value, {
                allowEndOfDay: true
              }),
        gridMinutes: Number(elements.gridInput.value),
        defaultDuration: Number(elements.defaultDurationInput.value),
        overlapPolicy: elements.overlapPolicyInput.value,
        weekStarts: elements.weekStartsInput.value,
        theme: elements.themeInput.value,
        retentionDays: Number(elements.retentionInput.value),
        reminderLeadMinutes: Number(elements.reminderLeadInput.value),
        remindersEnabled: elements.remindersInput.checked,
        notificationsEnabled: elements.notificationsInput.checked,
        rolloverIncomplete: elements.rolloverInput.checked,
        reducedMotion: elements.reducedMotionInput.checked
      };
      const errors = validateSettings(settings);
      if (settings.defaultDuration > settings.dayEnd - settings.dayStart) {
        errors.push({
          message: "Default duration must fit inside the workday."
        });
      }
      const todayOrdinal = dateKeyToOrdinal(localDateKey());
      const outside = state.blocks.filter((block) => {
        const currentOrFuture = dateKeyToOrdinal(block.date) >= todayOrdinal;
        return (
          currentOrFuture &&
          (block.startMinute < settings.dayStart ||
            block.startMinute + block.duration > settings.dayEnd)
        );
      });
      if (outside.length) {
        errors.push({
          message: `${outside.length} existing ${
            outside.length === 1 ? "block falls" : "blocks fall"
          } outside those workday bounds. Adjust those blocks first.`
        });
      }
      if (errors.length) {
        throw new Error(errors.map((entry) => entry.message).join(" "));
      }
      await persist({ ...state, settings }, "Settings saved.");
      elements.settingsDialog.close();
    } catch (error) {
      setFormError(elements.settingsFormError, getErrorMessage(error));
    }
  })();
});

elements.templateForm.addEventListener("submit", (event) => {
  event.preventDefault();
  setFormError(elements.templateFormError);
  void (async () => {
    try {
      const template = createTemplate(
        elements.templateNameInput.value,
        getDayBlocks()
      );
      await persist(
        { ...state, templates: [...state.templates, template] },
        "Template saved independently from this day."
      );
      elements.templateDialog.close();
    } catch (error) {
      setFormError(elements.templateFormError, getErrorMessage(error));
    }
  })();
});

elements.confirmDialog.addEventListener("close", () => {
  const resolve = confirmResolver;
  confirmResolver = null;
  resolve?.(elements.confirmDialog.returnValue === "confirm");
});

document.addEventListener("click", (event) => {
  const closeButton = event.target.closest("[data-close-dialog]");
  if (closeButton) {
    document.querySelector(`#${closeButton.dataset.closeDialog}`)?.close();
    return;
  }
  const weekDay = event.target.closest(".week-day");
  if (weekDay) {
    selectedDate = weekDay.dataset.date;
    render();
    return;
  }
  const blockAction = event.target.closest(".timeline-block [data-action]");
  if (blockAction) {
    const card = blockAction.closest(".timeline-block");
    void handleBlockAction(card.dataset.blockId, blockAction.dataset.action).catch(
      (error) => showToast(getErrorMessage(error), { error: true })
    );
    return;
  }
  const templateAction = event.target.closest(".template-card [data-action]");
  if (templateAction) {
    const card = templateAction.closest(".template-card");
    const operation =
      templateAction.dataset.action === "apply-template"
        ? applyTemplate(card.dataset.templateId)
        : deleteTemplate(card.dataset.templateId);
    void operation.catch((error) =>
      showToast(getErrorMessage(error), { error: true })
    );
  }
});

elements.previousDayButton.addEventListener("click", () => {
  selectedDate = addDays(selectedDate, -1);
  render();
});
elements.todayButton.addEventListener("click", () => {
  selectedDate = localDateKey();
  render();
});
elements.nextDayButton.addEventListener("click", () => {
  selectedDate = addDays(selectedDate, 1);
  render();
});
elements.newBlockButton.addEventListener("click", () => openBlockDialog());
elements.emptyAddButton.addEventListener("click", () => openBlockDialog());
elements.settingsButton.addEventListener("click", openSettingsDialog);
elements.searchInput.addEventListener("input", renderTimeline);
elements.statusFilter.addEventListener("change", renderTimeline);
elements.clearFiltersButton.addEventListener("click", () => {
  elements.searchInput.value = "";
  elements.statusFilter.value = "all";
  renderTimeline();
});

elements.copyYesterdayButton.addEventListener("click", () => {
  void (async () => {
    try {
      if (!isDateEditable()) {
        throw new Error(
          `Choose a day inside the ${state.settings.retentionDays}-day retention window.`
        );
      }
      const yesterday = addDays(selectedDate, -1);
      const source = getDayBlocks(yesterday);
      if (!source.length) {
        throw new Error("Yesterday has no blocks to copy.");
      }
      const { additions, skipped } = copyBlocksToDateWithReport(
        source,
        selectedDate,
        state.settings,
        state.blocks
      );
      if (!additions.length) {
        throw new Error("Every copied block conflicts with an existing block.");
      }
      await persist(
        { ...state, blocks: [...state.blocks, ...additions] },
        skipped.length
          ? `${additions.length} copied; ${skipped.length} skipped for overlaps.`
          : `${source.length} ${
              source.length === 1 ? "block" : "blocks"
            } copied from yesterday.`
      );
    } catch (error) {
      showToast(getErrorMessage(error), { error: true });
    }
  })();
});

elements.saveTemplateButton.addEventListener("click", () => {
  if (!getDayBlocks().length) {
    showToast("Add at least one block before saving a template.", {
      error: true
    });
    return;
  }
  elements.templateForm.reset();
  setFormError(elements.templateFormError);
  elements.templateNameInput.value = `Plan for ${shortWeekdayFormatter.format(
    dateAtNoon(selectedDate)
  )}`;
  elements.templateDialog.showModal();
  elements.templateNameInput.select();
});

elements.clearDayButton.addEventListener("click", () => {
  void (async () => {
    const blocks = getDayBlocks();
    if (!blocks.length) {
      return;
    }
    const confirmed = await confirmAction(
      "Clear this day?",
      `${blocks.length} ${blocks.length === 1 ? "block" : "blocks"} will be deleted. Templates stay unchanged.`,
      "Clear day"
    );
    if (!confirmed) {
      return;
    }
    await persist(
      {
        ...state,
        blocks: state.blocks.filter((block) => block.date !== selectedDate)
      },
      "Day cleared."
    );
  })().catch((error) =>
    showToast(getErrorMessage(error), { error: true })
  );
});

elements.exportButton.addEventListener("click", () => {
  void exportData().catch((error) =>
    showToast(getErrorMessage(error), { error: true })
  );
});
elements.importButton.addEventListener("click", () => elements.importInput.click());
elements.importInput.addEventListener("change", () => {
  const [file] = elements.importInput.files;
  void importFile(file)
    .catch((error) => showToast(getErrorMessage(error), { error: true }))
    .finally(() => {
      elements.importInput.value = "";
    });
});

document.addEventListener("keydown", (event) => {
  if (!event.altKey || event.defaultPrevented || document.querySelector("dialog[open]")) {
    return;
  }
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    selectedDate = addDays(selectedDate, event.key === "ArrowLeft" ? -1 : 1);
    render();
  }
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    state = sanitizeState(changes[STATE_KEY].newValue);
    render();
  }
});

window.addEventListener("error", (event) => {
  showGlobalError(`Timebox encountered an interface error: ${event.message}`);
});
window.addEventListener("unhandledrejection", (event) => {
  showGlobalError(`Timebox could not finish an operation: ${getErrorMessage(event.reason)}`);
});

async function initialize() {
  try {
    state = await loadState({ maintain: true });
    render();
    setInterval(() => {
      if (selectedDate === localDateKey()) {
        renderTimeline();
      }
    }, 30_000);
  } catch (error) {
    showGlobalError(`Timebox could not load local data: ${getErrorMessage(error)}`);
    for (const button of document.querySelectorAll("button")) {
      button.disabled = true;
    }
  }
}

void initialize();
