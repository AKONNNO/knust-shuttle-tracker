import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { EntranceLoader } from "./components/EntranceLoader";
import { THREED_VIEW_USED_KEY } from "./lib/constants";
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
    // Pre-fetch buildings data — wrapped in try-catch so a failed module
    // (e.g. during HMR) does not crash the whole app.
    import("./lib/buildingsCache")
      .then(({ prefetchBuildings, prefetchCampusTiles }) => {
        prefetchBuildings();
        // Tradeoff: the campus tile pre-cache warms a few hundred vector tiles
        // on page load. We gate it behind the user having opened 3D at least
        // once (the tracker sets THREED_VIEW_USED_KEY on entering 3D), so
        // first-load bandwidth isn't spent on tiles nobody has asked for yet.
        // The much smaller buildings-data pre-fetch stays unconditional — it is
        // the single request that powers the 3D scene.
        if (localStorage.getItem(THREED_VIEW_USED_KEY) === "1") {
          prefetchCampusTiles();
        }
      })
      .catch((err) => {
        console.warn("[pre-cache] buildingsCache module failed to load:", err);
      });
  };

  if ("requestIdleCallback" in window) {
    requestIdleCallback(startPreCache, { timeout: 500 });
  } else {
    setTimeout(startPreCache, 100);
  }
}
