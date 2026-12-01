import React, { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Landing } from "./Landing";
import "./styles.css";
const Dashboard = lazy(() => import("./Dashboard"));
function Root() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => setPath(location.pathname);
    addEventListener("popstate", update);
    return () => removeEventListener("popstate", update);
  }, []);
  return path === "/" ? (
    <Landing />
  ) : (
    <Suspense
      fallback={
        <div className="app-loading" role="status">
          Opening your workspace…
        </div>
      }
    >
      <Dashboard />
    </Suspense>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
