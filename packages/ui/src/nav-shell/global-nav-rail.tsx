import * as React from "react";
import { IconBug, IconChevronsLeft, IconChevronsRight } from "@tabler/icons-react";

import { Avatar } from "../avatar";
import { TooltipProvider } from "../ui/tooltip";
import { cn } from "../utils";
import { railListsApps } from "./app-rail-entries";
import {
  AppTile,
  NavAnchor,
  RailTooltip,
  activeTrayFor,
  coreLauncherApp,
  currentLauncherApp,
  currentSectionApp,
  isNavHrefActive,
  launcherShortName,
  switchAppLabel,
} from "./nav-shared";
import {
  AccountTrayPanel,
  AdminTrayPanel,
  AppsTrayPanel,
  CoursesTrayPanel,
  HelpTrayPanel,
  NavTray,
  RAIL_WIDTH,
  TRAY_TITLES,
} from "./nav-trays";
import type { NavOpenTray, NavShellLink, NavShellModel } from "./types";

// Width and the label's visibility follow both the saved collapse choice
// (`data-collapsed`) and the tablet breakpoint (`max-lg:`), so the right rail
// paints on first load without waiting for JS to read the viewport.
const TILE =
  "relative flex h-[70px] cursor-pointer flex-col items-center justify-center gap-1 px-1 text-sidebar-foreground transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsed=true]/rail:h-12 max-lg:h-12";
const TILE_REST =
  "mx-auto w-[76px] rounded-md hover:bg-[var(--color-sidebar-hover)] hover:text-white group-data-[collapsed=true]/rail:w-12 max-lg:w-12";
const TILE_ACTIVE =
  "w-full rounded-none bg-background text-foreground hover:bg-background hover:text-foreground";
// The app switcher replaces the logo: the current app's tile, with its short
// name underneath in labelled mode.
const APP_TILE =
  "relative mx-auto flex min-h-14 w-[76px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-md px-1 py-1.5 text-sidebar-foreground transition-none hover:bg-[var(--color-sidebar-hover)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsed=true]/rail:w-12 max-lg:w-12";
// Up to two lines, so a longer label ("Question Library") wraps as in Canvas
// instead of truncating.
const LABEL =
  "line-clamp-2 max-w-full break-words text-center text-[12px] leading-tight group-data-[collapsed=true]/rail:sr-only max-lg:sr-only";

export interface GlobalNavRailProps {
  model: NavShellModel;
  /** The saved collapse preference (desktop only; tablet is always icon-only). */
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  /** True when the rail is icon-only for any reason — drives tooltips and the tray offset. */
  iconOnly: boolean;
  openTray: NavOpenTray | null;
  onOpenTrayChange: React.Dispatch<React.SetStateAction<NavOpenTray | null>>;
  /** The Help tray's "Report a bug"; omitted when the app takes no bug reports. */
  onReportBug?: () => void;
}

/**
 * Canvas-style global navigation: a narrow navy rail with the icon stacked
 * over a short label. The top tile is the current app and opens the app
 * switcher; Account, Courses, Administration and Help open a flyout
 * tray; the rest navigate. Hidden below 768px, where the mobile header and
 * drawer take over.
 */
export function GlobalNavRail({
  model,
  collapsed,
  onCollapsedChange,
  iconOnly,
  openTray,
  onOpenTrayChange,
  onReportBug,
}: GlobalNavRailProps) {
  const activeTray = activeTrayFor(model);
  const currentApp = currentLauncherApp(model);
  // #2351: a role whose rail already lists the sibling apps directly
  // (`appRailEntries`, #2245) would see every one of them a second time in
  // this tray, so it only opens the switcher for a role that has no other
  // way to the other apps.
  const appSwitcherEnabled = !railListsApps(model.user.role);
  // #2351 (round 2): for everyone else, the top tile is instead a permanent
  // EduAI brand anchor — it no longer flips to whichever app you're on, so
  // switching apps doesn't read as "the whole sidebar changed." A second
  // tile right below it shows the section you're actually in.
  const coreApp = coreLauncherApp(model);
  const sectionApp = currentSectionApp(model);
  const railWidth = iconOnly ? RAIL_WIDTH.iconOnly : RAIL_WIDTH.full;
  const routeKey = activeTray ?? activeLinkKey(model);
  const settledKey = openTray ?? routeKey;
  // The icon under the pointer owns the white square immediately. A closing
  // tray must not hand it to the page icon for a frame before the click lands.
  const [pendingKey, setPendingKey] = React.useState<string | null>(null);
  React.useLayoutEffect(() => {
    if (pendingKey && pendingKey === settledKey) setPendingKey(null);
  }, [pendingKey, settledKey]);
  React.useEffect(() => {
    if (!pendingKey) return;
    const onUp = (event: PointerEvent) => {
      const target = event.target;
      const pressed = target instanceof Element ? target.closest("[data-nav-press]") : null;
      if (pressed?.getAttribute("data-nav-press") === pendingKey) return;
      setPendingKey(null);
    };
    window.addEventListener("pointerup", onUp);
    return () => window.removeEventListener("pointerup", onUp);
  }, [pendingKey]);
  const shownKey = pendingKey ?? settledKey;
  // The width animation is for the collapse button. Leave it off until after
  // the saved collapsed state is on screen, so opening Course Chat does not
  // play an expand-then-collapse.
  const [allowWidthMotion, setAllowWidthMotion] = React.useState(false);
  React.useEffect(() => {
    const id = requestAnimationFrame(() => setAllowWidthMotion(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const press = (key: string) => ({
    "data-nav-press": key,
    onPointerDown: () => setPendingKey(key),
  });

  const trayProps = (tray: NavOpenTray, title: string) => ({
    tray,
    title,
    open: openTray === tray,
    // A tray that closes because another one just opened must not clear that
    // newer choice.
    onOpenChange: (open: boolean) =>
      onOpenTrayChange((current) => (open ? tray : current === tray ? null : current)),
    railWidth,
    tooltip: iconOnly ? title : undefined,
  });

  const trayTrigger = (tray: NavOpenTray, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      data-nav-tray-trigger={tray}
      {...press(tray)}
      className={cn(TILE, shownKey === tray ? TILE_ACTIVE : TILE_REST)}
    >
      {icon}
      <span className={LABEL}>{label}</span>
    </button>
  );

  return (
    <TooltipProvider delayDuration={200}>
      <nav
        aria-label="Global"
        // Core's chat "focus mode" hides the rail through this hook (assistive-active-highlight.css).
        data-sidebar="sidebar"
        data-collapsed={collapsed}
        className={cn(
          "group/rail sticky top-0 z-50 hidden h-svh w-[84px] shrink-0 flex-col bg-sidebar text-sidebar-foreground data-[collapsed=true]:w-14 md:flex max-lg:w-14",
          allowWidthMotion && "transition-[width] duration-200 motion-reduce:transition-none",
        )}
      >
        <div className="flex shrink-0 justify-center py-1.5">
          {appSwitcherEnabled ? (
            <NavTray
              {...trayProps("apps", TRAY_TITLES.apps)}
              // Always tooltipped: in labelled mode the tile shows the app's name,
              // not what choosing it does.
              tooltip={TRAY_TITLES.apps}
              trigger={
                <button
                  type="button"
                  data-nav-tray-trigger="apps"
                  aria-label={switchAppLabel(currentApp)}
                  className={cn(
                    APP_TILE,
                    openTray === "apps" && "bg-[var(--color-sidebar-hover)] text-white",
                  )}
                >
                  <AppTile app={currentApp} size={29} badge />
                  <span className={LABEL}>{launcherShortName(currentApp)}</span>
                </button>
              }
            >
              <AppsTrayPanel model={model} />
            </NavTray>
          ) : (
            <div className="flex flex-col items-center gap-1">
              <div
                aria-label={launcherShortName(coreApp)}
                className={cn(APP_TILE, "cursor-default hover:bg-transparent hover:text-inherit")}
              >
                <AppTile app={coreApp} size={29} />
                <span className={LABEL}>{launcherShortName(coreApp)}</span>
              </div>
              <div
                aria-label={`Currently in ${sectionApp?.name ?? "this app"}`}
                className={cn(APP_TILE, "cursor-default hover:bg-transparent hover:text-inherit")}
              >
                <AppTile app={sectionApp} size={29} />
                <span className={LABEL}>{launcherShortName(sectionApp)}</span>
              </div>
            </div>
          )}
        </div>

        <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overflow-x-hidden py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <li>
            <NavTray
              {...trayProps("account", TRAY_TITLES.account)}
              trigger={trayTrigger(
                "account",
                "Account",
                <span aria-hidden="true">
                  <Avatar
                    name={model.user.name}
                    src={model.user.image ?? undefined}
                    size={22}
                    radius={11}
                    className="ring-2 ring-white/70"
                  />
                </span>,
              )}
            >
              <AccountTrayPanel model={model} />
            </NavTray>
          </li>
          {model.entries.map((entry) => {
            if (entry.kind === "link") {
              return (
                <li key={entry.link.key}>
                  <RailLink
                    link={entry.link}
                    pathname={model.pathname}
                    iconOnly={iconOnly}
                    highlighted={shownKey === entry.link.key}
                    press={press(entry.link.key)}
                  />
                </li>
              );
            }
            if (entry.kind === "tray" && entry.href) {
              return (
                <li key={entry.tray}>
                  <RailLink
                    link={{
                      key: entry.tray,
                      label: entry.label,
                      href: entry.href,
                      icon: entry.icon,
                    }}
                    pathname={model.pathname}
                    iconOnly={iconOnly}
                    active={activeTray === entry.tray}
                    highlighted={shownKey === entry.tray}
                    press={press(entry.tray)}
                  />
                </li>
              );
            }
            const icon = <entry.icon size={21} strokeWidth={1.6} aria-hidden="true" />;
            if (entry.kind === "panel") {
              const tray = `panel:${entry.key}` as const;
              return (
                <li key={tray}>
                  <NavTray
                    {...trayProps(tray, entry.label)}
                    trigger={trayTrigger(tray, entry.label, icon)}
                  >
                    {entry.render(() =>
                      onOpenTrayChange((current) => (current === tray ? null : current)),
                    )}
                  </NavTray>
                </li>
              );
            }
            return (
              <React.Fragment key={entry.tray}>
                <li>
                  <NavTray
                    {...trayProps(entry.tray, TRAY_TITLES[entry.tray])}
                    trigger={trayTrigger(entry.tray, entry.label, icon)}
                  >
                    {entry.tray === "courses" ? (
                      <CoursesTrayPanel model={model} open={openTray === "courses"} />
                    ) : entry.tray === "admin" ? (
                      <AdminTrayPanel model={model} />
                    ) : (
                      <HelpTrayPanel model={model} onReportBug={onReportBug} />
                    )}
                  </NavTray>
                </li>
                {entry.tray === "help" && onReportBug && (
                  <li>
                    <RailTooltip label="Report a bug" enabled={iconOnly}>
                      <button type="button" onClick={onReportBug} className={cn(TILE, TILE_REST)}>
                        <IconBug size={21} strokeWidth={1.6} aria-hidden="true" />
                        <span className={LABEL}>Report a bug</span>
                      </button>
                    </RailTooltip>
                  </li>
                )}
              </React.Fragment>
            );
          })}
        </ul>

        <RailTooltip label={collapsed ? "Expand navigation" : "Collapse navigation"} enabled>
          <button
            type="button"
            onClick={() => onCollapsedChange(!collapsed)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
            className="mx-auto mb-2 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-foreground hover:bg-[var(--color-sidebar-hover)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:hidden"
          >
            {collapsed ? (
              <IconChevronsRight size={16} aria-hidden="true" />
            ) : (
              <IconChevronsLeft size={16} aria-hidden="true" />
            )}
          </button>
        </RailTooltip>
      </nav>
    </TooltipProvider>
  );
}

function activeLinkKey(model: NavShellModel): string | null {
  for (const entry of model.entries) {
    if (
      entry.kind === "link" &&
      !entry.link.external &&
      !entry.link.disabled &&
      isNavHrefActive(model.pathname, entry.link.href)
    ) {
      return entry.link.key;
    }
  }
  return null;
}

function RailLink({
  link,
  pathname,
  iconOnly,
  active: activeOverride,
  highlighted,
  press,
}: {
  link: NavShellLink;
  pathname: string;
  iconOnly: boolean;
  /** Overrides the href match, for a tile that stands for a whole section. */
  active?: boolean;
  /** White square. The page's own icon stays unmarked while another is pressed. */
  highlighted: boolean;
  press: { "data-nav-press": string; onPointerDown: () => void };
}) {
  const active = activeOverride ?? (!link.external && isNavHrefActive(pathname, link.href));
  const body = (
    <>
      {link.icon && (
        <link.icon
          size={21}
          strokeWidth={1.6}
          aria-hidden="true"
          style={link.color ? { color: link.color } : undefined}
        />
      )}
      <span className={LABEL}>{link.label}</span>
    </>
  );

  if (link.disabled) {
    // #807: visible so users know the feature exists, but inert.
    return (
      <RailTooltip label={link.disabledReason ?? link.label} enabled>
        <span
          role="link"
          aria-disabled="true"
          tabIndex={0}
          data-tour={link.tourId}
          className={cn(TILE, TILE_REST, "cursor-not-allowed opacity-50 hover:bg-transparent")}
        >
          {body}
        </span>
      </RailTooltip>
    );
  }

  // A described link always gets the tooltip; icon-only, it names the link too.
  const tooltip = link.description
    ? iconOnly
      ? `${link.label}: ${link.description}`
      : link.description
    : link.label;
  return (
    <RailTooltip label={tooltip} enabled={iconOnly || Boolean(link.description)}>
      <NavAnchor
        href={link.href}
        external={link.external}
        onClick={link.onClick}
        data-tour={link.tourId}
        data-nav-press={press["data-nav-press"]}
        onPointerDown={press.onPointerDown}
        aria-current={active ? "page" : undefined}
        className={cn(TILE, highlighted ? TILE_ACTIVE : TILE_REST)}
      >
        {body}
      </NavAnchor>
    </RailTooltip>
  );
}
