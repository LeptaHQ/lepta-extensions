export const extensions = Object.freeze([
  {
    id: "touch-grass",
    name: "Touch Grass",
    version: "1.0.0",
    category: "Focus",
    status: "Available",
    tagline: "Block the feed. Go live your life.",
    description:
      "A deliberate website blocker with per-site messages, fixed-day boundaries, automatic expiry, and a calm way back to what matters.",
    icon: "./assets/touch-grass-logo.svg",
    preview: "./assets/touch-grass-options.png",
    blockedPreview: "./assets/touch-grass-blocked.png",
    detailUrl: "./detail.html?id=touch-grass",
    badges: ["Manifest V3", "Local-first", "No tracking"],
    features: [
      {
        title: "Timed boundaries",
        description:
          "Block any site for a specific number of days. Access returns automatically when the timer ends."
      },
      {
        title: "Messages that work",
        description:
          "Choose a prompt or write a different message for every site you want to avoid."
      },
      {
        title: "Quiet by design",
        description:
          "A bold interruption, guided breathing reset, and no feeds, streaks, accounts, or noise."
      }
    ],
    permissions: [
      {
        name: "Website access",
        reason: "Applies your blocking rules to the domains you choose."
      },
      {
        name: "Storage",
        reason: "Keeps your site list and messages locally in your browser."
      },
      {
        name: "Alarms",
        reason: "Ends timed blocks and global pauses automatically."
      },
      {
        name: "Tabs",
        reason: "Adds the current website and closes a blocked tab when requested."
      }
    ]
  }
]);

export function getExtension(extensionId) {
  return extensions.find((extension) => extension.id === extensionId) ?? null;
}
