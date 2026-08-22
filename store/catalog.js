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
    id: "sini",
    name: "Sini",
    version: "1.0.0",
    category: "Watch together",
    status: "Available",
    accent: "#ff5f8f",
    accentRgb: "255 95 143",
    tagline: "The distance doesn’t get a seat.",
    description:
      "Create a synchronized watch party with a code or link, live chat, reactions, host controls, and a shared countdown.",
    icon: "./assets/sini-logo.svg",
    preview: "./assets/sini-sidepanel.png",
    blockedPreview: "./assets/sini-invite.png",
    previewLabel: "Sini watch party",
    previewAlt: "Sini side panel with four friends watching and chatting together",
    blockedPreviewAlt: "A Sini room invitation with its shared room code",
    showcase: {
      eyebrow: "One link. One moment.",
      title: "Meet at the exact same scene.",
      description:
        "Send a code or invite link, open the same title, and Sini keeps everyone together through pauses, seeks, buffering, and the inevitable group reaction."
    },
    trustDescription:
      "Sini never streams, proxies, or inspects the movie itself. Its short-lived Cloudflare rooms carry only playback timing, display names, chat, and reactions; participants use their own streaming accounts.",
    detailUrl: "./detail.html?id=sini",
    badges: ["Manifest V3", "Live sync", "No accounts"],
    features: [
      {
        title: "Share a code or link",
        description:
          "Friends can enter the eight-character code or open your invitation link and jump straight into the room."
      },
      {
        title: "Stay on the same frame",
        description:
          "Play, pause, seek, and speed changes follow an authoritative timeline, while ads and buffering pause correction safely."
      },
      {
        title: "Make it feel like a room",
        description:
          "See who joined, chat beside the movie, throw reactions onto the screen, and start together with a synchronized countdown."
      }
    ],
    permissions: [
      {
        name: "Supported streaming sites",
        reason:
          "Finds and synchronizes the active player on YouTube, Netflix, Disney+, Prime Video, Hulu, and Max/HBO."
      },
      {
        name: "Storage",
        reason:
          "Keeps your display name, active room, and host capability on this browser."
      },
      {
        name: "Side panel and tabs",
        reason:
          "Keeps the party beside the movie and opens or connects the shared title you choose."
      },
      {
        name: "Sini room service",
        reason:
          "Relays playback timing, presence, chat, and reactions through short-lived Cloudflare rooms."
      }
    ]
  }
]);

export function getExtension(extensionId) {
  return extensions.find((extension) => extension.id === extensionId) ?? null;
}
