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
