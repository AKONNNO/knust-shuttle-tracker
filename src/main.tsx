import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { EntranceLoader } from "./components/EntranceLoader";
import "./globals.css";

createRoot(document.getElementById("root")!).render(
  <>
    <App />
    <EntranceLoader />
  </>
);

// Pre-cache map tiles and buildings data on page load for instant 3D map loading.
// Uses requestIdleCallback to not block the initial render.
if (typeof window !== "undefined") {
  const startPreCache = () => {
    // Pre-fetch buildings data
    import("./lib/buildingsCache").then(({ prefetchBuildings, prefetchCampusTiles }) => {
      prefetchBuildings();
      prefetchCampusTiles();
    });
  };

  if ("requestIdleCallback" in window) {
    requestIdleCallback(startPreCache, { timeout: 500 });
  } else {
    setTimeout(startPreCache, 100);
  }
}
