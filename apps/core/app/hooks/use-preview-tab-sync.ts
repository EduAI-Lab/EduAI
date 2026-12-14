import { useEffect } from "react";

const MODE_KEY = "eduai:core:student-view";

/** A session switch is a document navigation, but sibling Core tabs retain their old
 * loader data. Ask them to GET their current page again; storage is a wake-up signal,
 * never an identity or a source of authority. No course or session IDs are stored. */
export function usePreviewTabSync(active: boolean | undefined) {
  useEffect(() => {
    // No root loader data on a server failure: don't announce an unverified exit.
    if (active === undefined) return;
    const reload = () => window.location.replace(window.location.href);
    const changed = (event: StorageEvent) => {
      if (event.key === MODE_KEY && (event.newValue === "active") !== active) reload();
    };
    const restored = (event: PageTransitionEvent) => {
      // Frozen tabs can miss both the start and the exit notifications.
      if (event.persisted && (localStorage.getItem(MODE_KEY) === "active") !== active) reload();
    };
    try {
      if (active) localStorage.setItem(MODE_KEY, "active");
      else localStorage.removeItem(MODE_KEY);
    } catch {
      // Restricted storage doesn't prevent a switch: cookies still govern every request.
      return;
    }
    window.addEventListener("storage", changed);
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("pageshow", restored);
    };
  }, [active]);
}
