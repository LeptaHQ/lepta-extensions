import { extensions } from "./catalog.js";
import { initializeInstaller } from "./install.js";

function createBadge(label) {
  const badge = document.createElement("span");
  badge.className = "listing-badge";
  badge.textContent = label;
  return badge;
}

function createExtensionCard(extension) {
  const article = document.createElement("article");
  article.className = "extension-card";
  article.style.setProperty("--green", extension.accent);
  article.style.setProperty("--accent-rgb", extension.accentRgb);

  const visual = document.createElement("a");
  visual.className = "card-visual";
  visual.href = extension.detailUrl;
  visual.setAttribute("aria-label", `View ${extension.name}`);

  const screenshot = document.createElement("img");
  screenshot.src = extension.preview;
  screenshot.alt = extension.previewAlt;
  visual.append(screenshot);

  const content = document.createElement("div");
  content.className = "card-content";

  const meta = document.createElement("div");
  meta.className = "card-meta";
  meta.append(createBadge(extension.category), createBadge(`v${extension.version}`));

  const identity = document.createElement("div");
  identity.className = "card-identity";

  const icon = document.createElement("img");
  icon.src = extension.icon;
  icon.alt = "";

  const titleGroup = document.createElement("div");
  const title = document.createElement("h3");
  title.textContent = extension.name;
  const tagline = document.createElement("p");
  tagline.textContent = extension.tagline;
  titleGroup.append(title, tagline);
  identity.append(icon, titleGroup);

  const description = document.createElement("p");
  description.className = "card-description";
  description.textContent = extension.description;

  const actions = document.createElement("div");
  actions.className = "card-actions";

  const detailLink = document.createElement("a");
  detailLink.className = "button secondary";
  detailLink.href = extension.detailUrl;
  detailLink.textContent = "View details";

  const installButton = document.createElement("button");
  installButton.className = "button primary";
  installButton.type = "button";
  installButton.dataset.installExtension = extension.id;
  installButton.dataset.installAccent = extension.accent;
  installButton.dataset.installAccentRgb = extension.accentRgb;
  installButton.textContent = "Add to Browser";

  actions.append(detailLink, installButton);
  content.append(meta, identity, description, actions);
  article.append(visual, content);
  return article;
}

const extensionGrid = document.querySelector("#extensionGrid");
const catalogSearch = document.querySelector("#catalogSearch");
const categoryFilter = document.querySelector("#categoryFilter");
const catalogResults = document.querySelector("#catalogResults");
const catalogEmpty = document.querySelector("#catalogEmpty");

for (const category of [...new Set(extensions.map(({ category }) => category))].sort(
  (left, right) => left.localeCompare(right)
)) {
  const option = document.createElement("option");
  option.value = category;
  option.textContent = category;
  categoryFilter.append(option);
}

function matchesSearch(extension, query) {
  if (!query) {
    return true;
  }

  const searchable = [
    extension.name,
    extension.category,
    extension.tagline,
    extension.description,
    ...extension.badges,
    ...extension.features.flatMap(({ title, description }) => [
      title,
      description
    ])
  ]
    .join(" ")
    .toLowerCase();
  return searchable.includes(query);
}

function renderCatalog() {
  const query = catalogSearch.value.trim().toLowerCase();
  const category = categoryFilter.value;
  const visibleExtensions = extensions.filter(
    (extension) =>
      (!category || extension.category === category) &&
      matchesSearch(extension, query)
  );

  extensionGrid.replaceChildren(
    ...visibleExtensions.map(createExtensionCard)
  );
  catalogEmpty.hidden = visibleExtensions.length !== 0;
  catalogResults.textContent = `${visibleExtensions.length} of ${
    extensions.length
  } ${extensions.length === 1 ? "extension" : "extensions"}`;
}

catalogSearch.addEventListener("input", renderCatalog);
categoryFilter.addEventListener("change", renderCatalog);
renderCatalog();
document.querySelector("#extensionCount").textContent = String(extensions.length);
document.querySelector("#extensionNoun").textContent =
  extensions.length === 1 ? "extension" : "extensions";
document.querySelector("#collectionCount").textContent = String(
  extensions.length
).padStart(2, "0");

void initializeInstaller();
