/** Every rule cites one of these. Re-checked against shopify.dev / community.shopify.dev on 2026-12-18. */
export interface Source {
  readonly title: string;
  readonly url: string;
}

export const SOURCES = {
  tokenFaq: {
    title: "Shopify Token Expiry FAQ (community.shopify.dev)",
    url: "https://community.shopify.dev/t/39223",
  },
  jan1: {
    title: "App security updates: January 1, 2027 deadlines for public apps",
    url: "https://shopify.dev/changelog/blog/app-security-updates-patch-your-id-token-validation",
  },
  ipAllowlist: {
    title: "Public apps without an IP allowlist will be uninstalled",
    url: "https://shopify.dev/changelog/posts/public-apps-without-an-ip-allowlist-will-be-uninstalled",
  },
  versions: {
    title: "API versioning: release schedule",
    url: "https://shopify.dev/docs/api/usage/versioning",
  },
  ids: {
    title: "Shopify IDs no longer imply order",
    url: "https://shopify.dev/changelog/posts/shopify-ids-are-opaque-strings-and-will-no-longer-imply-order",
  },
  secDec9: {
    title: "Updated guidance for ID token handling (patched library versions)",
    url: "https://community.shopify.dev/t/updated-guidance-for-id-token-handling/40510",
  },
  secDec17: {
    title: "Important security updates released for Shopify's official app packages",
    url: "https://shopify.dev/changelog/posts/important-security-updates-released-for-shopify-s-official-app-packages",
  },
  scriptTag: {
    title: "Script tag deprecation",
    url: "https://shopify.dev/docs/apps/build/online-store/script-tag-deprecation",
  },
  invalidGrant: {
    title: "Replaced refresh token returns invalid_grant (community.shopify.dev)",
    url: "https://community.shopify.dev/t/40675",
  },
} as const satisfies Record<string, Source>;

export type SourceKey = keyof typeof SOURCES;

/** Dates the timeline shows. Times are the ones Shopify gives; everything else is the start of the day, UTC. */
export const DEADLINES = {
  secDec9: { date: "2026-12-09", label: "ID token validation fix released", source: "secDec9" },
  secDec17: { date: "2026-12-17", label: "Security release for app packages", source: "secDec17" },
  jan1: {
    date: "2027-01-01",
    label: "Public apps without expiring offline tokens delisted, no new installs",
    source: "tokenFaq",
  },
  ipAllowlist: {
    date: "2027-01-15",
    label: "No IP allowlist: app uninstalled from every store",
    source: "ipAllowlist",
  },
  merchantWarnings: {
    date: "2027-01-15",
    label: "Merchant warnings about non-expiring tokens in admin",
    source: "tokenFaq",
  },
  api202601: {
    date: "2027-01-16",
    label: "API 2026-01 no longer accessible (15:00 UTC), falls forward",
    source: "versions",
  },
  idOrder: { date: "2027-01-18", label: "New IDs no longer imply order", source: "ids" },
  scriptTags: { date: "2027-03-01", label: "Script tags stop running on storefronts", source: "scriptTag" },
  token403: {
    date: "2027-04-01",
    label: "Admin API calls with non-expiring offline tokens return 403",
    source: "tokenFaq",
  },
  stringIds: { date: "2027-04-01", label: "API 2027-04: REST and webhook IDs become strings", source: "ids" },
  api202604: { date: "2027-04-16", label: "API 2026-04 no longer accessible (15:00 UTC)", source: "versions" },
} as const satisfies Record<string, { date: string; label: string; source: SourceKey }>;

export type DeadlineKey = keyof typeof DEADLINES;
