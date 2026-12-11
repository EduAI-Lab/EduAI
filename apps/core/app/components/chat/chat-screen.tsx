import type { JsonObject } from "~/lib/json-value";
import { useChat } from "@ai-sdk/react";
import type { Message } from "ai";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  useFetcher,
  useLocation,
  useNavigate,
  useNavigation,
  useOutletContext,
  useSearchParams,
} from "react-router";

import { CoreAppShell } from "~/components/layout/core-app-shell";
import type { ChatSubmitOptions } from "~/components/chat/chat-input";
import { ChatCourseScopedView } from "~/components/chat/chat-course-scoped-view";
import { ChatHistoryColumn, ChatHistoryHeaderActions } from "~/components/chat/chat-history-panel";
import { withLiveMessageCount } from "~/components/chat/chat-history-utils";
import { ChatPrivacyNoticeDialog } from "~/components/chat/chat-privacy-notice-dialog";
import { ChatTranscriptViewer } from "~/components/chat/chat-transcript-viewer";
import { useCourseSwitchConfirmation } from "~/components/chat/use-course-switch-confirmation";
import type { ChatCourseOption, ChatModelOption } from "~/components/chat/chat-view-types";
import { useApiKeys } from "~/hooks/use-api-keys";
import type { ChatTranscript } from "~/hooks/api/use-chat-history";
import { useChatHistory } from "~/hooks/api/use-chat-history";
import { useAssistiveUi } from "~/components/assistive/assistive-ui-provider";
import { CHAT_MESSAGE_INPUT_ID } from "~/components/assistive/active-highlight";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  ConfirmDialog,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@eduai/ui";
import { describeStudentChatError } from "~/lib/chat-error-copy";
import { useCourses } from "~/hooks/api/use-courses";
import { useAssistiveReorientation } from "~/hooks/use-assistive-reorientation";
import { postAssistiveClientEvent } from "~/lib/assistive-events.client";
import {
  acknowledgeChatPrivacyNotice,
  hasAcknowledgedChatPrivacyNotice,
} from "~/lib/chat/chat-privacy-notice";
import { logChatApiResponse, logChatUseChatError } from "~/lib/chat-client-log";
import { cancelChatRequest, fetchChatWithRequestId } from "./chat-request-cancellation";
import { resolveCourseChangeAction } from "./chat-course-change";
import { isAutoRoutingModelId } from "~/lib/chat-auto-model";
import { usePersistedChatModel } from "~/lib/chat/chat-model-preference";
import { MORE_DETAIL_REQUEST } from "~/lib/chat/more-detail";
import type { ChatBaseData } from "~/lib/chat/chat-route.server";
import { asJsonObject, asPresentText, asText } from "~/lib/json-value";
import { resolveChromeCourseCode, useChatChrome } from "~/components/chat/chat-chrome";
import { type OwnChatHistory } from "~/routes/chat-layout";
import {
  resolvedModelIdFromMessage,
  wasAutoRoutedFromMessage,
  adhdAssistFromMessage,
  ragSourcesFromMessage,
  ragTopicsFromMessage,
} from "~/lib/chat/chat-message-metadata";

type StoredReplyFlags = {
  hitLongOutputCap?: boolean;
  incomplete?: boolean;
};

export interface ChatScreenProps {
  /** Base loader data resolved by both `/chat` and `/chat/:chatId`. */
  data: ChatBaseData;
  /**
   * Transcript hydrated from the DB by the `/chat/:chatId` route loader, or null
   * on `/chat` (blank conversation). Non-editable transcripts open read-only.
   * The route is the single source of truth — there is no sessionStorage restore.
   */
  initialTranscript: ChatTranscript | null;
}

type ChatNavigationState = {
  focusMode?: boolean;
  selectedModel?: string;
};

function useChatCourseSelection({
  editableTranscript,
  lastCourseCode,
}: {
  editableTranscript: ChatTranscript | null;
  lastCourseCode: string | null;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  // Course picker, not a table — one bounded page instead of the whole list (#1041).
  // Facets are only consumed by the course-list filter toolbar, so skip them.
  const { courses, loading: coursesLoading } = useCourses({
    pageSize: 200,
    includeFacets: false,
    loadAll: true,
  });
  // Every chat is course-scoped now (global/no-course chat was removed). The
  // course list is already RBAC-filtered: ADMIN sees all courses, UNIT_ADMIN
  // sees courses in their authorized units, others see their enrollments.
  const availableCourses: ChatCourseOption[] = courses.map((course) => ({
    id: course.id,
    name: course.name,
    code: course.code,
    isLearner: course.callerEnrollmentRole === "STUDENT",
  }));
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(
    editableTranscript?.chat.courseId ?? searchParams.get("courseId") ?? null,
  );
  const requestedCourseCodeRef = useRef(
    editableTranscript?.chat.courseCode ?? searchParams.get("courseCode") ?? lastCourseCode,
  );
  const selectedCourse = availableCourses.find((course) => course.id === selectedCourseId);
  // #1963: a student in this course sees topics and a status-only search chip.
  const learnerView = selectedCourse?.isLearner === true;
  const selectedCourseCode = selectedCourse?.code ?? editableTranscript?.chat.courseCode ?? null;
  // A course id handed over in the URL. The state initializer applies the one
  // present on first load; one that arrives later (the Course Chat rail's
  // Courses tray, #1996) is applied by ChatScreen through its course-change
  // rule. Either way the handoff parameters are stripped once read — the
  // composer's "clean URL" state depends on that (see
  // "disables the composer until the new course and its clean URL have both
  // loaded" in ChatScreen.test.tsx). The rail's AI Tutor/Question Maker links
  // learn the live course a different way instead (`chrome.setBridge` below,
  // review on #2360), rather than fighting over this URL.
  const incomingCourseId = searchParams.get("courseId");
  useEffect(() => {
    if (!searchParams.has("courseId") && !searchParams.has("courseCode")) return;
    const next = new URLSearchParams(searchParams);
    next.delete("courseId");
    next.delete("courseCode");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // Default to a course so chat always has context (no "no course" option). Picks
  // the first available course unless a valid one is already selected.
  useEffect(() => {
    if (availableCourses.length === 0) return;
    if (selectedCourseId && availableCourses.some((course) => course.id === selectedCourseId))
      return;

    const requestedCode = requestedCourseCodeRef.current;
    const requestedCourse = requestedCode
      ? availableCourses.find((course) => course.code === requestedCode)
      : null;
    setSelectedCourseId(requestedCourse?.id ?? availableCourses[0].id);
  }, [selectedCourseId, availableCourses]);

  // Blank until the course list arrives, or until a new chat applies its
  // default. A chat that has already settled with no course is not pending —
  // the breadcrumb has to clear instead of keeping the previous course.
  const courseCodePending =
    !selectedCourseCode &&
    (coursesLoading ||
      (availableCourses.length > 0 &&
        !availableCourses.some((course) => course.id === selectedCourseId)));

  return {
    availableCourses,
    disabledReason: !coursesLoading && availableCourses.length === 0 ? "no-courses" : undefined,
    selectedCourseId,
    setSelectedCourseId,
    selectedCourseCode,
    courseCodePending,
    learnerView,
    incomingCourseId,
  };
}

export function ChatScreen({ data, initialTranscript }: ChatScreenProps) {
  const { chatModels, assistModelId, routerAutoEnabled, user, assistDefault, lastCourseCode } =
    data;
  // Only an editable (owned) transcript seeds the live composer; everything else
  // opens in the read-only viewer.
  const editableTranscript =
    initialTranscript && initialTranscript.canEdit ? initialTranscript : null;

  const navigate = useNavigate();
  const navigation = useNavigation();
  const location = useLocation();
  const navigationState = location.state as ChatNavigationState | null;
  const { assistive, setAssistive } = useAssistiveUi();
  const {
    availableCourses,
    disabledReason,
    selectedCourseId,
    setSelectedCourseId,
    selectedCourseCode,
    courseCodePending,
    learnerView,
    incomingCourseId,
  } = useChatCourseSelection({
    editableTranscript,
    lastCourseCode,
  });

  const isStudentWithCourseChat = user.role === "STUDENT";
  // An empty list only means "not enrolled" once the fetch has actually
  // resolved. Answering the first message on `/chat` replaces the route with
  // `/chat/:id`, which remounts this screen — without the loading gate the
  // fresh `useCourses` call restarted at `[]` and flashed the not-enrolled
  // overlay over the reply that was still streaming (#1517).
  const [selectedModel, setSelectedModel] = usePersistedChatModel({
    userId: user.id,
    chatModels,
    routerAutoEnabled,
    navigatedModel: navigationState?.selectedModel,
  });
  const [chatId, setChatId] = useState<string | null>(editableTranscript?.chat.id ?? null);
  const [systemPrompt, setSystemPrompt] = useState<string | null>(
    editableTranscript?.chat.systemPrompt ?? null,
  );
  const [adhdAssist, setAdhdAssist] = useState(
    editableTranscript ? Boolean(editableTranscript.chat.adhdAssist) : (assistDefault ?? assistive),
  );
  const configuredAssistModelId =
    assistModelId && chatModels.some((model) => model.id === assistModelId) ? assistModelId : null;
  const modelForAssist = useCallback(
    (assistEnabled: boolean) =>
      assistEnabled && isAutoRoutingModelId(selectedModel)
        ? (configuredAssistModelId ?? selectedModel)
        : selectedModel,
    [configuredAssistModelId, selectedModel],
  );
  const [readOnlyTranscript, setReadOnlyTranscript] = useState<ChatTranscript | null>(
    initialTranscript && !initialTranscript.canEdit ? initialTranscript : null,
  );
  // Focus mode and the explicit model choice are carried across the
  // /chat -> /chat/:chatId replace-navigation below. That route swap remounts
  // ChatScreen (see chat.$chatId.tsx's key), so uncarried state would reset to
  // its defaults — notably switching a concrete model back to Auto. focusMode
  // is read via focusModeRef at those call sites (see below) to avoid a
  // stale-closure revert (#1244); selectedModel is read directly since the
  // model selector is disabled while a request is in flight.
  const [focusMode, setFocusMode] = useState(Boolean(navigationState?.focusMode));
  // onFinish/handleSystemPromptSave fire after the user may have toggled Focus
  // Mode mid-response; a ref keeps the replace-navigation below reading the
  // live value instead of whatever was true when that callback was bound (#1244).
  const focusModeRef = useRef(focusMode);
  useEffect(() => {
    focusModeRef.current = focusMode;
  }, [focusMode]);
  const [reorientationEpoch, setReorientationEpoch] = useState(0);
  const [webToolsEnabled, setWebToolsEnabled] = useState(false);
  /** Persisted/header registry ids keyed by their assistant message id. */
  const [routedModelByMessageId, setRoutedModelByMessageId] = useState<Record<string, string>>(
    () => {
      const hydrated: Record<string, string> = {};
      for (const message of editableTranscript?.messages ?? []) {
        const id = asPresentText(message.id);
        const resolvedModelId = resolvedModelIdFromMessage(message);
        if (id && resolvedModelId) hydrated[id] = resolvedModelId;
      }
      return hydrated;
    },
  );
  /** Latest streamed response registry id (shown on the in-flight assistant bubble). */
  const [streamingRoutedRegistryId, setStreamingRoutedRegistryId] = useState<string | null>(null);
  /**
   * Whether each assistant message's request was sent with an auto mode
   * selected, keyed by message id — captured at send time so switching the
   * selector afterward doesn't retroactively change older messages' labels.
   */
  const [wasAutoRoutedByMessageId, setWasAutoRoutedByMessageId] = useState<Record<string, boolean>>(
    () => {
      const hydrated: Record<string, boolean> = {};
      for (const message of editableTranscript?.messages ?? []) {
        const id = asPresentText(message.id);
        if (id && resolvedModelIdFromMessage(message)) {
          hydrated[id] = wasAutoRoutedFromMessage(message);
        }
      }
      return hydrated;
    },
  );
  const [streamingWasAutoRouted, setStreamingWasAutoRouted] = useState(false);
  /**
   * Whether Assist was on for each assistant message's request, keyed by
   * message id — captured at send time so toggling Assist afterward doesn't
   * retroactively reformat older messages (#1671). Legacy rows persisted
   * before this metadata existed are simply absent from the map, and the
   * consuming layout falls back to the live toggle for those.
   */
  const [adhdAssistByMessageId, setAdhdAssistByMessageId] = useState<Record<string, boolean>>(
    () => {
      const hydrated: Record<string, boolean> = {};
      for (const message of editableTranscript?.messages ?? []) {
        const id = asPresentText(message.id);
        const wasAssist = adhdAssistFromMessage(message);
        if (id && wasAssist !== undefined) hydrated[id] = wasAssist;
      }
      return hydrated;
    },
  );
  const [streamingAdhdAssist, setStreamingAdhdAssist] = useState(false);
  /**
   * Course materials retrieved for each assistant message, keyed by message id
   * (#1936) — the server's list, shown under the reply in place of the model's
   * own citations. Absent for turns that ran no course retrieval.
   */
  const [ragSourcesByMessageId, setRagSourcesByMessageId] = useState<Record<string, string[]>>(
    () => {
      const hydrated: Record<string, string[]> = {};
      for (const message of editableTranscript?.messages ?? []) {
        const id = asPresentText(message.id);
        const ragSources = ragSourcesFromMessage(message);
        if (id && ragSources) hydrated[id] = ragSources;
      }
      return hydrated;
    },
  );
  /** Topics each student turn shows in place of file titles, keyed by message id (#1963). */
  const [ragTopicsByMessageId, setRagTopicsByMessageId] = useState<Record<string, string[]>>(() => {
    const hydrated: Record<string, string[]> = {};
    for (const message of editableTranscript?.messages ?? []) {
      const id = asPresentText(message.id);
      const ragTopics = ragTopicsFromMessage(message);
      if (id && ragTopics) hydrated[id] = ragTopics;
    }
    return hydrated;
  });
  /** Id of the assistant message currently being re-generated for a toggled Assist mode (#1246). */
  const [regeneratingMessageId, setRegeneratingMessageId] = useState<string | null>(null);
  /**
   * Session-only cache of the last message's content per Assist variant, keyed
   * by message id then "true"/"false" — avoids re-hitting the model every time
   * the user flips the toggle back and forth on the same response.
   */
  const assistVariantCacheRef = useRef<
    Record<
      string,
      Partial<Record<"true" | "false", { content: string; sources?: string[]; topics?: string[] }>>
    >
  >({});
  /**
   * Synchronous in-flight guard for the regenerate call below — a ref (not
   * `regeneratingMessageId` state) because a rapid second toggle click can
   * fire before React commits the re-render that disables the Assist button,
   * so a state read at that point would still see the pre-click value.
   */
  const regeneratingRef = useRef(false);
  const pendingRoutedRegistryIdRef = useRef<string | null>(null);
  const pendingWasAutoRoutedRef = useRef(false);
  const pendingAdhdAssistRef = useRef(false);
  const wasLoadingRef = useRef(false);
  const mountTimeRef = useRef(Date.now());
  const promptSubmitInFlightRef = useRef(false);
  const pendingNavigateChatId = useRef<string | null>(null);
  // ChatScreen creates the CurrentUserIdProvider below this hook, inside
  // CoreAppShell. Pass the loader-owned user id explicitly so this instance
  // and the nested ChatInput instance address the same module-level key store.
  // Otherwise they alternate between the anonymous and authenticated owners,
  // repeatedly resetting the store until React trips its update-depth guard.
  const { getValidApiKeys } = useApiKeys(user.id);
  const prefsFetcher = useFetcher();
  const [privacyNoticeOpen, setPrivacyNoticeOpen] = useState(false);
  const chrome = useChatChrome();
  const layoutHistory = useOutletContext<OwnChatHistory | undefined>();
  // Component tests and other isolated renders do not have the route layout.
  // Keep a disabled local hook for those renders so hook order stays stable.
  const localHistory = useChatHistory({
    scope: "own",
    limit: 50,
    enabled: layoutHistory === undefined,
  });
  const {
    chats,
    isLoading: historyLoading,
    error: historyError,
    refresh: refreshHistory,
  } = layoutHistory ?? localHistory;
  const [cappedMessageIds, setCappedMessageIds] = useState<Set<string>>(() => {
    const cappedIds = new Set<string>();

    for (const message of editableTranscript?.messages ?? []) {
      const metadata = message.metadata as StoredReplyFlags | undefined;

      const messageId = asPresentText(message.id);
      if (messageId && message.role === "assistant" && metadata?.hitLongOutputCap === true) {
        cappedIds.add(messageId);
      }
    }

    return cappedIds;
  });

  // Saved replies cut off mid-stream (#2269); a live failure shows the error banner instead.
  const [incompleteMessageIds, setIncompleteMessageIds] = useState<Set<string>>(() => {
    const ids = new Set<string>();
    for (const message of editableTranscript?.messages ?? []) {
      const metadata = message.metadata as StoredReplyFlags | undefined;
      const messageId = asPresentText(message.id);
      if (messageId && message.role === "assistant" && metadata?.incomplete === true) {
        ids.add(messageId);
      }
    }
    return ids;
  });

  const persistPreference = useCallback(
    (updates: { assistDefault?: boolean; lastCourseCode?: string | null }) => {
      prefsFetcher.submit(updates, {
        method: "post",
        encType: "application/json",
      });
    },
    [prefsFetcher],
  );

  // Students see a first-visit privacy notice explaining course-chat visibility.
  useEffect(() => {
    if (!isStudentWithCourseChat) return;
    if (!hasAcknowledgedChatPrivacyNotice(user.id)) {
      setPrivacyNoticeOpen(true);
    }
  }, [isStudentWithCourseChat, user.id]);

  const handlePrivacyNoticeAcknowledge = useCallback(() => {
    acknowledgeChatPrivacyNotice(user.id);
    setPrivacyNoticeOpen(false);
  }, [user.id]);

  // Mirror the loaded chat's assist setting into the global assistive UI without
  // re-persisting it (silent). Runs once per mounted chat — the /chat/:chatId
  // route is keyed by chatId, so switching chats remounts and re-seeds.
  useEffect(() => {
    if (editableTranscript) {
      setAssistive(Boolean(editableTranscript.chat.adhdAssist), {
        silent: true,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = document.documentElement;
    if (focusMode) {
      el.setAttribute("data-assistive-focus-mode", "true");
    } else {
      el.removeAttribute("data-assistive-focus-mode");
    }
    return () => el.removeAttribute("data-assistive-focus-mode");
  }, [focusMode]);

  // Lock document scroll while chat owns an internal message scroller — otherwise
  // the page can grow past the composer and show empty space underneath.
  // The chat layout owns this lock so switching conversations does not release
  // it and shift the page. Standalone renders (tests) still lock it here.
  useEffect(() => {
    if (chrome) return;
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
    };
  }, [chrome]);

  useAssistiveReorientation({
    enabled: assistive && reorientationEpoch > 0,
    adhdAssist,
    chatId,
    epoch: reorientationEpoch,
  });

  const requestMetadata = {
    chatMode: "learning" as const,
    model: modelForAssist(adhdAssist),
    courseId: selectedCourseId || undefined,
    courseCode: selectedCourseCode || undefined,
    chatId: chatId || undefined,
    systemPrompt: systemPrompt || undefined,
    adhdAssist,
  };
  const activeRequestIdRef = useRef<string | null>(null);
  const chatFetch = useCallback<typeof fetch>(
    (input, init) => fetchChatWithRequestId(activeRequestIdRef, input, init),
    [],
  );

  const {
    messages,
    input,
    handleInputChange,
    handleSubmit,
    isLoading,
    stop,
    append,
    setMessages,
    setInput,
    // #1510: the SDK has published this all along; chat-screen never read it,
    // which is the whole reason a failed turn was invisible to the student.
    error: chatRequestError,
    reload,
  } = useChat({
    api: "/api/chat",
    fetch: chatFetch,
    // Seed the composer from the route loader's transcript (DB is the source of
    // truth). Blank on /chat; full history on /chat/:chatId for owned chats.
    initialMessages: (editableTranscript?.messages as Message[] | undefined) ?? undefined,
    // Persist stable client message ids to the server. Without this, AI SDK v4
    // strips `id` from the request body, so the server stamps a fresh UUID for
    // every user message on every turn — defeating the (chatId, messageId)
    // dedup and re-saving the entire user history each turn (chat-history dup bug).
    sendExtraMessageFields: true,
    body: requestMetadata,
    // #487: send only the latest turn to the server, not the full history.
    // Spreads requestBody (carrying the stable message id from
    // sendExtraMessageFields) so dedup + latest-turn-only both hold.
    experimental_prepareRequestBody: ({ messages, requestBody }) => {
      // Capture the Assist mode actually being sent right here, at dispatch
      // time — not in onResponse, which only fires once response headers
      // arrive (well after send, and for every dispatch path including
      // handleContinue's direct `append()`, which never goes through
      // onSubmit). Unlike the model selector, the Assist toggle is NOT
      // disabled while a request is in flight (chat-input.tsx only disables
      // it for assistBusy/disabledReason), so a user can flip it mid-flight;
      // capturing later would attribute the in-flight message to whatever
      // Assist was set to when headers arrived instead of when it was sent.
      // requestBody (a per-call override) is not used at any call site in
      // this file, so requestMetadata — this render's closure, i.e. the
      // Assist value in effect right now — is what's actually sent (#1671 review).
      pendingAdhdAssistRef.current = requestMetadata.adhdAssist;
      setStreamingAdhdAssist(requestMetadata.adhdAssist);
      return {
        ...(requestBody ?? requestMetadata),
        chatMode: "learning",
        messages: messages.slice(-1),
      };
    },
    onResponse: async (response) => {
      const routedHeader = response.headers.get("X-Routed-Model")?.trim();
      const routed = routedHeader && routedHeader.length > 0 ? routedHeader : null;
      pendingRoutedRegistryIdRef.current = routed;
      setStreamingRoutedRegistryId(routed);
      // The selector is disabled while a request is in flight, so this
      // still reflects what was selected when the request was sent.
      const wasAutoRouted = selectedModel === "auto" || selectedModel === "auto-llm";
      pendingWasAutoRoutedRef.current = wasAutoRouted;
      setStreamingWasAutoRouted(wasAutoRouted);

      await logChatApiResponse(response, "learning-chat");
      const chatIdHeader = response.headers.get("X-Chat-Id");
      if (chatIdHeader && !chatId) {
        setChatId(chatIdHeader);
        pendingNavigateChatId.current = chatIdHeader;
        void refreshHistory();
      }
      const webToolsHeader = response.headers.get("X-Web-Tools-Enabled");
      if (webToolsHeader !== null) {
        setWebToolsEnabled(webToolsHeader === "1");
      }
    },
    onFinish: (message) => {
      activeRequestIdRef.current = null;
      // Server-owned source of truth for the Continue button.
      const hitLongOutputCap =
        message.role === "assistant" &&
        message.annotations?.some(
          (annotation) => asJsonObject(annotation)?.hitLongOutputCap === true,
        );

      const ragSources =
        message.role === "assistant"
          ? message.annotations
              ?.map((annotation) => ragSourcesFromMessage({ metadata: annotation }))
              .find((sources) => sources !== undefined)
          : undefined;
      if (ragSources) {
        setRagSourcesByMessageId((prev) => ({ ...prev, [message.id]: ragSources }));
      }
      const ragTopics =
        message.role === "assistant"
          ? message.annotations
              ?.map((annotation) => ragTopicsFromMessage({ metadata: annotation }))
              .find((topics) => topics !== undefined)
          : undefined;
      if (ragTopics) {
        setRagTopicsByMessageId((prev) => ({ ...prev, [message.id]: ragTopics }));
      }

      if (hitLongOutputCap) {
        setCappedMessageIds((current) => {
          const next = new Set(current);
          next.add(message.id);
          return next;
        });
      }

      // Preserve the routed-model metadata added on development.
      const routed = pendingRoutedRegistryIdRef.current;
      if (message.role === "assistant" && routed) {
        setRoutedModelByMessageId((prev) => ({
          ...prev,
          [message.id]: routed,
        }));
        setWasAutoRoutedByMessageId((prev) => ({
          ...prev,
          [message.id]: pendingWasAutoRoutedRef.current,
        }));
      }
      // Independent of routing: record what Assist was on for this turn so
      // toggling it afterward doesn't reformat this message later (#1671).
      if (message.role === "assistant") {
        setAdhdAssistByMessageId((prev) => ({
          ...prev,
          [message.id]: pendingAdhdAssistRef.current,
        }));
      }

      pendingRoutedRegistryIdRef.current = null;
      pendingWasAutoRoutedRef.current = false;
      pendingAdhdAssistRef.current = false;
      setStreamingRoutedRegistryId(null);
      setStreamingWasAutoRouted(false);
      setStreamingAdhdAssist(false);
      void refreshHistory();

      const id = pendingNavigateChatId.current;

      if (id && location.pathname === "/chat") {
        pendingNavigateChatId.current = null;
        navigate(`/chat/${id}`, {
          replace: true,
          state: { focusMode: focusModeRef.current, selectedModel },
        });
      }
    },
    onError: (error) => {
      activeRequestIdRef.current = null;
      logChatUseChatError(error, "learning-chat");
      pendingRoutedRegistryIdRef.current = null;
      pendingWasAutoRoutedRef.current = false;
      pendingAdhdAssistRef.current = false;
      setStreamingRoutedRegistryId(null);
      setStreamingWasAutoRouted(false);
      setStreamingAdhdAssist(false);
    },
  });

  // #1246: toggling Assist while the latest response is already on screen
  // re-generates that response's actual content (not just its display styling)
  // for the target mode — reusing the server's normal composeSystemPrompt/
  // oversight pipeline via a `regenerateOnly` request, which the server stores
  // over the latest reply (#2212). Both variants are cached per message id so
  // flipping back and forth doesn't re-hit the model every time.
  // Any other case (no messages yet, still streaming, or no chat saved yet)
  // falls back to the prior cosmetic-only toggle unchanged.
  const handleAssistiveChange = useCallback(
    (checked: boolean) => {
      const lastMessage = messages[messages.length - 1];
      const canRegenerate = !isLoading && lastMessage?.role === "assistant" && Boolean(chatId);

      if (!canRegenerate) {
        setAdhdAssist(checked);
        // setAssistive already persists via PATCH /api/preferences — no extra submit needed.
        setAssistive(checked);
        return;
      }

      // A rapid second click can fire before assistBusy re-renders the toggle
      // as disabled — ignore it rather than starting an overlapping regenerate.
      if (regeneratingRef.current) return;
      regeneratingRef.current = true;

      void (async () => {
        const cacheKey = checked ? "true" : "false";
        const cached = assistVariantCacheRef.current[lastMessage.id]?.[cacheKey];
        let lastUserMessage: (typeof messages)[number] | undefined;
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === "user") {
            lastUserMessage = messages[i];
            break;
          }
        }

        try {
          let content = cached?.content;
          let sources = cached?.sources;
          let topics = cached?.topics;
          if (cached === undefined && lastUserMessage) {
            setRegeneratingMessageId(lastMessage.id);
            const response = await fetch("/api/chat", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...requestMetadata,
                model: modelForAssist(checked),
                systemPrompt: undefined,
                adhdAssist: checked,
                regenerateOnly: true,
                // #2212: store this variant so a reopened chat keeps it. The server
                // regenerates from the stored last user turn and ignores `messages`.
                persistVariant: true,
                streaming: false,
                messages: [{ ...lastUserMessage, id: `preview-${crypto.randomUUID()}` }],
              }),
            });
            if (!response.ok) {
              throw new Error(`Regenerate failed with ${response.status}`);
            }
            const data = await response.json();
            // A newer reply replaced this one meanwhile, so nothing was stored.
            if (data.applied === false) {
              throw new Error("Regenerated reply was not stored");
            }
            // The regenerated answer ran its own retrieval; keep its Sources line
            // in step with the new text (#1936).
            sources = ragSourcesFromMessage({ metadata: data });
            topics = ragTopicsFromMessage({ metadata: data });
            const rawContent = asText(data.content);
            content = rawContent?.trim() ? rawContent : undefined;
            if (!content) {
              throw new Error("Regenerate returned empty content");
            }
            assistVariantCacheRef.current[lastMessage.id] = {
              ...assistVariantCacheRef.current[lastMessage.id],
              [cacheKey]: { content, sources, topics },
            };
          }

          if (cached !== undefined) {
            // A cached flip skips the model; switch the stored reply first, and only
            // show it once stored, so a reload matches the screen (#2212).
            const response = await fetch(`/api/chats/${chatId}/messages`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ adhdAssist: checked }),
            });
            const data = response.ok ? await response.json() : null;
            if (data?.applied !== true) {
              throw new Error(`Storing the Assistive Mode variant failed (${response.status})`);
            }
          }

          if (sources) {
            const resolvedSources = sources;
            setRagSourcesByMessageId((prev) => ({ ...prev, [lastMessage.id]: resolvedSources }));
          }
          if (topics) {
            const resolvedTopics = topics;
            setRagTopicsByMessageId((prev) => ({ ...prev, [lastMessage.id]: resolvedTopics }));
          }

          if (content !== undefined) {
            const resolvedContent = content;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === lastMessage.id
                  ? {
                      ...m,
                      content: resolvedContent,
                      // Keep any tool-invocation/citation parts from the original
                      // reply — only the text part reflects the regenerated content.
                      parts: [
                        ...(m.parts ?? []).filter((part) => part.type !== "text"),
                        { type: "text", text: resolvedContent },
                      ],
                    }
                  : m,
              ),
            );
            // Only commit the mode switch once the displayed content actually
            // matches it — a failed regenerate (below) leaves both unchanged.
            setAdhdAssist(checked);
            setAssistive(checked);
            // The regenerated content now reflects `checked`, so this
            // message's per-message Assist flag must move with it — otherwise
            // the display-transform layer would keep formatting it for the
            // mode it was regenerated *away* from (#1671).
            setAdhdAssistByMessageId((prev) => ({
              ...prev,
              [lastMessage.id]: checked,
            }));
            // A regenerated variant is a full answer, so a cut-off marker no longer applies (#2269).
            setIncompleteMessageIds((current) => {
              if (!current.has(lastMessage.id)) return current;
              const next = new Set(current);
              next.delete(lastMessage.id);
              return next;
            });
          }
        } catch (error) {
          console.error("Failed to regenerate response for Assist toggle:", error);
        } finally {
          regeneratingRef.current = false;
          setRegeneratingMessageId(null);
        }
      })();
    },
    [
      messages,
      isLoading,
      chatId,
      modelForAssist,
      selectedCourseId,
      selectedCourseCode,
      setMessages,
      setAssistive,
    ],
  );

  // Shared with handleStop: a course change, New Chat, or history navigation
  // away from an in-flight turn must cancel the server-side request the same
  // way the Stop button does, not just abort the client fetch — otherwise a
  // masked disconnect leaves generation and the admission slot running.
  // cancelChatRequest/stop are both no-ops when nothing is in flight, so this
  // is safe to call unconditionally from every exit path.
  const stopActiveChatRequest = useCallback(() => {
    cancelChatRequest(activeRequestIdRef);
    pendingRoutedRegistryIdRef.current = null;
    setStreamingRoutedRegistryId(null);
    stop();
  }, [stop]);

  // Leaving the page is an exit path too: the Course Chat rail's Courses tray,
  // Course Assistant and the app switcher all unmount this screen (#1996), and
  // useChat does not abort on unmount. The ref keeps the cleanup on the latest
  // callback without re-running the effect.
  const stopActiveChatRequestRef = useRef(stopActiveChatRequest);
  useEffect(() => {
    stopActiveChatRequestRef.current = stopActiveChatRequest;
  }, [stopActiveChatRequest]);
  useEffect(() => () => stopActiveChatRequestRef.current(), []);

  const applyCourseChange = useCallback(
    (courseId: string | null) => {
      const course = availableCourses.find((candidate) => candidate.id === courseId);
      const action = resolveCourseChangeAction({
        currentCourseId: selectedCourseId,
        nextCourseId: courseId,
        chatId,
      });
      if (action.kind === "noop") return;

      persistPreference({ lastCourseCode: course?.code ?? null });

      if (action.kind === "new-chat") {
        // A chat id can arrive in onResponse while the URL is still /chat. A
        // same-route navigation does not remount this component, so clear all
        // persisted/in-flight state before handing off the selected course.
        stopActiveChatRequest();
        pendingNavigateChatId.current = null;
        pendingRoutedRegistryIdRef.current = null;
        setChatId(null);
        setSystemPrompt(null);
        setMessages([]);
        setDismissedError(chatRequestError);
        setInput("");
        setSelectedCourseId(action.courseId);
        setRoutedModelByMessageId({});
        setStreamingRoutedRegistryId(null);
        setWebToolsEnabled(false);
        navigate(action.to, { state: { focusMode } });
        return;
      }

      setSelectedCourseId(action.courseId);
    },
    [
      chatId,
      focusMode,
      navigate,
      persistPreference,
      selectedCourseId,
      availableCourses,
      chatRequestError,
      setInput,
      setMessages,
      stopActiveChatRequest,
    ],
  );

  const { requestCourseChange, dialogProps } = useCourseSwitchConfirmation({
    input,
    selectedCourseId,
    chatId,
    onSwitch: applyCourseChange,
  });

  // AI SDK v4 swallows AbortError from stop(), so onError/onFinish never run.
  // Clear the latch here or the next turn keeps the aborted turn's model.
  const handleStop = useCallback(() => {
    stopActiveChatRequest();
  }, [stopActiveChatRequest]);

  const onSubmit = useCallback(
    (e: React.FormEvent<HTMLFormElement>, options?: ChatSubmitOptions) => {
      // Share the chip's in-flight guard: a chip's `append` sets the ref
      // synchronously but `isLoading` only flips on the next render, so an
      // Enter/Send fired in that window would otherwise submit a second
      // concurrent request. Bail while a chip submit is still settling.
      if (promptSubmitInFlightRef.current) {
        e.preventDefault();
        return false;
      }
      if (!chatId) {
        postAssistiveClientEvent({
          eventType: "task_initiation",
          adhdAssist,
          metrics: {
            durationMs: Date.now() - mountTimeRef.current,
            success: true,
            clientTimestamp: new Date().toISOString(),
          },
        });
      } else {
        postAssistiveClientEvent({
          eventType: "re_orientation",
          chatId,
          adhdAssist,
          metrics: {
            success: true,
            clientTimestamp: new Date().toISOString(),
          },
        });
      }
      handleSubmit(e, options);
    },
    [adhdAssist, chatId, handleSubmit],
  );

  const handleContinue = useCallback(
    async (messageId: string) => {
      setCappedMessageIds((current) => {
        const next = new Set(current);
        next.delete(messageId);
        return next;
      });

      await append({
        role: "user",
        content:
          "Continue the previous response from where it stopped. Do not repeat content already provided.",
      });
    },
    [append],
  );

  // The button hides once the request is loading, but a double click can land
  // before that re-render and send the follow-up twice.
  const moreDetailPendingRef = useRef(false);
  const handleMoreDetail = useCallback(async () => {
    if (moreDetailPendingRef.current) return;
    moreDetailPendingRef.current = true;
    try {
      await append({ role: "user", content: MORE_DETAIL_REQUEST });
    } finally {
      moreDetailPendingRef.current = false;
    }
  }, [append]);

  useEffect(() => {
    const finishedLoading = wasLoadingRef.current && !isLoading;
    wasLoadingRef.current = isLoading;

    if (!assistive || !finishedLoading) return;

    const lastMessage = messages[messages.length - 1];
    if (lastMessage?.role !== "assistant") return;

    setReorientationEpoch((n) => n + 1);
    requestAnimationFrame(() => {
      document.getElementById(CHAT_MESSAGE_INPUT_ID)?.focus();
    });
  }, [assistive, isLoading, messages]);

  const selectedModelInfo = chatModels.find((model) => model.id === selectedModel);

  // Route is the source of truth: selecting history navigates to /chat/:chatId
  // (loader hydrates the transcript) instead of mutating composer state in place.
  // Leaving a persisted chat mid-turn without cancelling would otherwise leak
  // the server-side generation and its admission slot (same as course change).
  const handleSelectChat = useCallback(
    (id: string) => {
      stopActiveChatRequest();
      navigate(`/chat/${id}`, { state: { focusMode: focusModeRef.current, selectedModel } });
    },
    [navigate, selectedModel, stopActiveChatRequest],
  );

  // New chat = a clean /chat route (no transcript, no restore).
  const handleNewChat = useCallback(() => {
    stopActiveChatRequest();
    setDismissedError(chatRequestError);
    // Already on /chat (first turn not yet routed): no remount, so clear in place.
    if (location.pathname === "/chat") {
      pendingNavigateChatId.current = null;
      setChatId(null);
      setSystemPrompt(null);
      setMessages([]);
      setInput("");
      setRoutedModelByMessageId({});
      setWebToolsEnabled(false);
    }
    navigate("/chat", { state: { focusMode: focusModeRef.current, selectedModel } });
  }, [
    chatRequestError,
    location.pathname,
    navigate,
    selectedModel,
    setInput,
    setMessages,
    stopActiveChatRequest,
  ]);

  // The Course Chat rail's Courses tray hands a course over as `?courseId=`
  // while this page stays mounted; switch through the same rule as the
  // composer's course chip. Unknown or inaccessible ids are ignored.
  useEffect(() => {
    if (!incomingCourseId) return;
    if (!availableCourses.some((course) => course.id === incomingCourseId)) return;
    requestCourseChange(incomingCourseId);
  }, [incomingCourseId, availableCourses, requestCourseChange]);

  const historyListProps = {
    chats: withLiveMessageCount(chats, chatId, messages.length),
    isLoading: historyLoading,
    error: historyError,
    activeChatId: chatId,
    onSelect: handleSelectChat,
    onNewChat: handleNewChat,
    onRefresh: refreshHistory,
  };

  // The layout keeps the history column and shell mounted. Tell it which chat
  // is open without rebuilding that frame.
  useLayoutEffect(() => {
    if (!chrome) return;
    chrome.controllerRef.current = { newChat: handleNewChat, selectChat: handleSelectChat };
    chrome.setBridge((current) => {
      const courseCode = resolveChromeCourseCode({
        selectedCourseCode,
        previousCourseCode: current?.courseCode,
        pending: courseCodePending,
      });
      if (
        current &&
        current.courseCode === courseCode &&
        current.courseId === selectedCourseId &&
        current.focusMode === focusMode &&
        current.activeChatId === chatId &&
        current.liveMessageCount === messages.length
      ) {
        return current;
      }
      return {
        courseCode,
        courseId: selectedCourseId,
        focusMode,
        activeChatId: chatId,
        liveMessageCount: messages.length,
      };
    });
    return () => {
      chrome.controllerRef.current = null;
    };
  }, [
    chrome,
    handleNewChat,
    handleSelectChat,
    selectedCourseCode,
    selectedCourseId,
    courseCodePending,
    focusMode,
    chatId,
    messages.length,
  ]);

  const handleSystemPromptSave = async (prompt: string | null) => {
    setSystemPrompt(prompt);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatMode: "learning",
          chatId: chatId || undefined,
          systemPrompt: prompt,
          messages: messages.length > 0 ? messages : [],
          model: modelForAssist(adhdAssist),
          courseId: selectedCourseId || undefined,
          courseCode: selectedCourseCode || undefined,
          adhdAssist,
          streaming: false,
        }),
      });
      const data = await response.json();
      if (data.chatId && !chatId) {
        setChatId(data.chatId);
        if (location.pathname === "/chat") {
          navigate(`/chat/${data.chatId}`, {
            replace: true,
            state: { focusMode: focusModeRef.current, selectedModel },
          });
        }
      }
    } catch (error) {
      console.error("Failed to save system prompt:", error);
    }
  };

  const handlePromptSelect = useCallback(
    (prompt: string) => {
      const text = prompt.trim();
      if (!text) return;
      // Re-entrancy guard: without it, clicking a chip twice (or a second chip)
      // before the request settles fires a second submit. The old rAF round-trip
      // through handleInputChange resolved each deferred submit against whatever
      // `input` held when its callback ran, so a chip click could submit the
      // user's already-typed text. Submit the known prompt string directly via
      // `append` instead, gated on in-flight state.
      if (isLoading || promptSubmitInFlightRef.current) return;
      promptSubmitInFlightRef.current = true;
      // AI SDK v4's `append` doesn't clear the composer the way `handleSubmit`
      // did. Clear any typed-but-unsent draft here — otherwise it lingers, Send
      // re-enables once the chip request settles, and the next submit fires the
      // stale draft as an unintended extra turn.
      setInput("");

      if (!chatId) {
        postAssistiveClientEvent({
          eventType: "task_initiation",
          adhdAssist,
          metrics: {
            durationMs: Date.now() - mountTimeRef.current,
            success: true,
            clientTimestamp: new Date().toISOString(),
          },
        });
      } else {
        postAssistiveClientEvent({
          eventType: "re_orientation",
          chatId,
          adhdAssist,
          metrics: {
            success: true,
            clientTimestamp: new Date().toISOString(),
          },
        });
      }

      void append({ role: "user", content: text })
        .catch((error) => {
          // AI SDK surfaces request failures through onError, but handle a
          // rejected `append` explicitly so it never becomes an unhandled
          // rejection — and the in-flight guard is still released via finally.
          console.error("Failed to submit suggested prompt", error);
        })
        .finally(() => {
          promptSubmitInFlightRef.current = false;
        });
    },
    [adhdAssist, append, chatId, isLoading, setInput],
  );

  // #1510: classify the failure into copy a student can act on (wait / it's
  // us, not you / check your connection) instead of the raw rejection body.
  // Derived from the SDK's `error` rather than latched in `onError`, so the
  // AI SDK's own reset — it clears `error` the moment the next request starts
  // — also clears the banner, on a retry and on a fresh submit alike.
  // The SDK only clears `error` when the next request starts, so a course
  // switch or New chat (setMessages([]), no remount) would keep showing the
  // old failure on a fresh chat. Remember which error was dismissed and hide
  // that instance only; a later failure is a new Error and shows normally.
  const [dismissedError, setDismissedError] = useState<Error | undefined>(undefined);
  const chatError = useMemo(
    () =>
      describeStudentChatError(chatRequestError === dismissedError ? undefined : chatRequestError),
    [chatRequestError, dismissedError],
  );

  // Re-send the failed turn from the transcript the SDK still holds, so the
  // student doesn't have to retype a question that was never answered.
  const handleRetryChat = useCallback(() => {
    void reload();
  }, [reload]);
  // Nothing to re-send on an empty transcript, and a rate-limit would only hit
  // the limiter again.
  const canRetryChat =
    chatError !== null && messages.length > 0 && chatError?.kind !== "rate-limit";

  // The saved chat is cleared before the router publishes its loading state.
  // Accept new input only after the destination consumes its course handoff.
  const switchingCourse =
    (editableTranscript !== null && !chatId) ||
    Boolean(incomingCourseId) ||
    (navigation.location?.pathname === "/chat" &&
      new URLSearchParams(navigation.location.search).has("courseId"));

  const sharedViewProps = {
    chatModels,
    selectedModel,
    setSelectedModel,
    selectedModelInfo,
    selectedCourseId,
    selectedCourseCode,
    setSelectedCourseId: requestCourseChange,
    availableCourses,
    messages,
    input,
    isLoading,
    adhdAssist,
    assistive,
    onAssistiveChange: handleAssistiveChange,
    assistBusy: regeneratingMessageId !== null,
    focusMode,
    onFocusModeChange: setFocusMode,
    systemPrompt,
    onSystemPromptSave: handleSystemPromptSave,
    webToolsEnabled,
    onInputChange: handleInputChange,
    onSubmit,
    onStop: handleStop,
    onSelectPrompt: handlePromptSelect,
    isStudentWithCourseChat,
    disabledReason: switchingCourse ? "switching-course" : disabledReason,
    routedModelByMessageId,
    streamingRoutedRegistryId,
    cappedMessageIds,
    incompleteMessageIds,
    onContinue: handleContinue,
    onMoreDetail: handleMoreDetail,
    wasAutoRoutedByMessageId,
    streamingWasAutoRouted,
    adhdAssistByMessageId,
    streamingAdhdAssist,
    ragSourcesByMessageId,
    ragTopicsByMessageId,
    learnerView,
    chatError,
    onRetryChat: canRetryChat ? handleRetryChat : undefined,
  };

  const overlays = (
    <>
      <ConfirmDialog {...dialogProps} />
      {/* Read-only view for non-owned chats (deep links, dashboard recent chats) */}
      <Sheet
        open={readOnlyTranscript !== null}
        onOpenChange={(open) => {
          if (!open) setReadOnlyTranscript(null);
        }}
      >
        <SheetContent side="right" className="w-full sm:max-w-xl flex flex-col p-0">
          <SheetHeader className="px-5 pt-5 pb-3 border-b border-border shrink-0">
            <SheetTitle className="text-[15px]">
              {readOnlyTranscript?.chat.title ?? "Conversation"}
            </SheetTitle>
            <SheetDescription className="text-[13px]">
              {readOnlyTranscript?.chat.ownerName
                ? `${readOnlyTranscript.chat.ownerName}'s conversation`
                : "Read-only conversation"}
              {readOnlyTranscript?.chat.courseCode
                ? ` · ${readOnlyTranscript.chat.courseCode}`
                : null}
            </SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto px-5 py-4">
            <ChatTranscriptViewer
              messages={readOnlyTranscript?.messages ?? []}
              ownerName={readOnlyTranscript?.chat.ownerName}
              courseCode={readOnlyTranscript?.chat.courseCode}
            />
          </div>
        </SheetContent>
      </Sheet>
      {isStudentWithCourseChat && (
        <ChatPrivacyNoticeDialog
          open={privacyNoticeOpen}
          onAcknowledge={handlePrivacyNoticeAcknowledge}
        />
      )}
    </>
  );

  // The chat layout already draws the shell and the history column, and keeps
  // them mounted across conversation changes. Rendering them again here is what
  // made the sidebar resize on every switch.
  if (chrome) {
    return (
      <>
        <ChatCourseScopedView {...sharedViewProps} />
        {overlays}
      </>
    );
  }

  return (
    <CoreAppShell
      user={user}
      title="Ask AI"
      breadcrumbs={
        selectedCourseCode ? (
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>Ask AI</BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{selectedCourseCode}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        ) : undefined
      }
      actions={<ChatHistoryHeaderActions {...historyListProps} alwaysVisible={focusMode} />}
      chatApp={{ onNewChat: handleNewChat }}
      insetClassName="min-h-0 h-svh max-h-svh overflow-hidden"
      mainClassName="flex flex-1 min-h-0 flex-col overflow-hidden"
      providerClassName="h-svh max-h-svh overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!focusMode && <ChatHistoryColumn {...historyListProps} />}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <ChatCourseScopedView {...sharedViewProps} />
        </div>
      </div>
      {overlays}
    </CoreAppShell>
  );
}
