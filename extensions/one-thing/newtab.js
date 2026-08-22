import {
  STATE_KEY,
  canUndoCompletion,
  formatTimer,
  sanitizeState
} from "./lib/core.js";
import {
  dispatchStateAction,
  extensionApi
} from "./lib/storage.js";

const elements = {
  blankView: document.querySelector("#blankView"),
  activeView: document.querySelector("#activeView"),
  completedView: document.querySelector("#completedView"),
  loadError: document.querySelector("#loadError"),
  loadErrorMessage: document.querySelector("#loadErrorMessage"),
  dateTime: document.querySelector("#dateTime"),
  dateLabel: document.querySelector("#dateLabel"),
  clockLabel: document.querySelector("#clockLabel"),
  chooseThingButton: document.querySelector("#chooseThingButton"),
  deadlineLabel: document.querySelector("#deadlineLabel"),
  priorityTitle: document.querySelector("#priorityTitle"),
  priorityWhy: document.querySelector("#priorityWhy"),
  completeButton: document.querySelector("#completeButton"),
  editButton: document.querySelector("#editButton"),
  replaceButton: document.querySelector("#replaceButton"),
  completedTitle: document.querySelector("#completedTitle"),
  nextThingButton: document.querySelector("#nextThingButton"),
  undoButton: document.querySelector("#undoButton"),
  undoCountdown: document.querySelector("#undoCountdown"),
  timerCard: document.querySelector("#timerCard"),
  timerStatus: document.querySelector("#timerStatus"),
  timerDisplay: document.querySelector("#timerDisplay"),
  focusModeButton: document.querySelector("#focusModeButton"),
  breakModeButton: document.querySelector("#breakModeButton"),
  timerMainButton: document.querySelector("#timerMainButton"),
  timerResetButton: document.querySelector("#timerResetButton"),
  quickLinks: document.querySelector("#quickLinks"),
  priorityDialog: document.querySelector("#priorityDialog"),
  priorityForm: document.querySelector("#priorityForm"),
  priorityDialogEyebrow: document.querySelector("#priorityDialogEyebrow"),
  priorityDialogTitle: document.querySelector("#priorityDialogTitle"),
  priorityDialogCopy: document.querySelector("#priorityDialogCopy"),
  closePriorityDialog: document.querySelector("#closePriorityDialog"),
  cancelPriorityButton: document.querySelector("#cancelPriorityButton"),
  savePriorityButton: document.querySelector("#savePriorityButton"),
  replacementNote: document.querySelector("#replacementNote"),
  thingTitle: document.querySelector("#thingTitle"),
  thingWhy: document.querySelector("#thingWhy"),
  titleCount: document.querySelector("#titleCount"),
  rolloverDialog: document.querySelector("#rolloverDialog"),
  rolloverPriority: document.querySelector("#rolloverPriority"),
  carryRolloverButton: document.querySelector("#carryRolloverButton"),
  archiveRolloverButton: document.querySelector("#archiveRolloverButton"),
  toast: document.querySelector("#toast")
};

let state;
let formMode = "create";
let selectedTimerMode = "focus";
let toastTimeout;
let finishingTimer = false;
let audioContext;
let lastChimedAt = null;
let suggestedForFinishedAt = null;

function showToast(message, error = false) {
  clearTimeout(toastTimeout);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", error);
  elements.toast.classList.add("visible");
  toastTimeout = setTimeout(() => {
    elements.toast.classList.remove("visible");
  }, 3000);
}

function showLoadError(error) {
  console.error("One Thing could not initialize the new tab.", error);
  elements.blankView.hidden = true;
  elements.activeView.hidden = true;
  elements.completedView.hidden = true;
  elements.loadError.hidden = false;
  elements.loadErrorMessage.textContent =
    error instanceof Error ? error.message : "Refresh this tab to try again.";
}

function applyAppearance(settings) {
  document.documentElement.dataset.theme = settings.theme;
  document.documentElement.dataset.accent = settings.accent;
  document.documentElement.dataset.motion = settings.motion;
}

function renderDateTime(now = new Date()) {
  if (!state) {
    return;
  }

  elements.dateTime.hidden = !state.settings.showDate && !state.settings.showClock;
  elements.dateLabel.hidden = !state.settings.showDate;
  elements.clockLabel.hidden = !state.settings.showClock;
  elements.dateLabel.textContent = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric"
  }).format(now);
  elements.dateLabel.dateTime = now.toISOString();
  elements.clockLabel.textContent = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  }).format(now);
  elements.clockLabel.dateTime = now.toISOString();
}

function renderQuickLinks() {
  const links = state.settings.quickLinks.map((link) => {
    const anchor = document.createElement("a");
    anchor.className = "quick-link";
    anchor.href = link.url;
    anchor.textContent = link.label;
    anchor.dataset.initial = link.label.slice(0, 1).toUpperCase();
    anchor.rel = "noreferrer";
    return anchor;
  });
  elements.quickLinks.replaceChildren(...links);
  elements.quickLinks.hidden = links.length === 0;
}

function timerModeLabel(mode) {
  return mode === "break" ? "break" : "focus";
}

function renderTimer(now = Date.now()) {
  const timer = state.timer;
  const isActive = ["running", "paused"].includes(timer.status);
  if (isActive) {
    selectedTimerMode = timer.mode;
  } else if (
    timer.status === "finished" &&
    suggestedForFinishedAt !== timer.finishedAt
  ) {
    selectedTimerMode = timer.mode === "focus" ? "break" : "focus";
    suggestedForFinishedAt = timer.finishedAt;
  }

  const defaultMinutes =
    selectedTimerMode === "focus"
      ? state.settings.timer.focusMinutes
      : state.settings.timer.breakMinutes;
  elements.timerDisplay.textContent =
    timer.status === "idle"
      ? `${String(defaultMinutes).padStart(2, "0")}:00`
      : formatTimer(timer, now);
  elements.timerCard.classList.toggle("finished", timer.status === "finished");
  elements.focusModeButton.classList.toggle("selected", selectedTimerMode === "focus");
  elements.breakModeButton.classList.toggle("selected", selectedTimerMode === "break");
  elements.focusModeButton.disabled = isActive;
  elements.breakModeButton.disabled = isActive;
  elements.timerResetButton.hidden = timer.status === "idle";

  if (timer.status === "running") {
    elements.timerStatus.textContent = `${timerModeLabel(timer.mode)} in progress`;
    elements.timerMainButton.textContent = "Pause";
  } else if (timer.status === "paused") {
    elements.timerStatus.textContent = `${timerModeLabel(timer.mode)} paused`;
    elements.timerMainButton.textContent = "Resume";
  } else if (timer.status === "finished") {
    elements.timerStatus.textContent = `${timerModeLabel(timer.mode)} complete`;
    elements.timerMainButton.textContent = `Start ${timerModeLabel(selectedTimerMode)}`;
  } else {
    elements.timerStatus.textContent = "Ready when you are";
    elements.timerMainButton.textContent = `Start ${timerModeLabel(selectedTimerMode)}`;
  }
}

function renderUndo(now = Date.now()) {
  const canUndo = canUndoCompletion(state, now);
  elements.undoButton.hidden = !canUndo;
  if (canUndo) {
    const seconds = Math.max(0, Math.ceil((state.current.undoUntil - now) / 1000));
    elements.undoCountdown.textContent = `· ${seconds}s`;
  }
}

function renderRollover() {
  const pending = state.rollover.pending;
  if (pending && state.current) {
    elements.rolloverPriority.textContent = state.current.title;
    if (!elements.rolloverDialog.open) {
      elements.rolloverDialog.showModal();
    }
  } else if (elements.rolloverDialog.open) {
    elements.rolloverDialog.close();
  }
}

function render(now = Date.now()) {
  applyAppearance(state.settings);
  renderDateTime(new Date(now));
  renderQuickLinks();
  renderRollover();

  const current = state.current;
  const blank = !current;
  const completed = Boolean(current?.completedAt);
  elements.blankView.hidden = !blank;
  elements.activeView.hidden = blank || completed;
  elements.completedView.hidden = !completed;
  elements.loadError.hidden = true;

  if (blank) {
    return;
  }

  if (completed) {
    elements.completedTitle.textContent = current.title;
    renderUndo(now);
    return;
  }

  elements.priorityTitle.textContent = current.title;
  elements.priorityWhy.textContent = current.why;
  elements.priorityWhy.hidden = !current.why;
  elements.deadlineLabel.textContent =
    current.deadline === "today" ? "For today" : "No deadline";
  elements.timerCard.hidden = !state.settings.showTimer;
  renderTimer(now);
}

async function persist(action, message) {
  state = await dispatchStateAction(action);
  render();
  if (message) {
    showToast(message);
  }
}

function formValues() {
  const formData = new FormData(elements.priorityForm);
  return {
    title: formData.get("title"),
    why: formData.get("why"),
    deadline: formData.get("deadline")
  };
}

function setDeadlineChoice(deadline) {
  const choice = elements.priorityForm.querySelector(
    `input[name="deadline"][value="${deadline}"]`
  );
  if (choice) {
    choice.checked = true;
  }
}

function openPriorityDialog(mode) {
  formMode = mode;
  const current = state.current;
  const isEdit = mode === "edit";
  const isReplacingActive = mode === "replace" && current && !current.completedAt;

  elements.priorityForm.reset();
  elements.thingTitle.value = isEdit ? current.title : "";
  elements.thingWhy.value = isEdit ? current.why : "";
  setDeadlineChoice(isEdit ? current.deadline : "today");
  elements.titleCount.textContent = String(elements.thingTitle.value.length);
  elements.replacementNote.hidden = !isReplacingActive;

  if (isEdit) {
    elements.priorityDialogEyebrow.textContent = "Refine the priority";
    elements.priorityDialogTitle.textContent = "Edit your one thing";
    elements.priorityDialogCopy.textContent =
      "Keep the same commitment, with clearer words.";
    elements.savePriorityButton.textContent = "Save changes";
  } else if (isReplacingActive) {
    elements.priorityDialogEyebrow.textContent = "Change direction";
    elements.priorityDialogTitle.textContent = "Replace your one thing";
    elements.priorityDialogCopy.textContent =
      "Choose deliberately. The current priority will not disappear.";
    elements.savePriorityButton.textContent = "Replace this priority";
  } else {
    elements.priorityDialogEyebrow.textContent = "Choose deliberately";
    elements.priorityDialogTitle.textContent = "What is the one thing?";
    elements.priorityDialogCopy.textContent =
      "Give your attention a clear destination.";
    elements.savePriorityButton.textContent = "Set my one thing";
  }

  elements.priorityDialog.showModal();
  requestAnimationFrame(() => elements.thingTitle.focus());
}

function closePriorityDialog() {
  if (elements.priorityDialog.open) {
    elements.priorityDialog.close();
  }
}

async function handlePrioritySubmit(event) {
  event.preventDefault();
  elements.savePriorityButton.disabled = true;
  try {
    const input = formValues();
    const action =
      formMode === "edit"
        ? {
            type: "priority-edit",
            priorityId: state.current.id,
            input
          }
        : formMode === "replace"
          ? {
              type: "priority-replace",
              priorityId: state.current.id,
              input
            }
          : { type: "priority-create", input };
    await persist(action);
    closePriorityDialog();
  } catch (error) {
    showToast(error.message, true);
  } finally {
    elements.savePriorityButton.disabled = false;
  }
}

async function handleTransition(action, message) {
  try {
    await persist(action, message);
  } catch (error) {
    showToast(error.message, true);
  }
}

function prepareAudio() {
  if (!state.settings.timer.sound || audioContext) {
    return;
  }
  const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (AudioContext) {
    audioContext = new AudioContext();
  }
}

function playTimerChime() {
  const finishedAt = state.timer.finishedAt;
  if (
    !state.settings.timer.sound ||
    !audioContext ||
    !Number.isFinite(finishedAt) ||
    lastChimedAt === finishedAt
  ) {
    return;
  }
  lastChimedAt = finishedAt;
  void audioContext.resume().then(() => {
    const start = audioContext.currentTime;
    for (const [index, frequency] of [523.25, 659.25].entries()) {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + index * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.12, start + index * 0.16 + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + index * 0.16 + 0.28);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start(start + index * 0.16);
      oscillator.stop(start + index * 0.16 + 0.3);
    }
  }).catch((error) => {
    console.warn("One Thing could not play the timer sound.", error);
  });
}

async function completeElapsedTimer() {
  if (
    finishingTimer ||
    state.timer.status !== "running" ||
    state.timer.endsAt > Date.now()
  ) {
    return;
  }

  finishingTimer = true;
  try {
    await persist({
      type: "timer-finish",
      priorityId: state.current.id,
      endsAt: state.timer.endsAt
    });
    playTimerChime();
  } catch (error) {
    showToast(error.message, true);
  } finally {
    finishingTimer = false;
  }
}

elements.chooseThingButton.addEventListener("click", () => {
  openPriorityDialog("create");
});
elements.editButton.addEventListener("click", () => {
  openPriorityDialog("edit");
});
elements.replaceButton.addEventListener("click", () => {
  openPriorityDialog("replace");
});
elements.nextThingButton.addEventListener("click", () => {
  openPriorityDialog("replace");
});
elements.closePriorityDialog.addEventListener("click", closePriorityDialog);
elements.cancelPriorityButton.addEventListener("click", closePriorityDialog);
elements.priorityForm.addEventListener("submit", handlePrioritySubmit);
elements.thingTitle.addEventListener("input", () => {
  elements.titleCount.textContent = String(elements.thingTitle.value.length);
});

elements.priorityDialog.addEventListener("click", (event) => {
  if (event.target === elements.priorityDialog) {
    closePriorityDialog();
  }
});

elements.rolloverDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
});

elements.completeButton.addEventListener("click", () => {
  void handleTransition(
    {
      type: "priority-complete",
      priorityId: state.current.id
    },
    "Complete."
  );
});

elements.undoButton.addEventListener("click", () => {
  void handleTransition(
    {
      type: "priority-undo",
      priorityId: state.current.id
    },
    "Completion undone."
  );
});

elements.carryRolloverButton.addEventListener("click", () => {
  void handleTransition(
    {
      type: "rollover-resolve",
      priorityId: state.current.id,
      decision: "carry"
    },
    "Carried forward for today."
  );
});

elements.archiveRolloverButton.addEventListener("click", () => {
  void handleTransition(
    {
      type: "rollover-resolve",
      priorityId: state.current.id,
      decision: "archive"
    },
    "Yesterday's priority moved to history."
  );
});

elements.focusModeButton.addEventListener("click", () => {
  selectedTimerMode = "focus";
  renderTimer();
});

elements.breakModeButton.addEventListener("click", () => {
  selectedTimerMode = "break";
  renderTimer();
});

elements.timerMainButton.addEventListener("click", () => {
  prepareAudio();
  let action;
  if (state.timer.status === "running") {
    action = {
      type: "timer-pause",
      priorityId: state.current.id,
      startedAt: state.timer.startedAt
    };
  } else if (state.timer.status === "paused") {
    action = {
      type: "timer-resume",
      priorityId: state.current.id,
      startedAt: state.timer.startedAt
    };
  } else {
    action = {
      type: "timer-start",
      priorityId: state.current.id,
      mode: selectedTimerMode,
      status: state.timer.status,
      startedAt: state.timer.startedAt
    };
  }
  void handleTransition(action);
});

elements.timerResetButton.addEventListener("click", () => {
  void handleTransition(
    {
      type: "timer-reset",
      priorityId: state.current.id,
      startedAt: state.timer.startedAt
    },
    "Timer reset."
  );
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STATE_KEY]?.newValue) {
    return;
  }

  const previousStatus = state?.timer.status;
  state = sanitizeState(changes[STATE_KEY].newValue);
  render();
  if (previousStatus === "running" && state.timer.status === "finished") {
    playTimerChime();
  }
});

async function initialize() {
  state = await dispatchStateAction({ type: "reconcile" });
  render();

  setInterval(() => {
    renderDateTime();
    if (state.current?.completedAt) {
      renderUndo();
    }
    if (state.timer.status === "running") {
      renderTimer();
      void completeElapsedTimer();
    }
  }, 500);
}

initialize().catch(showLoadError);
