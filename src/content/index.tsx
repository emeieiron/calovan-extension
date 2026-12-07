import { createRoot } from "react-dom/client";
import calovanCssText from "../styles/calovan.css";
import { phoenixSiteAdapter } from "../venues/phoenix/phoenixAdapter";
import { PhoenixOverlayApp } from "./components/PhoenixOverlayApp";

const HOST_ID = "calovan-room-root";

function mountOverlay(): void {
  if (!phoenixSiteAdapter.matchesUrl(window.location.href)) return;
  if (document.getElementById(HOST_ID)) return;

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.position = "fixed";
  host.style.zIndex = "2147483645";
  host.style.top = "0";
  host.style.left = "0";
  host.style.width = "0";
  host.style.height = "0";
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: "open", delegatesFocus: true });

  // Modern constructed stylesheet shared inside the shadow root (avoids FOUC & page style leaks)
  if ("adoptedStyleSheets" in shadow && typeof CSSStyleSheet !== "undefined") {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(calovanCssText);
    shadow.adoptedStyleSheets = [sheet];
  } else {
    const style = document.createElement("style");
    style.textContent = calovanCssText;
    shadow.appendChild(style);
  }

  const mountNode = document.createElement("div");
  shadow.appendChild(mountNode);

  createRoot(mountNode).render(<PhoenixOverlayApp cssText={calovanCssText} />);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountOverlay, { once: true });
} else {
  mountOverlay();
}
