let storeConfig = null;

async function loadStoreConfig() {
  const response = await fetch("/api/store-config");
  if (!response.ok) {
    throw new Error(`Store configuration returned ${response.status}.`);
  }
  return response.json();
}

function setCopyStatus(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle("error", isError);
}

async function copyValue(value, statusElement, successMessage) {
  if (!value) {
    setCopyStatus(statusElement, "That value is not available.", true);
    return;
  }

  try {
    await navigator.clipboard.writeText(value);
    setCopyStatus(statusElement, successMessage);
  } catch (error) {
    console.error("Could not copy installation text.", error);
    setCopyStatus(statusElement, "Copy failed. Select the text manually.", true);
  }
}

export async function initializeInstaller() {
  const dialog = document.querySelector("#installDialog");
  const pathValue = document.querySelector("#extensionPath");
  const downloadButton = document.querySelector("#downloadExtensionButton");
  const copyUrlButton = document.querySelector("#copyExtensionsUrlButton");
  const copyStatus = document.querySelector("#copyStatus");
  const closeButtons = dialog.querySelectorAll("[data-close-dialog]");
  try {
    storeConfig = await loadStoreConfig();
  } catch (error) {
    console.error("Could not load local store configuration.", error);
  }

  document.addEventListener("click", (event) => {
    const installButton = event.target.closest("[data-install-extension]");
    if (!installButton) {
      return;
    }

    const selectedExtension = installButton.dataset.installExtension;
    const installConfig = storeConfig?.extensions?.[selectedExtension];
    dialog.style.setProperty(
      "--green",
      installButton.dataset.installAccent ?? "#7cff5b"
    );
    dialog.style.setProperty(
      "--accent-rgb",
      installButton.dataset.installAccentRgb ?? "124 255 91"
    );
    dialog.style.setProperty(
      "--green-soft",
      `rgb(${installButton.dataset.installAccentRgb ?? "124 255 91"} / 0.1)`
    );

    if (installConfig?.chromeWebStoreUrl) {
      window.location.assign(installConfig.chromeWebStoreUrl);
      return;
    }

    const downloadUrl =
      installConfig?.downloadUrl ?? `./downloads/${selectedExtension}.zip`;
    const downloadName =
      new URL(downloadUrl, location.href).pathname.split("/").pop() ??
      `${selectedExtension}.zip`;
    pathValue.textContent = downloadName;
    downloadButton.href = downloadUrl;
    downloadButton.download = downloadName;
    setCopyStatus(
      copyStatus,
      "Keep the extracted folder after installation; Chrome loads the extension from it."
    );
    dialog.showModal();
  });

  copyUrlButton.addEventListener("click", () => {
    void copyValue(
      "chrome://extensions",
      copyStatus,
      "chrome://extensions copied."
    );
  });

  closeButtons.forEach((button) => {
    button.addEventListener("click", () => dialog.close());
  });

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
}
