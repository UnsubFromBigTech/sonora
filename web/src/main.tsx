import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { registerSW } from "virtual:pwa-register";
import App from "./App";
import { desktop } from "./lib/desktop";
import "./styles.css";
import "./tv/tv.css";
import { installTvMode } from "./tv/tvMode";

// The desktop app ships its files locally; a service worker would only risk serving an old version after updates.
const listener = () => document.cookie.match(/(?:^|; *)__Host-listener=([a-f0-9-]+)/)?.[1];
const account = listener();
if (!desktop && !account) registerSW({ immediate: true });
if (account) {
  const check = () => { if (listener() !== account) location.replace("/account"); };
  window.addEventListener("pageshow", check);
  window.addEventListener("focus", check);
  window.setInterval(check, 3000);
}

// Android TV: spatial D-pad navigation + 10-foot styling (no-op elsewhere).
installTvMode();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
