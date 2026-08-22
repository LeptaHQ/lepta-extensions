export const extensions = Object.freeze([
  {
    id: "touch-grass",
    name: "Touch Grass",
    version: "1.0.0",
    category: "Focus",
    status: "Available",
    accent: "#7cff5b",
    accentRgb: "124 255 91",
    tagline: "Block the feed. Go live your life.",
    description:
      "A deliberate website blocker with per-site messages, fixed-day boundaries, automatic expiry, and a calm way back to what matters.",
    icon: "./assets/touch-grass-logo.svg",
    preview: "./assets/touch-grass-options.png",
    blockedPreview: "./assets/touch-grass-blocked.png",
    previewLabel: "Touch Grass settings",
    previewAlt: "Touch Grass site manager",
    blockedPreviewAlt: "A website interrupted by Touch Grass",
    showcase: {
      eyebrow: "A deliberate interruption",
      title: "Your boundary should feel unmistakable.",
      description:
        "Instead of a broken page or a guilt trip, Touch Grass gives you the message you chose and a clean way back to your day."
    },
    trustDescription:
      "Touch Grass has no account, analytics SDK, or remote data service. Its permissions exist only to enforce the rules you create.",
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
  },
  {
    id: "quiet-feed",
    name: "Quiet Feed",
    version: "1.0.0",
    category: "Calm browsing",
    status: "Available",
    accent: "#76d5ff",
    accentRgb: "118 213 255",
    tagline: "Keep the utility. Lose the pull.",
    description:
      "Hide algorithmic feeds, recommendations, trends, comments, and popularity signals without blocking the websites you still need.",
    icon: "./assets/quiet-feed-logo.svg",
    preview: "./assets/quiet-feed-options.png",
    blockedPreview: "./assets/quiet-feed-youtube.png",
    previewLabel: "Quiet Feed settings",
    previewAlt: "Quiet Feed controls for four supported sites",
    blockedPreviewAlt: "YouTube with its homepage feed quieted",
    showcase: {
      eyebrow: "A quieter destination",
      title: "The feed is gone. The useful parts remain.",
      description:
        "Search, subscriptions, profiles, messages, and direct links still work. Quiet Feed removes the surfaces designed to keep you scrolling."
    },
    trustDescription:
      "Quiet Feed has no account, analytics, or remote service. Your preferences stay in Chrome and run only on YouTube, X, Instagram, and Reddit.",
    detailUrl: "./detail.html?id=quiet-feed",
    badges: ["Manifest V3", "Granular controls", "No tracking"],
    features: [
      {
        title: "Every surface is separate",
        description:
          "Control feeds, recommendations, trends, comments, and popularity signals independently for each site."
      },
      {
        title: "The useful paths stay",
        description:
          "Keep search, subscriptions, profiles, messages, communities, and direct links available."
      },
      {
        title: "Reveal without resetting",
        description:
          "Use Show once when you intentionally need a hidden surface. Your normal filters return on the next navigation."
      }
    ],
    permissions: [
      {
        name: "Four supported websites",
        reason:
          "Applies your selected filters on YouTube, X, Instagram, and Reddit."
      },
      {
        name: "Storage",
        reason: "Keeps your site and surface preferences locally in Chrome."
      }
    ]
  }
]);

export function getExtension(extensionId) {
  return extensions.find((extension) => extension.id === extensionId) ?? null;
}
