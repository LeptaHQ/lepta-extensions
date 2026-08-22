import {
  STATE_KEY,
  formatMinutes,
  getTimelineContext,
  localDateKey,
  sanitizeState
} from "./lib/core.js";
import {
  extensionApi,
  requestState,
  sendStateCommand
} from "./lib/storage.js";

const elements = Object.fromEntries(
  [
    "localDate",
    "localClock",
    "popupError",
    "currentStatus",
    "currentTimeRange",
    "currentHeading",
    "currentTag",
    "countdownLabel",
    "countdown",
    "progressFill",
    "nextHeading",
    "nextDetails",
    "nextBadge",
    "actionTarget",
    "startButton",
    "completeButton",
    "skipButton",
    "openPlannerButton",
    "freeTime"
  ].map((id) => [id, document.querySelector(`#${id}`)])
);

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric"
});
const clockFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit"
});

let state;
let context;
let actionableBlock = null;

function getErrorMessage(error) {
  return error instanceof Error ? error.message : "Timebox could not complete that action.";
}

function showError(message = "") {
  elements.popupError.textContent = message;
  elements.popupError.classList.toggle("hidden", !message);
}

function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  return hours
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(
        seconds
      ).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function rangeLabel(item) {
  return `${clockFormatter.format(new Date(item.startAt))}–${clockFormatter.format(
    new Date(item.endAt)
  )}`;
}

function renderCurrent(now) {
  const current = context.current;
  if (current) {
    const { block, startAt, endAt } = current;
    const elapsed = Math.max(0, now - startAt);
    const duration = Math.max(1, endAt - startAt);
    elements.currentStatus.textContent =
      block.status === "active" ? "In progress" : "Current block";
    elements.currentTimeRange.textContent = rangeLabel(current);
    elements.currentHeading.textContent = block.label;
    elements.currentTag.textContent = block.tag ? `#${block.tag}` : "";
    elements.currentTag.classList.toggle("hidden", !block.tag);
    const overtime = now >= endAt;
    elements.currentStatus.textContent = overtime
      ? "Overtime"
      : block.status === "active"
        ? "In progress"
        : "Current block";
    elements.countdownLabel.textContent = overtime ? "Over by" : "Ends in";
    elements.countdown.textContent = formatCountdown(
      overtime ? now - endAt : endAt - now
    );
    elements.progressFill.style.width = `${Math.min(
      100,
      (elapsed / duration) * 100
    )}%`;
    return;
  }

  elements.currentStatus.textContent = "Open space";
  elements.currentTimeRange.textContent = "";
  elements.currentHeading.textContent =
    context.phase === "before-workday"
      ? `Workday starts at ${clockFormatter.format(
          new Date(context.dayStartAt)
        )}`
      : context.next
        ? "A clear gap before the next block"
        : "The rest of this workday is open";
  elements.currentTag.textContent = "";
  elements.currentTag.classList.add("hidden");
  elements.countdownLabel.textContent =
    context.phase === "before-workday"
      ? "Workday starts in"
      : context.next
        ? "Next block in"
        : "Free time";
  elements.countdown.textContent =
    context.phase === "before-workday"
      ? formatCountdown(context.dayStartAt - now)
      : context.freeUntil
        ? formatCountdown(context.freeUntil - now)
        : "—";
  elements.progressFill.style.width = "0%";
}

function renderNext(now) {
  const next = context.next;
  if (!next) {
    elements.nextHeading.textContent = "Nothing else planned";
    elements.nextDetails.textContent = "Your remaining workday is open.";
    elements.nextBadge.textContent = "Open";
    return;
  }
  elements.nextHeading.textContent = next.block.label;
  elements.nextDetails.textContent = `${rangeLabel(next)}${
    next.block.tag ? ` · #${next.block.tag}` : ""
  }`;
  elements.nextBadge.textContent = formatCountdown(next.startAt - now);
}

function renderActions() {
  actionableBlock = context.current?.block ?? context.next?.block ?? null;
  const hasBlock = Boolean(actionableBlock);
  elements.startButton.disabled =
    !hasBlock || actionableBlock.status === "active";
  elements.completeButton.disabled = !hasBlock;
  elements.skipButton.disabled = !hasBlock;
  elements.actionTarget.textContent = hasBlock
    ? `Actions apply to “${actionableBlock.label}”.`
    : "Add a block in the full planner to use quick actions.";
  elements.startButton.textContent =
    actionableBlock?.status === "active" ? "Started" : "Start";
}

function render() {
  if (!state) {
    return;
  }
  const now = Date.now();
  context = getTimelineContext(state, now);
  document.documentElement.dataset.theme = state.settings.theme;
  document.documentElement.dataset.reducedMotion = String(
    state.settings.reducedMotion
  );
  elements.localDate.textContent = dateFormatter.format(new Date(now));
  elements.localClock.textContent = clockFormatter.format(new Date(now));
  renderCurrent(now);
  renderNext(now);
  renderActions();
  if (context.invalidBlocks.length) {
    showError(
      `${context.invalidBlocks.length} block ${
        context.invalidBlocks.length === 1 ? "uses" : "use"
      } a local time invalid after a clock or time-zone change. Edit it in the planner.`
    );
  } else if (context.boundaryWarnings.length) {
    showError(context.boundaryWarnings[0]);
  }
  elements.freeTime.textContent = context.current
    ? context.current.endAt <= now
      ? `${formatMinutes(
          Math.ceil((now - context.current.endAt) / 60_000)
        )} past the planned end`
      : `${formatMinutes(
          Math.ceil((context.current.endAt - now) / 60_000)
        )} left in this block`
    : context.freeUntil
      ? `${formatMinutes(context.freeMinutes)} free ${
          context.phase === "before-workday" ? "inside the workday" : ""
        }`.trim()
      : "Outside workday hours";
}

async function updateAction(status) {
  if (!actionableBlock) {
    return;
  }
  const response = await sendStateCommand({
    name: "set-status",
    blockId: actionableBlock.id,
    status
  });
  state = response.state;
  showError("");
  render();
}

elements.startButton.addEventListener("click", () => {
  void updateAction("active").catch((error) => showError(getErrorMessage(error)));
});
elements.completeButton.addEventListener("click", () => {
  void updateAction("completed").catch((error) =>
    showError(getErrorMessage(error))
  );
});
elements.skipButton.addEventListener("click", () => {
  void updateAction("skipped").catch((error) => showError(getErrorMessage(error)));
});
elements.openPlannerButton.addEventListener("click", () => {
  void extensionApi.runtime
    .openOptionsPage()
    .then(() => window.close())
    .catch((error) => showError(`Could not open the planner: ${getErrorMessage(error)}`));
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    state = sanitizeState(changes[STATE_KEY].newValue);
    render();
  }
});

window.addEventListener("unhandledrejection", (event) => {
  showError(`Timebox could not finish an operation: ${getErrorMessage(event.reason)}`);
});

async function initialize() {
  try {
    state = (await requestState()).state;
    showError("");
    render();
    setInterval(render, 1_000);
  } catch (error) {
    showError(`Timebox could not load local data: ${getErrorMessage(error)}`);
    for (const button of document.querySelectorAll("button")) {
      button.disabled = true;
    }
  }
}

void initialize();
