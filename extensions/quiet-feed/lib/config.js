export const STATE_KEY = "quietFeedState";
export const STATE_VERSION = 1;

export const SITE_DEFINITIONS = Object.freeze([
  {
    id: "youtube",
    name: "YouTube",
    domain: "youtube.com",
    hosts: ["youtube.com"],
    accent: "#ff5b55",
    features: [
      {
        id: "home-feed",
        label: "Home feed",
        description: "Keep search and subscriptions, but clear the algorithmic homepage.",
        defaultEnabled: true
      },
      {
        id: "shorts",
        label: "Shorts",
        description: "Remove Shorts shelves, videos, and navigation links.",
        defaultEnabled: true
      },
      {
        id: "recommendations",
        label: "Watch-next recommendations",
        description: "Hide the related-video sidebar while watching.",
        defaultEnabled: true
      },
      {
        id: "comments",
        label: "Comments",
        description: "Remove the comment feed below videos.",
        defaultEnabled: true
      },
      {
        id: "metrics",
        label: "Views and engagement counts",
        description: "Hide visible popularity signals without disabling playback.",
        defaultEnabled: false
      }
    ]
  },
  {
    id: "x",
    name: "X",
    domain: "x.com",
    hosts: ["x.com", "twitter.com"],
    accent: "#f5f7fa",
    features: [
      {
        id: "home-feed",
        label: "Home timeline",
        description: "Clear the For You and Following timelines.",
        defaultEnabled: true
      },
      {
        id: "trends",
        label: "Trends",
        description: "Remove trending topics and the What’s happening panel.",
        defaultEnabled: true
      },
      {
        id: "suggestions",
        label: "Who to follow",
        description: "Hide account recommendation panels.",
        defaultEnabled: true
      },
      {
        id: "explore",
        label: "Explore feed",
        description: "Quiet the Explore timeline while leaving direct search available.",
        defaultEnabled: false
      },
      {
        id: "metrics",
        label: "Engagement counts",
        description: "Hide reply, repost, like, and view totals.",
        defaultEnabled: false
      }
    ]
  },
  {
    id: "instagram",
    name: "Instagram",
    domain: "instagram.com",
    hosts: ["instagram.com"],
    accent: "#ff7bd5",
    features: [
      {
        id: "home-feed",
        label: "Home feed",
        description: "Clear the main feed while preserving profiles and messages.",
        defaultEnabled: true
      },
      {
        id: "reels",
        label: "Reels",
        description: "Hide the Reels page and navigation entry.",
        defaultEnabled: true
      },
      {
        id: "explore",
        label: "Explore",
        description: "Remove the discovery grid and its navigation entry.",
        defaultEnabled: true
      },
      {
        id: "suggestions",
        label: "Suggested accounts",
        description: "Hide suggested-account sidebars and recommendation trays.",
        defaultEnabled: true
      }
    ]
  },
  {
    id: "reddit",
    name: "Reddit",
    domain: "reddit.com",
    hosts: ["reddit.com"],
    accent: "#ff875f",
    features: [
      {
        id: "home-feed",
        label: "Home and community feeds",
        description: "Clear listing feeds while preserving direct posts and search.",
        defaultEnabled: true
      },
      {
        id: "popular",
        label: "Popular and All",
        description: "Hide r/popular, r/all, and other global discovery feeds.",
        defaultEnabled: true
      },
      {
        id: "recommendations",
        label: "Related posts",
        description: "Remove recirculation and recommendation panels around a post.",
        defaultEnabled: true
      },
      {
        id: "comments",
        label: "Comments",
        description: "Hide comment trees while leaving the original post visible.",
        defaultEnabled: false
      },
      {
        id: "metrics",
        label: "Scores",
        description: "Hide visible post and comment scores.",
        defaultEnabled: false
      }
    ]
  }
]);

const SITE_BY_ID = new Map(SITE_DEFINITIONS.map((site) => [site.id, site]));

export function createDefaultState() {
  return {
    version: STATE_VERSION,
    enabled: true,
    sites: Object.fromEntries(
      SITE_DEFINITIONS.map((site) => [
        site.id,
        {
          enabled: true,
          features: Object.fromEntries(
            site.features.map((feature) => [
              feature.id,
              feature.defaultEnabled
            ])
          )
        }
      ])
    )
  };
}

export function sanitizeState(value) {
  const state = createDefaultState();
  state.enabled = value?.enabled !== false;

  for (const site of SITE_DEFINITIONS) {
    const storedSite = value?.sites?.[site.id];
    if (!storedSite || typeof storedSite !== "object") {
      continue;
    }

    state.sites[site.id].enabled = storedSite.enabled !== false;
    for (const feature of site.features) {
      if (typeof storedSite.features?.[feature.id] === "boolean") {
        state.sites[site.id].features[feature.id] =
          storedSite.features[feature.id];
      }
    }
  }

  return state;
}

export function getSiteDefinition(siteId) {
  return SITE_BY_ID.get(siteId) ?? null;
}

export function getSiteForUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return null;
  }

  let hostname;
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }

  return (
    SITE_DEFINITIONS.find((site) =>
      site.hosts.some(
        (host) => hostname === host || hostname.endsWith(`.${host}`)
      )
    ) ?? null
  );
}

export function getPageContext(siteId, rawUrl) {
  let pathname;
  try {
    pathname = new URL(rawUrl).pathname.replace(/\/+$/, "") || "/";
  } catch {
    return "other";
  }

  if (siteId === "youtube") {
    if (pathname === "/") return "home";
    if (pathname.startsWith("/shorts")) return "shorts";
    if (pathname === "/watch") return "watch";
    return "other";
  }

  if (siteId === "x") {
    if (pathname === "/" || pathname === "/home") return "home";
    if (pathname.startsWith("/explore")) return "explore";
    return "other";
  }

  if (siteId === "instagram") {
    if (pathname === "/") return "home";
    if (pathname.startsWith("/reels")) return "reels";
    if (pathname.startsWith("/explore/search")) return "search";
    if (pathname.startsWith("/explore")) return "explore";
    return "other";
  }

  if (siteId === "reddit") {
    if (pathname.includes("/comments/")) return "post";
    if (
      ["/r/popular", "/r/all", "/best", "/hot"].some(
        (route) => pathname === route || pathname.startsWith(`${route}/`)
      )
    ) {
      return "popular";
    }
    if (
      pathname === "/" ||
      /^\/r\/[^/]+(?:\/(?:hot|new|top|rising|controversial))?$/.test(pathname) ||
      /^\/user\/[^/]+\/(?:saved|upvoted|downvoted|hidden)$/.test(pathname)
    ) {
      return "feed";
    }
  }

  return "other";
}

export function isPrimarySurfaceHidden(siteId, pageContext, siteSettings) {
  if (!siteSettings?.enabled) {
    return false;
  }

  const primaryFeature = {
    "youtube:home": "home-feed",
    "youtube:shorts": "shorts",
    "x:home": "home-feed",
    "x:explore": "explore",
    "instagram:home": "home-feed",
    "instagram:reels": "reels",
    "instagram:explore": "explore",
    "reddit:feed": "home-feed",
    "reddit:popular": "popular"
  }[`${siteId}:${pageContext}`];

  return primaryFeature
    ? siteSettings.features[primaryFeature] === true
    : false;
}

export function countEnabledFeatures(state) {
  return SITE_DEFINITIONS.reduce((total, site) => {
    if (!state.sites[site.id].enabled) {
      return total;
    }
    return (
      total +
      Object.values(state.sites[site.id].features).filter(Boolean).length
    );
  }, 0);
}
