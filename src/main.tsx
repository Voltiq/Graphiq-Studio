import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { resolveTheme, setPageTheme } from "./lib/theme";
import { app } from "./state/app";
import "./styles/tokens.css";
import "./styles/components.css";
import "./styles/chrome.css";
import "./styles/app.css";
import "./styles/motion.css";

// Colour the page before the first render, so it never flashes the wrong theme.
setPageTheme(resolveTheme(app.prefs.theme));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
