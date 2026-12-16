import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { resolveTheme, setPageTheme } from "./lib/theme";
import { activeDoc, app } from "./state/app";
import "./styles/tokens.css";
import "./styles/components.css";
import "./styles/chrome.css";
import "./styles/app.css";
import "./styles/motion.css";

// Tiles still to redraw in the open image: read by the performance tests, which drive the built app.
(window as unknown as { graphiqPending: () => number }).graphiqPending = () => activeDoc()?.dirty.size ?? 0;
// In development, the document for the console.
if (import.meta.env.DEV) {
  (window as unknown as { graphiqDoc: typeof activeDoc }).graphiqDoc = activeDoc;
  void Promise.all([import("./state/live"), import("./engine/shapes"), import("./engine/renderer")]).then(([live, shapes, renderer]) => {
    (window as unknown as { graphiqDev: object }).graphiqDev = { live, shapes, renderer };
  });
}

// Colour the page before the first render, so it never flashes the wrong theme.
setPageTheme(resolveTheme(app.prefs.theme));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
