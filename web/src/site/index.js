// The landing page entry.
//
// The page's words are in index.html, not here: this is the page a crawler
// indexes and a stranger is sent, so its text has to be in the document that
// arrives rather than in a bundle that has to run first. What is left for
// JavaScript is the bar, which is furniture -- the page reads correctly
// before it mounts, and would read correctly if it never did.
import { mount } from "svelte";
import "./site.css";
// The display serif, bundled with the site rather than fetched from a font
// service: the opsz axis lets the hero set tighter than the section heads.
import "@fontsource-variable/source-serif-4/opsz.css";
import SiteBar from "./SiteBar.svelte";

mount(SiteBar, { target: document.getElementById("siteBar"), props: { mark: false } });

// Keep the landing page's lightbox behavior in the bundle so the public
// site's script-src policy can allow same-origin scripts only.
let opened = false;
document.addEventListener("click", function (event) {
    const shot = event.target instanceof Element ? event.target.closest("a.shot") : null;
    if (!shot) return;
    opened = true;
    const href = shot.getAttribute("href") || "";
    const video = href.charAt(0) === "#" ? document.querySelector(href + " video") : null;
    if (video instanceof HTMLVideoElement && video.hasAttribute("data-manual-play")) video.play().catch(function () {});
});
document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape" || !document.querySelector(".lightbox:target")) return;
    if (opened) {
      opened = false;
      history.back();
    } else {
      location.hash = "";
    }
});
function syncVideos() {
  document.querySelectorAll(".lightbox video").forEach(function (element) {
    if (!(element instanceof HTMLVideoElement)) return;
    if (!element.closest(".lightbox:target")) {
      element.pause();
    } else if (!element.hasAttribute("data-manual-play")) {
      element.play().catch(function () {});
    }
  });
}
window.addEventListener("hashchange", syncVideos);
syncVideos();
