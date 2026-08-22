import {
  TimeboxValidationError,
  applyMaintenance,
  copyBlocksToDateWithReport,
  createBlock,
  createTemplate,
  dateKeyToOrdinal,
  duplicateBlock,
  getBlocksForDate,
  instantiateTemplateWithReport,
  localDateKey,
  sanitizeState,
  setBlockStatus,
  updateBlockRecord,
  validateBlock,
  validateSettings
} from "./core.js";

function requireBlock(state, blockId) {
  const block = state.blocks.find((candidate) => candidate.id === blockId);
  if (!block) {
    throw new Error("That block no longer exists.");
  }
  return block;
}

function requireTemplate(state, templateId) {
  const template = state.templates.find(
    (candidate) => candidate.id === templateId
  );
  if (!template) {
    throw new Error("That template no longer exists.");
  }
  return template;
}

function assertEditableDate(state, date, now) {
  const cutoff =
    dateKeyToOrdinal(localDateKey(now)) - state.settings.retentionDays;
  if (dateKeyToOrdinal(date) < cutoff) {
    throw new Error(
      `Choose a date inside the ${state.settings.retentionDays}-day retention window.`
    );
  }
}

function replaceBlock(state, block) {
  state.blocks = state.blocks.map((candidate) =>
    candidate.id === block.id ? block : candidate
  );
}

function assertRestorable(state, block) {
  const validation = validateBlock(
    block,
    state.settings,
    state.blocks,
    block.id
  );
  if (!validation.valid) {
    throw new TimeboxValidationError(validation.errors);
  }
}

export function applyStateCommand(
  inputState,
  command,
  { now = Date.now(), idFactory } = {}
) {
  const state = sanitizeState(inputState, { now });
  let result = {};

  switch (command?.name) {
    case "save-block": {
      assertEditableDate(state, command.input?.date, now);
      const current = command.blockId
        ? requireBlock(state, command.blockId)
        : null;
      const block = current
        ? updateBlockRecord(
            current,
            command.input,
            state.settings,
            state.blocks,
            { now }
          )
        : createBlock(command.input, state.settings, state.blocks, {
            now,
            idFactory
          });
      if (current) {
        replaceBlock(state, block);
      } else {
        state.blocks.push(block);
      }
      result = { block, created: !current };
      break;
    }
    case "delete-block": {
      requireBlock(state, command.blockId);
      state.blocks = state.blocks.filter(
        (candidate) => candidate.id !== command.blockId
      );
      result = { blockId: command.blockId };
      break;
    }
    case "duplicate-block": {
      const source = requireBlock(state, command.blockId);
      assertEditableDate(state, source.date, now);
      const block = duplicateBlock(source, state.settings, state.blocks, {
        now,
        idFactory
      });
      state.blocks.push(block);
      result = { block };
      break;
    }
    case "resize-block": {
      const current = requireBlock(state, command.blockId);
      const direction = command.direction === "grow" ? 1 : -1;
      const duration =
        current.duration + direction * state.settings.gridMinutes;
      if (!Number.isInteger(duration) || duration < 1) {
        throw new Error("A block must keep at least one minute.");
      }
      const block = updateBlockRecord(
        current,
        { duration },
        state.settings,
        state.blocks,
        { now }
      );
      replaceBlock(state, block);
      result = { block };
      break;
    }
    case "set-status": {
      const current = requireBlock(state, command.blockId);
      const block = setBlockStatus(current, command.status, now);
      if (command.status === "planned") {
        assertRestorable(state, block);
      }
      replaceBlock(state, block);
      result = { block };
      break;
    }
    case "save-template": {
      assertEditableDate(state, command.date, now);
      const template = createTemplate(
        command.templateName,
        getBlocksForDate(state.blocks, command.date),
        { now, idFactory }
      );
      state.templates.push(template);
      result = { template };
      break;
    }
    case "delete-template": {
      requireTemplate(state, command.templateId);
      state.templates = state.templates.filter(
        (candidate) => candidate.id !== command.templateId
      );
      result = { templateId: command.templateId };
      break;
    }
    case "apply-template": {
      assertEditableDate(state, command.date, now);
      const template = requireTemplate(state, command.templateId);
      const report = instantiateTemplateWithReport(
        template,
        command.date,
        state.settings,
        state.blocks,
        { now, idFactory }
      );
      if (!report.additions.length) {
        throw new Error("Every template block conflicts with an existing block.");
      }
      state.blocks.push(...report.additions);
      result = {
        added: report.additions.length,
        skipped: report.skipped.length,
        templateName: template.name
      };
      break;
    }
    case "copy-day": {
      assertEditableDate(state, command.targetDate, now);
      const source = getBlocksForDate(state.blocks, command.sourceDate);
      if (!source.length) {
        throw new Error("The source day has no blocks to copy.");
      }
      const report = copyBlocksToDateWithReport(
        source,
        command.targetDate,
        state.settings,
        state.blocks,
        { now, idFactory }
      );
      if (!report.additions.length) {
        throw new Error("Every copied block conflicts with an existing block.");
      }
      state.blocks.push(...report.additions);
      result = {
        added: report.additions.length,
        skipped: report.skipped.length
      };
      break;
    }
    case "clear-day": {
      state.blocks = state.blocks.filter(
        (block) => block.date !== command.date
      );
      result = { date: command.date };
      break;
    }
    case "update-settings": {
      const settings = { ...command.settings };
      const errors = validateSettings(settings);
      if (settings.defaultDuration > settings.dayEnd - settings.dayStart) {
        errors.push({
          message: "Default duration must fit inside the workday."
        });
      }
      const today = dateKeyToOrdinal(localDateKey(now));
      const outside = state.blocks.filter((block) => {
        const currentOrFuture = dateKeyToOrdinal(block.date) >= today;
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
        throw new TimeboxValidationError(errors);
      }
      state.settings = settings;
      result = { settings };
      break;
    }
    case "replace-state": {
      const replacement = sanitizeState(command.state, { now });
      const maintained = applyMaintenance(replacement, now, { idFactory });
      return {
        state: maintained.state,
        result: {
          blockCount: maintained.state.blocks.length,
          templateCount: maintained.state.templates.length
        }
      };
    }
    default:
      throw new Error("Timebox received an unknown state command.");
  }

  state.meta.updatedAt = now;
  return { state, result };
}

export function createSerializedStateProcessor({
  load,
  save,
  now = () => Date.now(),
  idFactory
}) {
  let queue = Promise.resolve();

  return function process(command) {
    const operation = queue.then(async () => {
      const timestamp = now();
      const loaded = await load();
      const loadedJson = JSON.stringify(loaded);
      let state = applyMaintenance(loaded, timestamp, { idFactory }).state;
      let result = {};
      const mutates =
        command?.name !== "get-state" && command?.name !== "maintenance";

      if (mutates) {
        const applied = applyStateCommand(state, command, {
          now: timestamp,
          idFactory
        });
        state = applyMaintenance(applied.state, timestamp, { idFactory }).state;
        result = applied.result;
      }

      if (mutates || JSON.stringify(state) !== loadedJson) {
        state = await save(state, timestamp);
      }
      return { state, result };
    });
    queue = operation.catch(() => undefined);
    return operation;
  };
}

export function serializeCommandError(error) {
  return {
    name: error?.name ?? "Error",
    message:
      error instanceof Error
        ? error.message
        : "Timebox could not complete that action.",
    errors: Array.isArray(error?.errors) ? error.errors : []
  };
}
