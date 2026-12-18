/**
 * ?via=upwork|pph|contra: someone arrived from one marketplace, so the footer points back to that marketplace only
 * (each marketplace's rules keep its clients there). No parameter: only the source repo.
 */
export type Via = "upwork" | "pph" | "contra" | null;

export const REPO_URL = "https://github.com/atokim4/shopify-cutover-studio";

const DOORS: Record<Exclude<Via, null>, { label: string; url: string; text: string }> = {
  upwork: {
    label: "Hire me on Upwork",
    url: "https://www.upwork.com/freelancers/~01863728f2ee7efc87",
    text: "Want the fixes done for you? I can patch the token refresh, versions and ID handling in your app.",
  },
  pph: {
    label: "Book the fix on PeoplePerHour",
    url: "https://www.peopleperhour.com/hourlie/x/1139044",
    text: "Want the fixes done for you? I can patch the token refresh, versions and ID handling in your app.",
  },
  contra: {
    label: "Work with me on Contra",
    url: "https://contra.com/sunnatulla_dev",
    text: "Want the fixes done for you? I can patch the token refresh, versions and ID handling in your app.",
  },
};

export function readVia(search: string): Via {
  const v = new URLSearchParams(search).get("via");
  return v === "upwork" || v === "pph" || v === "contra" ? v : null;
}

export function door(via: Via) {
  return via ? DOORS[via] : null;
}
