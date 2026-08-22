import { getExtension } from "./catalog.js";
import { initializeInstaller } from "./install.js";

function renderNotFound() {
  const main = document.querySelector("#detailMain");
  const message = document.createElement("section");
  message.className = "not-found";

  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "Not found";

  const heading = document.createElement("h1");
  heading.textContent = "That extension is not in the collection.";

  const link = document.createElement("a");
  link.className = "button primary";
  link.href = "./";
  link.textContent = "Browse extensions";

  message.append(eyebrow, heading, link);
  main.replaceChildren(message);
}

function renderExtension(extension) {
  document.title = `${extension.name} — Lepta Extensions`;
  document.querySelector("#detailIcon").src = extension.icon;
  document.querySelector("#detailName").textContent = extension.name;
  document.querySelector("#detailStatus").textContent = extension.status;
  document.querySelector("#detailTagline").textContent = extension.tagline;
  document.querySelector("#detailDescription").textContent =
    extension.description;
  document.querySelector("#detailVersion").textContent =
    `Version ${extension.version}`;
  document.querySelector("#detailInstallButton").dataset.installExtension =
    extension.id;

  const preview = document.querySelector("#detailPreview");
  preview.src = extension.preview;
  preview.alt = `${extension.name} settings`;

  const blockedPreview = document.querySelector("#blockedPreview");
  blockedPreview.src = extension.blockedPreview;
  blockedPreview.alt = `${extension.name} blocked website screen`;

  const badges = extension.badges.map((label) => {
    const badge = document.createElement("span");
    badge.textContent = label;
    return badge;
  });
  document.querySelector("#detailBadges").replaceChildren(...badges);

  const features = extension.features.map((feature, index) => {
    const article = document.createElement("article");
    const number = document.createElement("span");
    number.textContent = String(index + 1).padStart(2, "0");
    const title = document.createElement("h3");
    title.textContent = feature.title;
    const description = document.createElement("p");
    description.textContent = feature.description;
    article.append(number, title, description);
    return article;
  });
  document.querySelector("#featureGrid").replaceChildren(...features);

  const permissions = extension.permissions.map((permission) => {
    const row = document.createElement("article");
    const name = document.createElement("strong");
    name.textContent = permission.name;
    const reason = document.createElement("p");
    reason.textContent = permission.reason;
    row.append(name, reason);
    return row;
  });
  document.querySelector("#permissionList").replaceChildren(...permissions);
}

const extensionId = new URLSearchParams(window.location.search).get("id");
const extension = getExtension(extensionId);

if (extension) {
  renderExtension(extension);
  void initializeInstaller();
} else {
  renderNotFound();
}
