export function createSingleFlight() {
  let active = false;

  return async function runSingleFlight(operation) {
    if (active) {
      return { accepted: false, value: undefined };
    }

    active = true;
    try {
      return { accepted: true, value: await operation() };
    } finally {
      active = false;
    }
  };
}

export function clearValueIfUnchanged(control, submittedValue) {
  if (control.value !== submittedValue) {
    return false;
  }

  control.value = "";
  return true;
}
