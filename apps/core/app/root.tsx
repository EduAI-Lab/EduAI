import {
  isRouteErrorResponse,
  Link,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from "react-router";
import type { LoaderFunctionArgs } from "react-router";

import type { Route } from "./+types/root";
import "./app.css";

import { getRequestSession } from "~/lib/auth/request-session.server";
import { listInstructorChatCourses } from "~/lib/auth/instructor-chat-courses.server";
import prisma from "~/lib/prisma.server";
import { getPolicies } from "~/lib/policy.server";
import {
  getExpiredPasswordRedirect,
  isPasswordExpiredForUser,
} from "~/lib/auth/password-expiry.server";
import { AssistiveUiProvider } from "~/components/assistive/assistive-ui-provider";
import { ThemeProvider } from "~/components/theme-provider";
import { Toaster } from "@eduai/ui/sonner";
import { UI_ACCENT_VALUES } from "@eduai/ui/accent";
import { PageLoader } from "@eduai/ui/page-loader";
import { StudentViewNotice } from "@eduai/ui/student-view-notice";
import { usePreviewTabSync } from "~/hooks/use-preview-tab-sync";
import { livePreviewLease } from "~/lib/auth/student-preview-lease.server";
import { NotFoundState } from "@eduai/ui/not-found-state";
import { UiPreferencesProvider } from "~/components/assistive/ui-preferences-provider";
import { PolicyProvider } from "~/components/policy/policy-gate";
import { BugReportCaptureProvider } from "~/contexts/bug-report-capture";
import { DEFAULT_ACCOUNT_PREFERENCES } from "~/lib/user-preferences";
import { isUiDensity, isUiTheme } from "~/lib/ui-preferences";
import { ThemeSyncInitializer } from "@eduai/ui/theme-sync-initializer";
import { THEME_BOOTSTRAP_SCRIPT } from "@eduai/ui/theme-bootstrap";
import { CoreTourProvider } from "~/components/tour/core-tour-provider";
import { useNonce } from "~/lib/nonce";
import { applySecurityHeaders } from "~/lib/security-headers.server";
import { hasValidServiceKey } from "~/lib/auth/guards.server";
import { loadAssistantGateSnapshot } from "~/lib/assistant/assistant-gate.server";
import {
  applyAssistantCorsHeaders,
  assistantCorsOrigin,
  assistantPreflightResponse,
} from "~/lib/assistant/extension-cors.server";

/**
 * Parse a URL-like value to its origin, skipping invalid or opaque (`null`)
 * origins so they cannot join the CSRF allow-list.
 */
function parseOrigin(value: string): string | null {
  try {
    const origin = new URL(value).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/**
 * Origins allowed to prove same-site intent for cookie-authenticated mutations.
 *
 * `request.url` is not a reliable public origin behind TLS-terminating Apache:
 * `@react-router/express` builds it from `req.protocol`, which stays `http`
 * because Express does not trust `X-Forwarded-Proto` by default. Browsers then
 * send `Origin: https://host` while `url.origin` is `http://host`, and a naive
 * equality check 403s every legitimate mutation. We do not enable `trust proxy`
 * or trust raw forwarded proto here — those are client-spoofable unless the
 * proxy layer is locked down.
 *
 * `BETTER_AUTH_URL` is the configured public origin (same source as
 * `authBaseURL`). `request.url`'s origin stays in the set so same-scheme
 * unit/dev requests still match without that env var.
 */
function trustedMutationOrigins(requestUrl: URL): Set<string> {
  const origins = new Set<string>();
  const configured =
    process.env.BETTER_AUTH_URL?.trim() ||
    import.meta.env.BETTER_AUTH_URL?.trim() ||
    "http://localhost:3000";
  const configuredOrigin = parseOrigin(configured);
  if (configuredOrigin) origins.add(configuredOrigin);
  const requestOrigin = parseOrigin(requestUrl.origin);
  if (requestOrigin) origins.add(requestOrigin);
  return origins;
}

function originMatchesTrusted(candidate: string, trusted: Set<string>): boolean {
  const origin = parseOrigin(candidate);
  return origin !== null && trusted.has(origin);
}

/**
 * Root middleware — the single request chokepoint that every route matches.
 *
 * Document (HTML) responses already get their nonce-based CSP and the static
 * headers from `entry.server.tsx`, so this only fills the responses that never
 * reach the document entry: `/api/*` resource routes, redirects, and errors.
 * Those get the static headers, prod HSTS, and a locked-down `default-src 'none'`
 * CSP (no nonce needed). Skipping HTML here avoids clobbering the nonce'd CSP.
 */
export const middleware: Route.MiddlewareFunction[] = [
  async ({ request }, next) => {
    const url = new URL(request.url);
    const isUnsafeMethod = !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase());
    const hasCookie = Boolean(request.headers.get("cookie"));
    const origin = request.headers.get("origin");
    // #1958: an extension's Penny widget calling an assistant endpoint.
    const corsOrigin = assistantCorsOrigin(request, url.pathname);
    if (corsOrigin && request.method.toUpperCase() === "OPTIONS") {
      return assistantPreflightResponse(corsOrigin);
    }

    // Origin is the primary browser proof. Referer and Fetch Metadata are
    // fallback evidence for clients that omit Origin. Missing or malformed
    // evidence fails closed for ambient-cookie mutations. A non-browser call
    // may bypass only by proving the configured service key in constant time.
    // Compare against the trusted origin set, not `url.origin` alone — see
    // `trustedMutationOrigins` for the TLS-terminating proxy mismatch.
    if (isUnsafeMethod && hasCookie) {
      const trusted = trustedMutationOrigins(url);
      let isSameOrigin = false;
      if (origin !== null) {
        isSameOrigin = originMatchesTrusted(origin, trusted) || corsOrigin !== null;
      } else {
        const referer = request.headers.get("referer");
        if (referer !== null) {
          isSameOrigin = originMatchesTrusted(referer, trusted);
        } else {
          isSameOrigin = request.headers.get("sec-fetch-site") === "same-origin";
        }
      }

      if (!isSameOrigin && !hasValidServiceKey(request)) {
        const blocked = new Response(JSON.stringify({ error: "CROSS_ORIGIN_MUTATION" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
        applySecurityHeaders(blocked.headers, {
          isProd: process.env.NODE_ENV === "production",
        });
        return blocked;
      }
    }

    // `.data` is React Router's internal single-fetch transport. This app does
    // not enable single-fetch (`future.v8_singleFetch`), so no legitimate
    // client request needs this public URL. Reject every variant rather than
    // relying on browser navigation headers, which are absent or spoofable on
    // direct/API-style requests and would otherwise expose loader payloads.
    if (url.pathname.endsWith(".data")) {
      const blocked = new Response("Not Found", { status: 404 });
      applySecurityHeaders(blocked.headers, {
        isProd: process.env.NODE_ENV === "production",
      });
      return blocked;
    }

    let response: Response;
    try {
      response = await next();
    } catch (error) {
      // A thrown 401/403/redirect still needs the CORS headers, or the extension sees an opaque failure.
      if (corsOrigin && error instanceof Response) {
        applyAssistantCorsHeaders(error.headers, corsOrigin);
      }
      throw error;
    }
    if (corsOrigin) applyAssistantCorsHeaders(response.headers, corsOrigin);
    const isHtml =
      response.headers.get("content-type")?.toLowerCase().includes("text/html") ?? false;
    if (!isHtml) {
      applySecurityHeaders(response.headers, {
        isProd: process.env.NODE_ENV === "production",
      });
    }
    return response;
  },
  // AUTH-06: the loader below only enforces password expiry for the HTML
  // document (page navigations); `/api/*` resource routes never reach it, so
  // an expired account could keep calling the API indefinitely. Enforce it
  // here too, at the same request chokepoint, for every `/api/*` call that
  // carries a session cookie. `/api/auth/*` (Better Auth's own handler) stays
  // exempt so an expired user can still sign out or call `changePassword` —
  // otherwise they'd be locked out with no way to fix it. Requests
  // authenticated only by `EDUAI_API_KEY` / `x-api-key` (no session cookie)
  // are unaffected: `getSession` returns null for them, so this never runs
  // for server-to-server calls from AI Tutor / Question Maker.
  async ({ request }, next) => {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/auth/")) {
      const session = await getRequestSession(request);
      if (session?.user && (await isPasswordExpiredForUser(session.user.id))) {
        return new Response(
          JSON.stringify({ error: "PASSWORD_EXPIRED", redirectTo: "/settings?expired=1" }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      }
    }
    return next();
  },
];

// No `links()` export: Outfit is self-hosted via @fontsource-variable/outfit,
// imported from @eduai/ui's base.css and bundled with the app stylesheet (#1221).

const GUEST_ROOT_PREFERENCES = {
  studentPreview: null,
  assistive: false,
  motionReduced: false,
  density: DEFAULT_ACCOUNT_PREFERENCES.density,
  theme: DEFAULT_ACCOUNT_PREFERENCES.theme,
  // Whether the signed-in user may issue invitations (UNIT_ADMIN gated by the
  // `unitAdmins.canInvite` policy). Resolved server-side and read by the sidebar
  // so the Invitations link doesn't depend on a client-side policy fetch.
  canInvite: false,
  // #1745: whether /instructor/chat would admit this user (vs. redirecting to
  // /dashboard). Drives the Course Assistant nav link on every route.
  canUseCourseAssistant: false,
  // Core stores course TAs as platform STUDENT users. Project that contextual
  // role once so shared app launchers can expose Question Maker without also
  // exposing it to ordinary students.
  hasTeachingAssistantEnrollment: false,
  // #1822: the help assistant's render condition, decided server-side through the
  // same gate `POST /api/assistant/ask` uses. Guests never get the widget.
  assistant: { mounted: false, docs: false },
} as const;

/**
 * Resolves account-level UI preferences for every page render.
 * Guests always get defaults, guaranteeing baseline UI on public pages.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  // getSession and getPolicies are independent — run them in parallel so a policy
  // cache-miss does not serialize behind the session lookup on every navigation.
  // Policy flags are resolved server-side (in-memory cached) and handed to the
  // client so gated controls render in their final enabled/disabled state from
  // the first paint — no client fetch, no enabled↔disabled flicker.
  const [session, policies] = await Promise.all([getRequestSession(request), getPolicies()]);

  if (!session?.user) {
    return { ...GUEST_ROOT_PREFERENCES, policies };
  }

  // #339: enforce annual password rotation. Skip the check on /settings and
  // /auth/* so the user can actually reach the change-password form and log out.
  const url = new URL(request.url);
  const isExempt = url.pathname.startsWith("/settings") || url.pathname.startsWith("/auth/");
  // #1369: the preference lookup and the expiry check depend only on `session.user.id`,
  // so fire the preference read first and await it last instead of serializing it behind
  // the expiry check on every authenticated render. `isPasswordExpiredForUser` is memoized
  // for 60s per process, so the saved round-trip lands on the cache miss — roughly one
  // render per user per minute — not on every render. The costs are one wasted
  // (primary-key indexed) preference read in the rare expired case, and a second pool
  // connection held for the length of the overlap.
  //
  // Deliberately not `Promise.all`/`allSettled`: both wait for the preference read to
  // settle before the expiry redirect can be returned, so a degraded DB would delay the
  // redirect to /settings by up to the pool timeout (P2024, ~10s). That redirect is the
  // only route a user has back to the change-password form, so it must not queue behind an
  // independent read. Awaiting the promise below still surfaces its rejection on the
  // non-expired path; the bare `.catch` only marks it handled so an early return cannot
  // raise an unhandled rejection.
  const preferencePromise = prisma.userPreference.findUnique({
    where: { userId: session.user.id },
    select: {
      assistDefault: true,
      motionReduced: true,
      density: true,
      theme: true,
    },
  });
  preferencePromise.catch(() => {});

  // Same helper as the /instructor/chat loader, so the nav link and the route
  // gate can't disagree (#1745).
  const courseAssistantCoursesPromise = listInstructorChatCourses(session.user);
  courseAssistantCoursesPromise.catch(() => {});
  const taEnrollmentPromise =
    session.user.role === "ADMIN"
      ? Promise.resolve(null)
      : prisma.enrollment.findFirst({
          where: { userId: session.user.id, role: "TA", isActive: true },
          select: { id: true },
        });
  taEnrollmentPromise.catch(() => {});
  // Never rejects: a gate read failure hides the assistant instead of failing the page.
  const assistantPromise = loadAssistantGateSnapshot(session.user.role);

  if (!isExempt) {
    const expiredRedirect = await getExpiredPasswordRedirect(session.user.id);
    if (expiredRedirect) return expiredRedirect;
  }
  const [row, courseAssistantCourses, taEnrollment, assistant, lease] = await Promise.all([
    preferencePromise,
    courseAssistantCoursesPromise,
    taEnrollmentPromise,
    assistantPromise,
    session.user.isTestStudent ? livePreviewLease(session.session.id, session.user.id) : null,
  ]);
  const canUseCourseAssistant = courseAssistantCourses.length > 0;
  const hasTeachingAssistantEnrollment = taEnrollment !== null;

  // ADMIN always sees its admin nav (incl. Invitations); only a UNIT_ADMIN's
  // link is policy-gated, so derive it from the already-resolved policy map.
  const canInvite =
    session.user.role === "UNIT_ADMIN" ? (policies["unitAdmins.canInvite"] ?? false) : false;

  return {
    assistive: row?.assistDefault ?? false,
    // Only the display fields belong in document hydration, not the lease reference.
    studentPreview: lease ? { courseId: lease.courseId, courseName: lease.courseName } : null,
    motionReduced: row?.motionReduced ?? false,
    density: isUiDensity(row?.density) ? row.density : DEFAULT_ACCOUNT_PREFERENCES.density,
    theme: isUiTheme(row?.theme) ? row.theme : DEFAULT_ACCOUNT_PREFERENCES.theme,
    canInvite,
    canUseCourseAssistant,
    hasTeachingAssistantEnrollment,
    assistant,
    policies,
  };
}

export function HydrateFallback() {
  return <PageLoader />;
}

export function Layout({ children }: { children: React.ReactNode }) {
  const nonce = useNonce();
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" href="/eduai-graduation.svg" type="image/svg+xml" />
        <Meta />
        {/* HydratedRouter does not retain ServerRouter's nonce context. */}
        <Links nonce={nonce} />
        {/* Inline script: apply the shared theme (cross-app cookie first, light by default, #2356)
            and the #2303 accent before hydration */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `${THEME_BOOTSTRAP_SCRIPT};(function(){try{var a=localStorage.getItem('accent');if(${JSON.stringify(UI_ACCENT_VALUES.filter((v) => v !== "default"))}.indexOf(a)>-1)document.documentElement.setAttribute('data-accent',a)}catch(e){}})()`,
          }}
        />
      </head>
      <body>
        {/* next-themes injects its own inline no-flash script; without the
            nonce our `script-src` blocks it. */}
        <ThemeProvider nonce={nonce}>
          {children}
          <Toaster />
        </ThemeProvider>
        <ScrollRestoration nonce={nonce} />
        <Scripts nonce={nonce} />
      </body>
    </html>
  );
}

/** Mark the ordinary route tree, including child failures, without making Layout depend on loader data. */
function PreviewFrame({
  preview,
  children,
}: {
  preview: Route.ComponentProps["loaderData"]["studentPreview"] | undefined;
  children: React.ReactNode;
}) {
  usePreviewTabSync(preview === undefined ? undefined : preview !== null);
  if (!preview) return children;
  return (
    <div className="grid h-svh grid-rows-[auto_minmax(0,1fr)]">
      <title>{`Student view · ${preview.courseName} | EduAI`}</title>
      <StudentViewNotice
        courseName={preview.courseName}
        exitHref={`/student-preview/${encodeURIComponent(preview.courseId)}`}
      />
      {/* Keep even fixed mobile navigation inside the remaining viewport, below the exit link. */}
      <div className="student-preview-viewport relative isolate [contain:strict] [container-type:size]">
        <div className="h-full overflow-auto">{children}</div>
      </div>
    </div>
  );
}

export default function App({ loaderData }: Route.ComponentProps) {
  return (
    <UiPreferencesProvider
      initialMotionReduced={loaderData?.motionReduced ?? false}
      initialDensity={loaderData?.density ?? DEFAULT_ACCOUNT_PREFERENCES.density}
    >
      <AssistiveUiProvider initialAssistive={loaderData?.assistive ?? false}>
        <PolicyProvider policies={loaderData?.policies ?? {}}>
          <ThemeSyncInitializer />
          <BugReportCaptureProvider>
            <CoreTourProvider>
              <PreviewFrame preview={loaderData?.studentPreview}>
                <Outlet />
              </PreviewFrame>
            </CoreTourProvider>
          </BugReportCaptureProvider>
        </PolicyProvider>
      </AssistiveUiProvider>
    </UiPreferencesProvider>
  );
}

export function ErrorBoundary({ error, loaderData }: Route.ErrorBoundaryProps) {
  return (
    <PreviewFrame preview={loaderData?.studentPreview}>
      <RootError error={error} />
    </PreviewFrame>
  );
}

function RootError({ error }: { error: unknown }) {
  // An unmatched URL lands here; it gets the same 404 page as a missing or
  // forbidden record (see RouteErrorState), just without the app shell. A 403
  // gets it too, as in AI Tutor's root, so a forbidden page never reads as
  // one that exists.
  if (isRouteErrorResponse(error) && (error.status === 404 || error.status === 403)) {
    return <NotFoundState standalone LinkComponent={Link} />;
  }

  let message = "Oops!";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = "Error";
    details = error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="pt-16 p-4 container mx-auto">
      <h1>{message}</h1>
      <p>{details}</p>
      {stack && (
        <pre className="w-full p-4 overflow-x-auto">
          <code>{stack}</code>
        </pre>
      )}
    </main>
  );
}
