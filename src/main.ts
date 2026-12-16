import "./style.css";
import { siteAddress } from "./site-address";

interface SidenotesApi {
  init: () => void;
}
declare global {
  interface Window {
    Sidenotes?: SidenotesApi;
  }
}

function setUpSiteThread(): void {
  const thread = document.getElementById("site-thread");
  const label = document.getElementById("site-target");
  if (!thread) return;
  const owner = document.querySelector<HTMLMetaElement>('meta[name="sidenotes-site"]')?.content;
  const target = siteAddress(window.location.href, owner);
  thread.setAttribute("data-sidenotes", target);
  if (label) label.textContent = target;
  // sidenotes.js picks up every [data-sidenotes] element when it starts. If it already started,
  // ask it to look again; hidelists.js wraps this call too, so the new thread is filtered.
  window.Sidenotes?.init();
}

setUpSiteThread();
