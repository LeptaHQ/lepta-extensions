export function createPriorityFormAction(mode, input, openedPriorityId) {
  if (mode === "create") {
    return { type: "priority-create", input };
  }

  if (!openedPriorityId) {
    throw new Error("The priority changed. Review the current state and try again.");
  }

  if (mode === "edit") {
    return {
      type: "priority-edit",
      priorityId: openedPriorityId,
      input
    };
  }

  if (mode === "replace") {
    return {
      type: "priority-replace",
      priorityId: openedPriorityId,
      input
    };
  }

  throw new Error("One Thing does not recognize that priority form.");
}
