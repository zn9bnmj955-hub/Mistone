/**
 * Web Push endpoints we accept: only the browsers' own push services. Our
 * server POSTs to the stored endpoint, so any other address would let anyone
 * aim it at a site of their choice (and flood the sending queue).
 *
 * - Chrome, Edge (Chromium), Opera, Brave, Samsung Internet: fcm.googleapis.com
 * - Firefox: updates.push.services.mozilla.com (Mozilla autopush)
 * - Safari (macOS 13+, iOS 16.4+): web.push.apple.com (Apple: "*.push.apple.com")
 * - Edge on Windows (WNS): <region>.notify.windows.com
 *
 * Rules: https only, default port, no user:password@, a domain name (never an IP).
 */
const EXACT_HOSTS = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"]);
const HOST_SUFFIXES = [".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return false;
  const host = url.hostname; // lower-cased by URL; IPs are never one of the names below
  if (EXACT_HOSTS.has(host)) return true;
  return HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host.slice(0, -suffix.length)));
}

/** At most this many devices follow one team: the 2 to 4 players and a few relatives. */
export const MAX_DEVICES_PER_TEAM = 20;
