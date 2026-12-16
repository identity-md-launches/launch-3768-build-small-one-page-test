/**
 * The address a "notes about this site" thread is about, in the sidenotes convention:
 * plain text, lowercase, no trailing slash, such as https://name.imd.site.
 *
 * An owner-set value wins. Otherwise the page's own address is used: its origin plus the folder it
 * is served from, so https://name.imd.site/ gives https://name.imd.site and a gateway path such as
 * https://gateway.example/ipfs/<cid>/index.html gives https://gateway.example/ipfs/<cid>.
 */
export function siteAddress(href: string, ownerSetting?: string | null): string {
  const pinned = (ownerSetting ?? "").trim();
  if (pinned) return pinned.toLowerCase().replace(/\/+$/, "");
  const url = new URL(href);
  const folder = url.pathname.replace(/\/index\.html?$/i, "").replace(/\/+$/, "");
  return (url.origin + folder).toLowerCase();
}
