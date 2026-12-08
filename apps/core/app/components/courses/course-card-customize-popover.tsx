import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconDotsVertical, IconX } from "@tabler/icons-react";
import {
  Button,
  COURSE_COLOR_PRESETS,
  Input,
  Label,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
  useMenuTooltip,
} from "@eduai/ui";

import {
  MAX_COURSE_NICKNAME_LENGTH,
  normalizeCourseCardColor,
  type CourseCardPreference,
} from "~/lib/courses/course-card-preferences";

interface CourseCardCustomizePopoverProps {
  courseName: string;
  courseCode?: string;
  preference?: CourseCardPreference;
  onApply: (update: CourseCardPreference | null) => void;
  /** The colour the card shows now, so the preview starts from it. */
  currentColor: string;
  /** "plain" draws the trigger for a white surface instead of a colour banner. */
  tone?: "banner" | "plain";
}

export function CourseCardCustomizePopover({
  courseName,
  courseCode,
  preference,
  onApply,
  currentColor,
  tone = "banner",
}: CourseCardCustomizePopoverProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const [frame, setFrame] = useState(0);
  const menuTip = useMenuTooltip(open);
  const [draftColor, setDraftColor] = useState<string | null>(null);
  const [draftNickname, setDraftNickname] = useState("");
  const [hexInput, setHexInput] = useState("");
  const openedFromKeyboard = useRef(false);

  const setTriggerNode = useCallback((node: HTMLButtonElement | null) => {
    triggerRef.current = node;
    anchorRef.current = node?.closest("article") ?? node;
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPosition((current) => (current === null ? current : null));
      return;
    }
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const card = anchor.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const margin = 16;
    const top = Math.min(
      Math.max(margin, card.top + (card.height - height) / 2),
      Math.max(margin, window.innerHeight - height - margin),
    );
    const left = Math.min(
      Math.max(margin, card.left + (card.width - width) / 2),
      Math.max(margin, window.innerWidth - width - margin),
    );
    setPosition((current) =>
      current && current.top === top && current.left === left ? current : { top, left },
    );
  }, [open, frame]);

  useEffect(() => {
    if (!open) return;
    const bump = () => setFrame((n) => n + 1);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const items = focusableIn(panel);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!(active instanceof Node) || !panel.contains(active)) return;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    window.addEventListener("resize", bump);
    window.addEventListener("scroll", bump, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", bump);
      window.removeEventListener("scroll", bump, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      if (openedFromKeyboard.current) {
        triggerRef.current?.focus({ preventScroll: true });
        openedFromKeyboard.current = false;
      }
      return;
    }
    if (!openedFromKeyboard.current) return;
    focusableIn(panelRef.current)[0]?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setDraftColor(preference?.color ?? null);
    setDraftNickname(preference?.nickname ?? "");
    setHexInput(preference?.color ?? "");
  }, [open, preference?.color, preference?.nickname]);

  const handleApply = () => {
    const normalized = normalizeCourseCardColor(hexInput);
    const color = normalized ?? draftColor ?? undefined;
    const nickname = draftNickname.trim();

    if (!color && !nickname) {
      onApply(null);
    } else {
      // Both drafts are seeded from the stored preference when the popover
      // opens, so an empty half here means the user cleared it. `undefined`
      // wins over the stored value in `mergeCourseCardPreference`'s spread,
      // which is what makes clearing one half actually stick.
      onApply({
        color: color || undefined,
        nickname: nickname || undefined,
      });
    }
    setOpen(false);
  };

  const previewColor = normalizeCourseCardColor(hexInput) ?? draftColor ?? currentColor;
  const previewTitle = draftNickname.trim() || courseName;

  const portalRoot = globalThis.document?.body;
  const panel =
    open && portalRoot
      ? createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={`Course appearance for ${courseName}`}
            className="fixed z-50 w-[min(100vw-2rem,320px)] rounded-md border bg-popover p-0 text-popover-foreground shadow-md"
            style={{
              top: position?.top ?? 0,
              left: position?.left ?? 0,
              visibility: position ? "visible" : "hidden",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border px-3 py-2">
              <p className="text-sm font-semibold text-foreground">Course appearance</p>
              <button
                type="button"
                aria-label="Close"
                className="rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-muted"
                onClick={() => setOpen(false)}
              >
                <IconX size={16} />
              </button>
            </div>

            <div className="space-y-3 p-3">
              {/* Live preview */}
              <div
                className="overflow-hidden rounded-lg border border-border shadow-sm"
                aria-hidden
              >
                <div
                  className="px-3 py-2 text-xs font-bold text-white"
                  style={{
                    background: `linear-gradient(138deg, ${previewColor} 0%, color-mix(in oklch, ${previewColor} 65%, black) 100%)`,
                  }}
                >
                  {courseCode ?? "CODE"}
                </div>
                <div
                  className="px-3 py-2 text-sm font-semibold text-foreground"
                  style={{ background: `color-mix(in oklab, ${previewColor} 8%, var(--card))` }}
                >
                  {previewTitle}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="course-nickname" className="text-xs text-muted-foreground">
                  Nickname <span className="font-normal">(only you see this)</span>
                </Label>
                <Input
                  id="course-nickname"
                  value={draftNickname}
                  placeholder={courseName}
                  maxLength={MAX_COURSE_NICKNAME_LENGTH}
                  onChange={(event) => setDraftNickname(event.target.value)}
                />
              </div>

              <div>
                <p className="mb-2 text-xs text-muted-foreground">Colour</p>
                <div className="grid grid-cols-5 gap-1.5">
                  {COURSE_COLOR_PRESETS.map((color) => {
                    const selected = draftColor === color;
                    return (
                      <button
                        key={color}
                        type="button"
                        aria-label={`Colour ${color}`}
                        aria-pressed={selected}
                        className={cn(
                          "h-7 w-7 rounded-full border-2 transition-transform hover:scale-105",
                          selected
                            ? "border-foreground ring-2 ring-ring ring-offset-2"
                            : "border-transparent",
                        )}
                        style={{ backgroundColor: color }}
                        onClick={() => {
                          setDraftColor(color);
                          setHexInput(color);
                        }}
                      />
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div
                  className="h-9 w-9 shrink-0 rounded-md border border-border"
                  style={{ backgroundColor: previewColor }}
                  aria-hidden
                />
                <Input
                  value={hexInput}
                  placeholder="Hex code, e.g. #1a76b8"
                  aria-label="Custom colour"
                  className="font-mono text-sm"
                  onChange={(event) => {
                    const value = event.target.value;
                    setHexInput(value);
                    const normalized = normalizeCourseCardColor(value);
                    if (normalized) setDraftColor(normalized);
                  }}
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button type="button" size="sm" onClick={handleApply}>
                  Apply
                </Button>
              </div>
            </div>
          </div>,
          portalRoot,
        )
      : null;

  return (
    <>
      <Tooltip {...menuTip.tooltipProps}>
        <TooltipTrigger asChild>
          <button
            ref={setTriggerNode}
            {...menuTip.triggerProps}
            type="button"
            aria-label={`Customize ${courseName}`}
            aria-expanded={open}
            className={cn(
              "flex h-8 w-8 items-center justify-center rounded-md",
              "transition-colors focus-visible:outline-none focus-visible:ring-2",
              tone === "banner"
                ? "text-white/90 hover:text-white hover:bg-white/20 focus-visible:ring-white/70"
                : "text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring",
            )}
            onClick={(event) => {
              event.stopPropagation();
              // A keyboard click (Enter/Space) has no pointer detail. Only then
              // move focus into the panel, so a mouse open looks the same.
              openedFromKeyboard.current = event.detail === 0;
              setOpen((value) => !value);
            }}
          >
            <IconDotsVertical size={16} />
          </button>
        </TooltipTrigger>
        <TooltipContent>Customize colour and name</TooltipContent>
      </Tooltip>
      {panel}
    </>
  );
}

function focusableIn(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])")];
}
