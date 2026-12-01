import { useEffect, useState } from "react";
export type Theme = "light" | "dark" | "system";
function preference(): Theme {
  try {
    const p = localStorage.getItem("exitpulse.theme");
    return p === "dark" || p === "light" ? p : "system";
  } catch {
    return "system";
  }
}
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(preference);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme =
        theme === "system" ? (media.matches ? "dark" : "light") : theme;
    };
    apply();
    media.addEventListener("change", apply);
    const sync = (e: StorageEvent) => {
      if (e.key === "exitpulse.theme" || e.key === null) setTheme(preference());
    };
    addEventListener("storage", sync);
    return () => {
      media.removeEventListener("change", apply);
      removeEventListener("storage", sync);
    };
  }, [theme]);
  return {
    theme,
    setTheme: (value: Theme) => {
      try {
        localStorage.setItem("exitpulse.theme", value);
      } catch {
        /* Theme still works in memory. */
      }
      setTheme(value);
    },
  };
}
