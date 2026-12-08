import * as React from "react";

import {
  findTourTarget,
  hasSeenTour,
  markTourSeen,
  readTourRoute,
  waitForTourTarget,
} from "./tour-dom";
import {
  findAvailableStep,
  isOnRoute,
  resolveStartStep,
  resolveStepRoute,
  type TourDefinition,
  type TourLocation,
  type TourRoutes,
  type TourStep,
} from "./tour-engine";
import { TourOverlay } from "./tour-overlay";

/** How long a step waits for its target right after the tour changed page (data may still be loading). */
const WAIT_AFTER_NAVIGATION_MS = 4000;
/** How long it waits on a page that's already rendered — long enough for a lazy panel, short enough that a role-hidden target isn't noticed. */
const WAIT_IN_PLACE_MS = 400;

interface TourRun {
  tour: TourDefinition;
  index: number;
  direction: 1 | -1;
  routes: TourRoutes;
  /** The step Back was pressed on, so a vanished earlier step falls back to it. */
  backFrom?: number;
  /** Bumped per run so stale async step resolutions are ignored. */
  token: number;
  /** Step indexes skipped so far, so the counter only counts steps the reader sees. */
  skipped: ReadonlySet<number>;
}

/** A step resolved on the page, with the routes it captured (applied on Next). */
interface ShownStep {
  token: number;
  index: number;
  element: HTMLElement | null;
  routes: TourRoutes;
  /** Later steps on this page whose target isn't rendered, left out of the total up front (#2325). */
  missingAhead: ReadonlySet<number>;
}

export interface TourContextValue {
  activeTourId: string | null;
  isRunning: boolean;
  startTour: (tourId: string) => void;
  stopTour: () => void;
  hasSeenTour: (tourId: string) => boolean;
}

/**
 * What `useTour` returns outside a provider: nothing runs and every tour
 * counts as seen. Each app mounts `TourProvider` at its root, so this only
 * applies to shells rendered bare (tests, Storybook-style previews).
 */
const NO_TOURS: TourContextValue = {
  activeTourId: null,
  isRunning: false,
  startTour: () => {},
  stopTour: () => {},
  hasSeenTour: () => true,
};

const TourContext = React.createContext<TourContextValue>(NO_TOURS);

export interface TourProviderProps {
  /** Every tour the app offers, keyed by id. */
  tours: Readonly<Record<string, TourDefinition>>;
  /** Current router location; the provider stays router-agnostic. */
  location: TourLocation;
  navigate: (to: string) => void;
  children: React.ReactNode;
}

/**
 * Runs guided tours for an app (#1754). One provider per app, mounted inside
 * its router; tours are plain `TourDefinition` data.
 *
 * A tour can span pages: each step names its route, the provider navigates
 * there, waits for the target, and skips steps whose target never appears
 * (a role without that panel, an empty course) so one definition serves every
 * viewer. Finishing or skipping marks the tour seen. Tours never start on their
 * own (#2004): they run from the (?) button, Help, or a page's ▶ button.
 */
export function TourProvider({ tours, location, navigate, children }: TourProviderProps) {
  const [run, setRun] = React.useState<TourRun | null>(null);
  const [shown, setShown] = React.useState<ShownStep | null>(null);
  const tokenRef = React.useRef(0);
  // The step we last navigated for, so a route that redirects elsewhere skips
  // the step instead of navigating in a loop.
  const navigatedForRef = React.useRef<string | null>(null);
  const locationRef = React.useRef(location);
  locationRef.current = location;
  const runRef = React.useRef(run);
  runRef.current = run;

  const finish = React.useCallback((tour: TourDefinition) => {
    markTourSeen(tour.storageKey);
    setRun(null);
    setShown(null);
  }, []);

  const stopTour = React.useCallback(() => {
    if (runRef.current) finish(runRef.current.tour);
  }, [finish]);

  /** Move to the next available step in `direction` from `from`, or end the tour. */
  const goTo = React.useCallback(
    (current: TourRun, routes: TourRoutes, from: number, direction: 1 | -1) => {
      const { steps } = current.tour;
      let next = findAvailableStep(steps, routes, from, direction);
      let travel = direction;
      if (next === null && direction === -1) {
        next = findAvailableStep(steps, routes, current.backFrom ?? current.index, 1);
        travel = 1;
      }
      if (next === null) {
        finish(current.tour);
        return;
      }
      const backFrom = travel === -1 ? current.backFrom : undefined;
      setRun({ ...current, index: next, direction: travel, routes, backFrom });
    },
    [finish],
  );

  const startTour = React.useCallback(
    (tourId: string) => {
      const tour = tours[tourId];
      if (!tour) return;
      const { pathname } = locationRef.current;
      const routes = tour.seedRoutes?.(pathname) ?? {};
      const index = resolveStartStep(tour.steps, routes, pathname);
      if (index === null) return;
      tokenRef.current += 1;
      navigatedForRef.current = null;
      setShown(null);
      setRun({ tour, index, direction: 1, routes, token: tokenRef.current, skipped: new Set() });
    },
    [tours],
  );

  // Resolve the current step: navigate to its page, wait for its target, then
  // show it — or skip it in the direction of travel.
  const { pathname, search } = location;
  React.useEffect(() => {
    if (!run) return;
    const step = run.tour.steps[run.index];
    const stepKey = `${run.token}:${run.index}`;
    const skipping = (r: TourRun): TourRun => ({ ...r, skipped: new Set(r.skipped).add(r.index) });
    const route = resolveStepRoute(step, run.routes);

    if (route === null) {
      goTo(skipping(run), run.routes, run.index + run.direction, run.direction);
      return;
    }
    if (route !== undefined && !isOnRoute(route, { pathname, search })) {
      setShown(null);
      if (navigatedForRef.current === stepKey) {
        // Already navigated for this step and landed elsewhere (a redirect).
        goTo(skipping(run), run.routes, run.index + run.direction, run.direction);
        return;
      }
      navigatedForRef.current = stepKey;
      navigate(route);
      return;
    }

    const show = (element: HTMLElement | null) => {
      const routes = step.captureRoute
        ? { ...run.routes, [step.captureRoute]: readTourRoute(element) }
        : run.routes;
      setShown({
        token: run.token,
        index: run.index,
        element,
        routes,
        missingAhead: findMissingAhead(run.tour.steps, routes, run.index, { pathname, search }),
      });
    };

    if (!step.target) {
      show(null);
      return;
    }

    const navigated = navigatedForRef.current === stepKey;
    const timeout =
      step.waitMs ?? (navigated || step.emptyTarget ? WAIT_AFTER_NAVIGATION_MS : WAIT_IN_PLACE_MS);
    const controller = new AbortController();
    void waitForTourTarget(step, timeout, controller.signal).then((match) => {
      if (controller.signal.aborted) return;
      if (match.kind === "target") show(match.element);
      else goTo(skipping(run), run.routes, run.index + run.direction, run.direction);
    });
    return () => controller.abort();
  }, [run, pathname, search, navigate, goTo]);

  const visible = run !== null && shown !== null && shown.token === run.token;
  const step = visible ? run.tour.steps[shown.index] : null;
  // Buttons and the counter follow the step actually on screen. While the next
  // target is still loading, `run.index` is already ahead of `shown.index`.
  const shownIndex = visible ? shown.index : (run?.index ?? null);
  // A step skipped earlier can reappear later, so the current index never counts as skipped.
  // Keyed off `shown.index`, not `run.index` — the step actually on screen,
  // which the Back/Next/Done state (and the counter) must match while the
  // next target is still loading and `run.index` is already ahead.
  const otherSkipped =
    run && shownIndex !== null ? [...run.skipped].filter((i) => i !== shownIndex) : [];
  const uncounted = new Set([...otherSkipped, ...(visible ? shown.missingAhead : [])]);

  // Same-page steps missing when this one was shown don't count, so Done can appear early.
  const isLast =
    !!visible &&
    !run.tour.steps.some(
      (s, i) =>
        i > shown.index &&
        !shown.missingAhead.has(i) &&
        resolveStepRoute(s, shown.routes) !== null,
    );

  const handleNext = React.useCallback(() => {
    if (!run || !shown) return;
    // Honour the Done the card offered, even if a missing target has rendered
    // since. Advance from the step on screen (shown.index), not run.index.
    if (isLast) finish(run.tour);
    else goTo(run, shown.routes, shown.index + 1, 1);
  }, [run, shown, isLast, finish, goTo]);

  const handleBack = React.useCallback(() => {
    if (!run || !shown) return;
    goTo({ ...run, backFrom: shown.index }, run.routes, shown.index - 1, -1);
  }, [run, shown, goTo]);

  const value = React.useMemo<TourContextValue>(
    () => ({
      activeTourId: run?.tour.id ?? null,
      isRunning: run !== null,
      startTour,
      stopTour,
      hasSeenTour: (tourId) => {
        const tour = tours[tourId];
        return tour ? hasSeenTour(tour.storageKey) : true;
      },
    }),
    [run, startTour, stopTour, tours],
  );

  return (
    <TourContext.Provider value={value}>
      {children}
      {visible && step ? (
        <TourOverlay
          step={step}
          target={shown.element}
          stepNumber={shown.index + 1 - otherSkipped.filter((i) => i < shown.index).length}
          totalSteps={run.tour.steps.length - uncounted.size}
          canGoBack={findAvailableStep(run.tour.steps, run.routes, shown.index - 1, -1) !== null}
          isLast={isLast}
          onNext={handleNext}
          onBack={handleBack}
          onClose={stopTour}
        />
      ) : null}
    </TourContext.Provider>
  );
}

/**
 * Steps after `index` that stay on the current page but whose target isn't
 * rendered, so the counter doesn't drop them mid-tour ("2 of 7", then "3 of 6").
 * Steps on other pages can't be checked yet and still drop out when reached.
 */
function findMissingAhead(
  steps: readonly TourStep[],
  routes: TourRoutes,
  index: number,
  location: TourLocation,
): Set<number> {
  const missing = new Set<number>();
  for (let i = index + 1; i < steps.length; i++) {
    const step = steps[i];
    const route = resolveStepRoute(step, routes);
    if (route === null || (route !== undefined && !isOnRoute(route, location))) continue;
    if (step.target && !findTourTarget(step.target)) missing.add(i);
  }
  return missing;
}

export function useTour(): TourContextValue {
  return React.useContext(TourContext);
}
