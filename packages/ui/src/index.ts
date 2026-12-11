// ── Utilities ─────────────────────────────────────────────────────────────
export { cn, getInitials } from "./utils";

// ── Theme ──────────────────────────────────────────────────────────────────
export { ThemeProvider, useTheme } from "./theme-provider";
export { initThemeSync, broadcastThemeChange, closeThemeSync } from "./lib/theme-sync";
export type { Theme as ThemeType } from "./lib/theme-sync";
export { ThemeSyncInitializer } from "./theme-sync-initializer";
export { DEFAULT_THEME, THEME_BOOTSTRAP_SCRIPT, THEME_STORAGE_KEY } from "./lib/theme-bootstrap";

// ── Bug report ─────────────────────────────────────────────────────────────
export { BugReportDialog } from "./bug-report-dialog";
export { BugReportTriggerButton } from "./bug-report-trigger-button";
export type { BugReportType, BugReportSubmitData } from "./bug-report-dialog";

// ── Page help ──────────────────────────────────────────────────────────────
export { PageHelpButton, resolvePageHelp } from "./page-help";
export type {
  PageHelpButtonProps,
  PageHelpContent,
  PageHelpRoute,
  PageHelpTour,
} from "./page-help";

// ── Progressive contextual help ─────────────────────────────────────────────
export { HelpHint } from "./help-hint";
export type { HelpHintContent, HelpHintProps } from "./help-hint";

// ── Guided tours ───────────────────────────────────────────────────────────
export { TourProvider, useTour } from "./tour/tour-provider";
export type { TourContextValue, TourProviderProps } from "./tour/tour-provider";
export { TourOverlay } from "./tour/tour-overlay";
export type { TourOverlayProps } from "./tour/tour-overlay";
export { LocalTour } from "./tour/local-tour";
export type { LocalTourProps } from "./tour/local-tour";
export { hasSeenTour, markTourSeen } from "./tour/tour-dom";
export type {
  TourDefinition,
  TourLocation,
  TourPlacement,
  TourRoute,
  TourRoutes,
  TourStep,
} from "./tour/tour-engine";

// ── Domain components ──────────────────────────────────────────────────────
export { RoleBadge } from "./role-badge";
export type { RoleBadgeProps } from "./role-badge";
export { CourseColorBar, COURSE_COLORS } from "./course-color-bar";
export type { CourseColorBarProps } from "./course-color-bar";
export {
  COURSE_COLOR_PRESETS,
  DEFAULT_COURSE_PALETTE,
  courseThemeVars,
  courseHeroBackgroundStyle,
  resolvePaletteAccent,
  defaultColorIndexForCourse,
  paletteColorAtIndex,
} from "./course-theme";
export type { CourseAccentColor } from "./course-theme";
export { StatCard } from "./stat-card";
export type { StatCardProps } from "./stat-card";
export { EmptyState } from "./empty-state";
export type { EmptyStateProps } from "./empty-state";
export { NotFoundState } from "./not-found-state";
export type { NotFoundStateProps } from "./not-found-state";
export { MaterialList } from "./material-list";
export type { MaterialListProps, MaterialListItem } from "./material-list";
export { QuickActionsPanel } from "./quick-actions-panel";
export type { QuickActionsPanelProps, QuickAction } from "./quick-actions-panel";
export { SortableProvider, SortableItem, DragHandle } from "./sortable";
export type { SortableProviderProps, SortableItemProps, DragHandleProps } from "./sortable";
export { Avatar } from "./avatar";
export type { AvatarProps } from "./avatar";
export { PageHeading } from "./page-heading";
export type { PageHeadingProps } from "./page-heading";
export { useMenuTooltip } from "./use-menu-tooltip";
export { DropdownMenuWithTooltip } from "./dropdown-menu-with-tooltip";
export type { DropdownMenuWithTooltipProps } from "./dropdown-menu-with-tooltip";
export { CollapsibleSection } from "./collapsible-section";
export type { CollapsibleSectionProps } from "./collapsible-section";
export { Spinner } from "./spinner";
export type { SpinnerProps } from "./spinner";
export { PageLoader } from "./page-loader";
export type { PageLoaderProps } from "./page-loader";
export { SignOutCard } from "./sign-out-card";
export type { SignOutCardProps } from "./sign-out-card";
export { PermissionGate } from "./permission-gate";
export type { PermissionGateProps } from "./permission-gate";
export { CourseHeroCard } from "./course-hero-card";
export type { CourseHeroCardProps } from "./course-hero-card";
export { CourseTopicsHeroAction } from "./course-topics-hero-action";
export type { CourseTopicsHeroActionProps } from "./course-topics-hero-action";
export { HeroShell, HERO_GLASS_STYLE } from "./hero-shell";
export type { HeroShellProps } from "./hero-shell";
export { CourseCard } from "./course-card";
export type { CourseCardProps, CourseCardAction } from "./course-card";
export { CourseTile, CourseTileLinkButton } from "./course-tile";
export type { CourseTileLink, CourseTileLinkComponent, CourseTileProps } from "./course-tile";
export {
  CourseListView,
  buildStatusFilterGroup,
  buildTermFilterGroup,
  buildDepartmentFilterGroup,
} from "./course-list-view";
export type {
  CourseListViewProps,
  CourseListSection,
  CourseFilterGroup,
  CourseFilterOption,
} from "./course-list-view";
export { QuestionCard } from "./question-card";
export type {
  QuestionCardProps,
  QuestionCardChoice,
  QuestionCardStatus,
  QuestionDifficulty,
} from "./question-card";
export { AnswerOption } from "./answer-option";
export type { AnswerOptionProps, AnswerOptionState } from "./answer-option";
export { MaterialStatusIcon, MaterialStatusChip } from "./material-status";
export type {
  MaterialStatus,
  MaterialStatusIconProps,
  MaterialStatusChipProps,
} from "./material-status";
export { StatusBadge } from "./status-badge";
export type { StatusBadgeProps } from "./status-badge";
export { QuestionStatusBadge, questionStatus } from "./question-status-badge";
export type {
  QuestionStatusBadgeProps,
  QuestionStatus,
  QuestionStatusVariant,
} from "./question-status-badge";
export { VariantBadge, variantLabel } from "./variant-badge";
export type { VariantBadgeProps, VariantIdentity } from "./variant-badge";
export { PageTabs, PageTabsList, PageTabsTrigger, PageTabsContent } from "./page-tabs";
export type {
  PageTabsProps,
  PageTabsListProps,
  PageTabsTriggerProps,
  PageTabsContentProps,
} from "./page-tabs";
export { ConfirmDialog } from "./confirm-dialog";
export type { ConfirmDialogProps } from "./confirm-dialog";
export { SegmentedControl } from "./segmented-control";
export type { SegmentedControlProps, SegmentedControlOption } from "./segmented-control";
export { ThemeToggle } from "./theme-toggle";
export type { ThemeToggleProps } from "./theme-toggle";
export {
  BrandSwitcher,
  AppSwitcher,
  QUESTION_MAKER_ROLES,
  visibleAppsForRole,
} from "./app-launcher";
export type { BrandSwitcherProps, AppSwitcherProps, LauncherApp } from "./app-launcher";
export { getLauncherApps } from "./launcher-registry";
export { AI_TUTOR_TOOL, COURSE_CHAT_TOOL, studyToolFor } from "./study-tools";
export type { StudyTool, StudyToolId } from "./study-tools";
export type { LauncherAppId, LauncherAppUrls, GetLauncherAppsOptions } from "./launcher-registry";
export * from "./nav-shell";
export { CommandPalette, CommandSearchButton, buildAppSwitcherGroup } from "./command-palette";
export type {
  CommandPaletteProps,
  CommandPaletteGroup,
  CommandPaletteItem,
  CommandSearchButtonProps,
} from "./command-palette";
export { CourseSwitcher } from "./course-switcher";
export type {
  CourseSwitcherProps,
  CourseSwitcherOption,
  CourseSwitcherId,
} from "./course-switcher";
export { AIServiceIndicators, isServiceActive } from "./ai-service-indicators";
export type {
  AIServiceIndicatorsProps,
  ServiceStatus,
  ServiceState,
} from "./ai-service-indicators";
export { AIServiceHistoryPanel } from "./ai-service-history-panel";
export type { AIServiceHistoryPanelProps } from "./ai-service-history-panel";
export {
  HistoryServerSection,
  HistoryLegend,
  HISTORY_STATE_CLASS,
  HISTORY_STATE_WORD,
} from "./ai-service-history-rows";
export type {
  HistoryServerSectionProps,
  HistoryLegendProps,
  HistoryPayload,
  HistoryServer,
  HistoryModel,
  HistoryBucket,
  HistoryBucketState,
} from "./ai-service-history-rows";
export { useAiServiceStatus } from "./hooks/use-ai-service-status";
export type {
  AiServiceStatusPair,
  UseAiServiceStatusOptions,
  UseAiServiceStatusResult,
} from "./hooks/use-ai-service-status";
export { useHistoryOnOpen } from "./hooks/use-history-on-open";
export type { UseHistoryOnOpenOptions, UseHistoryOnOpenResult } from "./hooks/use-history-on-open";
export { AccessibilitySettings, UI_ACCENT_VALUES } from "./settings/accessibility-settings";
export type {
  AccessibilitySettingsProps,
  UiAccent as AccessibilityUiAccent,
  UiDensity as AccessibilityUiDensity,
  UiTheme as AccessibilityUiTheme,
} from "./settings/accessibility-settings";
export { BugReportsAdminView } from "./bug-reports/bug-reports-admin-view";
export type { BugReportsAdminViewProps } from "./bug-reports/bug-reports-admin-view";
export type {
  AdminBugReportRow,
  ArchiveResolvedResult,
  BugReportStatus,
  BugReportContext,
  ReporterNoteDelivery,
  ReporterNoteInput,
} from "./bug-reports/types";
export {
  BUG_TYPE_LABELS,
  STATUS_LABELS,
  STATUS_OPTIONS,
  buildBugReportCopyText,
  getReporterLabel,
  getContextLabel,
  sortReports,
  CORE_STATUS_TO_UI,
  UI_STATUS_TO_CORE,
  toUiStatus,
  normalizeAdminBugReportRow,
} from "./bug-reports/bug-reports-utils";
export type { RawAdminBugReport } from "./bug-reports/bug-reports-utils";
export { SettingsPageScaffold } from "./settings/settings-page-scaffold";
export type { SettingsPageScaffoldProps, SettingsTab } from "./settings/settings-page-scaffold";
export { ProvidersTable } from "./settings/providers-table";
export type { ProvidersTableProps, AIProviderRow } from "./settings/providers-table";
export { ProviderFormDialog } from "./settings/provider-form-dialog";
export type {
  ProviderFormDialogProps,
  ProviderFormData,
  AIProviderRecord,
} from "./settings/provider-form-dialog";

// ── Canonical academic-term model ──────────────────────────────────────────
export {
  TERM_CODES,
  isTermCode,
  termFromMonth,
  termFromDate,
  termInfoFromDate,
  termInfoFromDateInput,
  normalizeTerm,
  termName,
  courseSwitcherSublabel,
  termLabel,
  termLabelLong,
  termSortKey,
  compareByTerm,
  groupCoursesByTerm,
} from "./lib/term";
export type { AcademicTerm, TermCode, TermInfo, CourseTermGroup } from "./lib/term";
export { parseDateInputValue, formatDateInputValue } from "./lib/date-input";

// ── Analytics charts ───────────────────────────────────────────────────────
export { DonutChart } from "./charts/donut-chart";
export type { DonutChartProps, DonutSegment } from "./charts/donut-chart";
export { MeterBar } from "./charts/meter-bar";
export type { MeterBarProps } from "./charts/meter-bar";
export { StackedBar } from "./charts/stacked-bar";
export type { StackedBarProps, StackedSegment } from "./charts/stacked-bar";
export { PanelCard } from "./charts/panel-card";
export type { PanelCardProps } from "./charts/panel-card";
export { QuestionAnalytics } from "./charts/question-analytics";
export type { QuestionAnalyticsProps } from "./charts/question-analytics";

// ── DS-aligned shadcn primitives ───────────────────────────────────────────
export { Button, buttonVariants } from "./ui/button";
export {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  CardAction,
} from "./ui/card";
export { Badge, badgeVariants } from "./ui/badge";
export type { BadgeVariant } from "./ui/badge";
export { Input } from "./ui/input";

// ── shadcn primitives ──────────────────────────────────────────────────────
export * from "./ui/accordion";
export * from "./ui/alert";
export * from "./ui/alert-dialog";
export * from "./ui/aspect-ratio";
// Avatar: export AvatarImage/AvatarFallback only — Avatar root conflicts with DS Avatar above
export { AvatarImage, AvatarFallback } from "./ui/avatar";
export * from "./ui/breadcrumb";
export * from "./ui/button-group";
export * from "./ui/calendar";
export * from "./ui/date-picker-field";
export * from "./ui/carousel";
export * from "./ui/chat-container";
export * from "./ui/checkbox";
export * from "./ui/code-block";
export * from "./ui/collapsible";
export * from "./ui/command";
export * from "./ui/context-menu";
export * from "./ui/dialog";
export * from "./ui/drawer";
export * from "./ui/dropdown-menu";
export * from "./ui/form";
export * from "./ui/hover-card";
export * from "./ui/input-group";
export * from "./ui/input-otp";
export * from "./ui/label";
export * from "./ui/loader";
export * from "./ui/markdown";
export * from "./ui/markdown-styles";
export { LazyStreamdown } from "./ui/lazy-streamdown";
export * from "./ui/menubar";
export * from "./ui/navigation-menu";
export * from "./ui/pagination";
export * from "./ui/popover";
export * from "./ui/progress";
export * from "./ui/prompt-input";
export * from "./ui/prompt-suggestion";
export * from "./ui/radio-group";
export * from "./ui/resizable";
export * from "./ui/response-stream";
export * from "./ui/scroll-area";
export * from "./ui/scroll-button";
export * from "./ui/select";
export * from "./ui/separator";
export * from "./ui/sheet";
export * from "./ui/skeleton";
export * from "./ui/slider";
export * from "./ui/sonner";
export * from "./ui/switch";
export * from "./ui/table";
export * from "./ui/tabs";
export * from "./ui/textarea";
export * from "./ui/toggle";
export * from "./ui/toggle-group";
export * from "./ui/tool";
export * from "./ui/tooltip";
export * from "./ui/sidebar";
export * from "./ui/message";
export { useIsMobile } from "./hooks/use-mobile";
export { Combobox, MultiSelect } from "./ui/combobox";
export type { ComboboxOption, ComboboxProps, MultiSelectProps } from "./ui/combobox";
export { DetailPageScaffold } from "./detail-page-scaffold";
export type { DetailPageScaffoldProps } from "./detail-page-scaffold";

export { GettingStartedButton, OnboardingChecklist, PageTourButton } from "./onboarding/onboarding";
export type { OnboardingTask } from "./onboarding/onboarding";
export type { OnboardingPlatform } from "./onboarding/catalog";
