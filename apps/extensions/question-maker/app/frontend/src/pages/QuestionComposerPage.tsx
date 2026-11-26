/**
 * Full-page Question Composer — the route-based replacement for the AddQuestionDialog modal.
 *
 * Modes (derived from the route):
 *   create  → /courses/:courseId/questions/new
 *   variant → /courses/:courseId/questions/new?variantOf=<questionId>
 *   edit    → /courses/:courseId/questions/:questionId/edit
 *
 * Authoring behaviour (validation, payloads, AI generation) is ported 1:1 from
 * AddQuestionDialog so the backend receives exactly the same requests. Layout follows the
 * @eduai/ui design system: two-column grid, sticky action bar, live QuestionCard preview,
 * AI assist panel. Tabler icons only.
 */
import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  HelpHint,
  Label,
  Separator,
} from "@eduai/ui";
import { QUESTION_MAKER_HELP } from "@/lib/helpHints";
import { ComposerSkeleton } from "@/components/shared/Skeletons";
import {
  IconArrowLeft,
  IconDeviceFloppy,
  IconLock,
  IconCornerDownLeft,
  IconCategory,
  IconPencil,
  IconTags,
} from "@tabler/icons-react";

import { useQmPermissionsForCourse } from "@/hooks/useQmPermissions";
import { useEduAIStatus } from "@/hooks/useEduAIStatus";
import { questionService } from "@/services/questionService";
import { courseService } from "@/services/courseService";
import eduaiService, {
  type EduAIModelOption,
  type EduAICourseOption,
  type EduAIQuestionGenerationRequest,
} from "@/services/eduaiService";
import { apiKeyStorage } from "@/services/apiKeyStorage";
import { normalizeCourseCode } from "@/utils/courseDisplay";
import {
  questionTypeLabels,
  type Question,
  type QuestionType,
  type QuestionDifficulty,
  type ReasoningLevel,
  type MCQChoice,
  type Course,
  type QuestionVariant,
} from "@/types/question";
import type { Topic } from "@/types/topic";

import { QuestionAIControls } from "@/components/questions/QuestionAIControls";
import { DraftQueueStrip } from "@/components/questions/DraftQueueStrip";
import { nextPendingIndex, type DraftStatus } from "@/lib/draftQueue";
import {
  DEFAULT_CHOICES,
  applyGeneratedQuestion,
  createDescriptionFromText,
  inferGeneratedType,
} from "@/lib/generatedQuestionDraft";
import { isString } from "@eduai/ui/primitive-union";
import { QuestionOutputPanel } from "@/components/questions/QuestionOutputPanel";
import { QuestionTypeSelector } from "@/components/composer/QuestionTypeSelector";
import {
  ComposerMetadataFields,
  type ComposerMetadataValue,
} from "@/components/composer/ComposerMetadataFields";

type ComposerMode = "create" | "variant" | "edit";

import { FALLBACK_GENERATION_MODEL, pickConfiguredGenerationModel } from "../utils/aiModels";
import { toast } from "sonner";

const DEFAULT_MODEL = FALLBACK_GENERATION_MODEL;
const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"];

interface FormState {
  questionType: QuestionType;
  questionText: string;
  difficulty: QuestionDifficulty;
  reasoningLevel: ReasoningLevel;
  answer: string;
  choices: MCQChoice[];
  selectAllThatApply: boolean;
  correctAnswers: string[];
  primaryTopicId: string;
  secondaryTopicIds: string[];
  description: string;
  generationPrompt: string;
  generationModel: string;
}

/** One AI-generated draft waiting for review in a batch (#1973). */
interface QueuedDraft {
  form: FormState;
  status: DraftStatus;
}

const createInitialForm = (): FormState => ({
  questionType: "MCQ",
  questionText: "",
  difficulty: "medium",
  reasoningLevel: "factual",
  answer: "",
  choices: DEFAULT_CHOICES.map((c) => ({ ...c })),
  selectAllThatApply: false,
  correctAnswers: [],
  primaryTopicId: "",
  secondaryTopicIds: [],
  description: "",
  generationPrompt: "",
  generationModel: DEFAULT_MODEL,
});

/** Pads MCQ choices copied from a source up to 4 rows (matches AddQuestionDialog prefill). */
const padChoices = (choices: MCQChoice[] | null | undefined): MCQChoice[] => {
  const next = Array.isArray(choices) && choices.length > 0 ? choices.map((c) => ({ ...c })) : [];
  if (next.length === 0) return DEFAULT_CHOICES.map((c) => ({ ...c }));
  while (next.length < 4) {
    next.push({ letter: LETTERS[next.length], text: "" });
  }
  return next;
};

export function QuestionComposerPage() {
  const navigate = useNavigate();
  const { courseId: courseIdParam, questionId: questionIdParam } = useParams<{
    courseId: string;
    questionId?: string;
  }>();
  const [searchParams] = useSearchParams();
  const variantOfParam = searchParams.get("variantOf");

  const courseId = courseIdParam ? Number(courseIdParam) : NaN;
  const validCourseId = Number.isInteger(courseId) && courseId > 0 ? courseId : null;

  const mode: ComposerMode = questionIdParam ? "edit" : variantOfParam ? "variant" : "create";
  const sourceQuestionId =
    mode === "edit" ? Number(questionIdParam) : variantOfParam ? Number(variantOfParam) : null;

  // ── Permissions guard ────────────────────────────────────────────────────
  const { canApproveVariant, canCreateQuestion, hasCourseAccess, accessLoading } =
    useQmPermissionsForCourse(validCourseId);
  const canWrite = hasCourseAccess && !accessLoading && canCreateQuestion;

  // ── AI service status ────────────────────────────────────────────────────
  const eduaiStatus = useEduAIStatus();
  const { setQuestionGenerationPhase } = eduaiStatus;

  // ── State ────────────────────────────────────────────────────────────────
  const [form, setForm] = useState<FormState>(createInitialForm);
  const [course, setCourse] = useState<Course | null>(null);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [topicsLoading, setTopicsLoading] = useState(false);
  const [availableModels, setAvailableModels] = useState<EduAIModelOption[]>([]);
  const [availableEduCourses, setAvailableEduCourses] = useState<EduAICourseOption[]>([]);
  const [providerApiKey, setProviderApiKey] = useState("");
  const [apiKeySaveState, setApiKeySaveState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );

  // Source (edit/variant) loading
  const [sourceLoading, setSourceLoading] = useState(mode !== "create");
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceQuestion, setSourceQuestion] = useState<Question | null>(null);
  /** The specific variant of the source we're editing/branching from. */
  const [sourceVariant, setSourceVariant] = useState<QuestionVariant | null>(null);
  const [sourcePrimaryTopicName, setSourcePrimaryTopicName] = useState<string | undefined>(
    undefined,
  );

  const [isGenerating, setIsGenerating] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [markAsReviewed, setMarkAsReviewed] = useState(false);
  // #1555: sharing with other extensions is the author's call, and opt-in.
  const [shareWithExtensions, setShareWithExtensions] = useState(false);
  const [isAiGenerated, setIsAiGenerated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorModalMessage, setErrorModalMessage] = useState<string | null>(null);
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [attemptedSave, setAttemptedSave] = useState(false);
  // Batch generation (#1973): drafts are reviewed one at a time in the form below.
  const [questionCount, setQuestionCount] = useState(1);
  const [drafts, setDrafts] = useState<QueuedDraft[]>([]);
  const [currentDraftIndex, setCurrentDraftIndex] = useState(0);
  const queueActive = drafts.length > 1;
  const hasPendingDrafts = queueActive && drafts.some((d) => d.status === "pending");

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Closing or reloading the tab would silently drop unsaved generated drafts.
  useEffect(() => {
    if (!hasPendingDrafts) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasPendingDrafts]);

  const confirmDiscardDrafts = () =>
    !hasPendingDrafts ||
    window.confirm("You have generated drafts that are not saved yet. Discard them?");

  // Keep a ref to the latest save handler so the global shortcut never goes stale.
  const saveRef = useRef<() => void>(() => {});
  // Generation is awaited for up to a minute; drafts must be built from the form and
  // topics as they are when it returns (topics may load and default the primary topic).
  const latestRef = useRef({ form, topics });
  latestRef.current = { form, topics };

  // ── Load course (for code + contextual title) ────────────────────────────
  useEffect(() => {
    if (!validCourseId) return;
    let cancelled = false;
    courseService
      .getCourse(validCourseId)
      .then((c) => {
        if (!cancelled) setCourse(c);
      })
      .catch(() => {
        if (!cancelled) setCourse(null);
      });
    return () => {
      cancelled = true;
    };
  }, [validCourseId]);

  // ── Load course topics ───────────────────────────────────────────────────
  useEffect(() => {
    if (!validCourseId) return;
    let cancelled = false;
    setTopicsLoading(true);
    courseService
      .getCourseTopics(validCourseId)
      .then((list) => {
        if (cancelled) return;
        setTopics(list);
        // Default the primary topic for fresh create only (not edit/variant which prefill).
        if (mode === "create") {
          setForm((prev) => ({
            ...prev,
            primaryTopicId: prev.primaryTopicId || (list[0]?.id.toString() ?? ""),
          }));
        }
      })
      .catch(() => {
        if (!cancelled) setTopics([]);
      })
      .finally(() => {
        if (!cancelled) setTopicsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [validCourseId, mode]);

  // ── Load AI models + EduAI course options ────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [models, eduCourses] = await Promise.all([
          eduaiService.listModels(),
          eduaiService.listCourses(),
        ]);
        if (cancelled) return;
        setAvailableModels(models);
        setAvailableEduCourses(eduCourses);
        setForm((prev) => {
          if (models.length === 0) return prev;
          return {
            ...prev,
            generationModel: pickConfiguredGenerationModel(models, prev.generationModel),
          };
        });
      } catch {
        if (!cancelled) {
          setAvailableModels([]);
          setAvailableEduCourses([]);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  // ── Load + prefill source question (edit / variant) ──────────────────────
  useEffect(() => {
    if (mode === "create" || sourceQuestionId == null || !Number.isInteger(sourceQuestionId)) {
      setSourceLoading(false);
      return;
    }
    let cancelled = false;
    setSourceLoading(true);
    setSourceError(null);
    questionService
      .getQuestion(sourceQuestionId)
      .then((question) => {
        if (cancelled) return;
        const variant = question.variants?.[0] ?? null;
        setSourceQuestion(question);
        setSourceVariant(variant);
        const choices = padChoices(variant?.choices);
        setForm((prev) => ({
          ...prev,
          questionType: question.type,
          questionText: variant?.questionText ?? "",
          difficulty: variant?.difficulty ?? "medium",
          reasoningLevel: variant?.reasoningLevel ?? "factual",
          answer: variant?.answer ?? "",
          choices: question.type === "MCQ" ? choices : DEFAULT_CHOICES.map((c) => ({ ...c })),
          selectAllThatApply: Boolean(variant?.selectAllThatApply),
          correctAnswers: Array.isArray(variant?.correctAnswers)
            ? variant!.correctAnswers!.map((l) => String(l))
            : [],
          // Variant inherits the source's primary topic (read-only). Edit keeps it editable.
          primaryTopicId: question.primaryTopicId ?? prev.primaryTopicId,
          secondaryTopicIds: (variant?.secondaryTopicsId ?? []).map(String),
          description: question.description ?? "",
        }));
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        const message =
          (cause as { response?: { data?: { error?: string } }; message?: string })?.response?.data
            ?.error ??
          (cause as { message?: string })?.message ??
          "Could not load the source question.";
        setSourceError(message);
      })
      .finally(() => {
        if (!cancelled) setSourceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, sourceQuestionId]);

  // Resolve the source primary topic name once topics are available (for read-only display).
  useEffect(() => {
    if (mode !== "variant" || !sourceQuestion) return;
    const t = topics.find((x) => x.id.toString() === sourceQuestion.primaryTopicId);
    setSourcePrimaryTopicName(t?.name);
  }, [mode, sourceQuestion, topics]);

  // ── Derived ──────────────────────────────────────────────────────────────
  const contextTitle =
    mode === "edit" ? "Edit question" : mode === "variant" ? "New variant" : "New question";
  const courseCode = course?.code ?? null;

  const resolveCourseCodeForEduAI = (): string | null => {
    if (courseCode) return courseCode;
    const fallback = availableEduCourses.find((eduCourse) => {
      if (course?.name) {
        const n = course.name.toLowerCase();
        return (
          eduCourse.name.toLowerCase() === n ||
          (eduCourse.code && eduCourse.code.toLowerCase() === n) ||
          eduCourse.id.toLowerCase() === n
        );
      }
      if (validCourseId) return eduCourse.id === validCourseId.toString();
      return false;
    });
    return fallback?.code ?? null;
  };

  const isCourseRecognizedByEduAI = (code: string | null) => {
    if (!code || availableEduCourses.length === 0) return true;
    const normalized = normalizeCourseCode(code);
    return availableEduCourses.some((eduCourse) =>
      [eduCourse.code, eduCourse.id, eduCourse.name].some(
        (candidate) => candidate && normalizeCourseCode(candidate) === normalized,
      ),
    );
  };

  const resolvedCourseCode = resolveCourseCodeForEduAI();
  const courseWarningMessage =
    resolvedCourseCode && !isCourseRecognizedByEduAI(resolvedCourseCode)
      ? `AI service does not recognize course code "${resolvedCourseCode}". Generation will still run, but results may be less accurate.`
      : null;

  /** Per-field composer validation messages; an absent key means that field is fine. */
  type ComposerValidationErrors = {
    questionText?: string;
    primaryTopic?: string;
    choices?: string;
    answer?: string;
  };

  // ── Validation ───────────────────────────────────────────────────────────
  const validation = useMemo(() => {
    const errors: ComposerValidationErrors = {};
    if (!form.questionText.trim()) errors.questionText = "Question text is required.";
    if (mode !== "variant" && !form.primaryTopicId.trim())
      errors.primaryTopic = "Select a primary topic.";
    if (form.questionType === "MCQ") {
      const validChoices = form.choices.filter((c) => c.text.trim().length > 0);
      if (validChoices.length < 2) {
        errors.choices = "Add at least 2 choices with text.";
      } else if (form.selectAllThatApply) {
        if (!form.correctAnswers?.length) {
          errors.choices = "Mark at least one choice as correct.";
        }
      } else if (!form.answer) {
        errors.choices = "Mark exactly one choice as correct.";
      }
    }
    // SA/LA: model answer is optional in all modes (backend stores null when blank).
    const valid = Object.values(errors).every((v) => v == null);
    return { errors, valid };
  }, [form, mode]);

  // ── Field helpers ────────────────────────────────────────────────────────
  const setField = <K extends keyof FormState>(field: K, value: FormState[K]) => {
    if (field === "primaryTopicId" && isString(value)) {
      setForm((prev) => ({
        ...prev,
        primaryTopicId: value,
        secondaryTopicIds: prev.secondaryTopicIds.filter((id) => id !== value),
      }));
      return;
    }
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleCreateTopic = async (name: string): Promise<Topic> => {
    if (!validCourseId) throw new Error("Select a course before creating a topic.");

    const topic = await courseService.createTopic(validCourseId, name);
    setTopics((current) => {
      if (current.some((existing) => existing.id === topic.id)) return current;
      return [...current, topic].sort((a, b) => a.name.localeCompare(b.name));
    });
    return topic;
  };

  const metadataValue: ComposerMetadataValue = {
    difficulty: form.difficulty,
    reasoningLevel: form.reasoningLevel,
    primaryTopicId: form.primaryTopicId,
    secondaryTopicIds: form.secondaryTopicIds,
    description: form.description,
  };

  // ── AI generation (ported from AddQuestionDialog.handleGenerateWithAI) ────
  const handleGenerateWithAI = async () => {
    if (!validCourseId) {
      setError("Select a course before generating a question.");
      return;
    }
    // courseCode is optional — the backend prefers QM courseId (#1362) and
    // falls back to code lookup only when no id is supplied.
    const code = resolveCourseCodeForEduAI();
    if (!form.generationPrompt.trim()) {
      setError("Enter a topic or prompt before asking the AI service to generate a question.");
      return;
    }
    if (!confirmDiscardDrafts()) return;
    // Variants and edits stay single-question; only a new question can be batched.
    const requestedCount = mode === "create" ? questionCount : 1;
    let processingToast: string | number | undefined;
    try {
      setIsGenerating(true);
      setError(null);
      setQuestionGenerationPhase("generating");
      processingToast = toast(
        mode === "variant" ? "Variant generation in progress" : "Question generation in progress",
        {
          description: "Your request is being processed. This may take 30–60 seconds.",
        },
      );

      const difficultyDistribution = {
        easy: form.difficulty === "easy" ? requestedCount : 0,
        medium: form.difficulty === "medium" ? requestedCount : 0,
        hard: form.difficulty === "hard" ? requestedCount : 0,
      };
      const reasoningDistribution = {
        factual: form.reasoningLevel === "factual" ? 100 : 0,
        analytical: form.reasoningLevel === "analytical" ? 100 : 0,
        application: form.reasoningLevel === "application" ? 100 : 0,
      };

      const questionParamsBlock = (() => {
        const lines: string[] = [
          "Question parameters (use these in your response):",
          `- Type: ${questionTypeLabels[form.questionType]}`,
          `- Difficulty: ${form.difficulty}`,
          `- Reasoning focus: ${form.reasoningLevel}`,
        ];
        const primaryTopic = topics.find((t) => t.id.toString() === form.primaryTopicId);
        if (primaryTopic)
          lines.push(`- Primary topic: ${primaryTopic.name} (ID: ${primaryTopic.id})`);
        if (form.description.trim()) lines.push(`- Description: ${form.description.trim()}`);
        if (form.secondaryTopicIds.length > 0) {
          const names = form.secondaryTopicIds
            .map((id) => topics.find((t) => t.id === id)?.name ?? id)
            .join(", ");
          lines.push(`- Secondary topics: ${names}`);
        }
        return lines.join("\n");
      })();

      const promptWithTopics = (() => {
        const trimmedPrompt = form.generationPrompt.trim();
        const sections: string[] = [trimmedPrompt, questionParamsBlock];
        if (mode === "variant") {
          const contextLines: string[] = [];
          if (sourceQuestion?.description)
            contextLines.push(`Base question description: ${sourceQuestion.description}`);
          if (sourceVariant?.questionText)
            contextLines.push(`Existing variant text: ${sourceVariant.questionText}`);
          if (contextLines.length > 0)
            sections.splice(1, 0, `Base question context:\n${contextLines.join("\n")}`);
          if (form.questionType === "MCQ") {
            const n = form.choices.filter((c) => c.text.trim().length > 0).length;
            if (n >= 2) {
              const lastLetter = String.fromCharCode(64 + n);
              sections.push(
                `MCQ variant rule: the JSON "choices" array MUST contain exactly ${n} options (same count as this base question), labeled A through ${lastLetter}. Do not output 4 options if the base has ${n}.`,
              );
            }
          }
        }
        if (topics.length > 0) {
          const topicLines = topics.map((topic) => `- [${topic.id}] ${topic.name}`).join("\n");
          sections.push(
            `Course topics:\n${topicLines}\n\nUse these topic IDs for "primary_topic_id" and "secondary_topic_ids".`,
          );
        }
        return sections.filter(Boolean).join("\n\n");
      })();

      const variantMcqRequiredCount =
        mode === "variant" && form.questionType === "MCQ"
          ? (() => {
              const n = form.choices.filter((c) => c.text.trim().length > 0).length;
              return n >= 2 ? n : undefined;
            })()
          : undefined;

      const apiKeys = await apiKeyStorage.buildApiKeysForModel(form.generationModel);
      const generateParams: EduAIQuestionGenerationRequest = {
        prompt: promptWithTopics,
        courseId: validCourseId,
        courseCode: code || undefined,
        model: form.generationModel,
        numQuestions: requestedCount,
        difficultyDistribution,
        reasoningDistribution,
        apiKeys,
      };
      // Left out entirely when unknown so the generator picks its own default.
      if (variantMcqRequiredCount != null) {
        generateParams.mcqRequiredChoiceCount = variantMcqRequiredCount;
      }
      const response = await eduaiService.generateQuestions(generateParams);

      const generatedList = response?.data?.questions ?? [];
      const generated = generatedList[0];
      if (!generated)
        throw new Error("AI service did not return a question. Try a different prompt.");

      const inferredType = inferGeneratedType(generated);

      if (
        variantMcqRequiredCount != null &&
        inferredType === "MCQ" &&
        Array.isArray(generated.choices) &&
        generated.choices.length !== variantMcqRequiredCount
      ) {
        throw new Error(
          `AI returned ${generated.choices.length} MCQ option(s); this base question uses ${variantMcqRequiredCount}. Try again or adjust choices manually.`,
        );
      }

      const latest = latestRef.current;
      const topicIds = latest.topics.map((t) => String(t.id));
      if (requestedCount > 1 && generatedList.length > 1) {
        const built = generatedList.map((g) =>
          applyGeneratedQuestion(latest.form, g, topicIds, "create"),
        );
        setDrafts(built.map((draftForm) => ({ form: draftForm, status: "pending" })));
        setCurrentDraftIndex(0);
        setForm(built[0]);
        setAttemptedSave(false);
      } else {
        setDrafts([]);
        setForm((prev) =>
          applyGeneratedQuestion(
            prev,
            generated,
            topicIds,
            mode === "variant" ? "variant" : "create",
          ),
        );
      }

      setIsAiGenerated(true);
      if (mountedRef.current) setQuestionGenerationPhase("review");
      else setQuestionGenerationPhase(null);
      if (processingToast !== undefined) toast.dismiss(processingToast);
      const generatedTitle =
        mode === "variant"
          ? "Variant generated"
          : requestedCount === 1
            ? "Question generated"
            : generatedList.length < requestedCount
              ? `Generated ${generatedList.length} of ${requestedCount} questions`
              : `Generated ${requestedCount} questions`;
      toast(generatedTitle, {
        description: "Review the generated text and adjust any details before saving.",
      });
    } catch (generateError: unknown) {
      const err = generateError as {
        response?: { data?: { aiErrorReason?: string; details?: string; error?: string } };
        message?: string;
      };
      const message =
        err?.response?.data?.aiErrorReason ??
        err?.response?.data?.details ??
        err?.response?.data?.error ??
        err?.message ??
        "Failed to generate question.";
      setError(message);
      setErrorModalMessage(message);
      setQuestionGenerationPhase(null);
      if (processingToast !== undefined) toast.dismiss(processingToast);
      toast.error("AI service has thrown an error", {
        description: "Click to see why",
        duration: Infinity,
        action: { label: "View Details", onClick: () => setShowErrorDetails(true) },
      });
    } finally {
      if (processingToast !== undefined) toast.dismiss(processingToast);
      if (mountedRef.current) setIsGenerating(false);
    }
  };

  // ── Save (create / variant / edit) ───────────────────────────────────────
  const navigateBackToQuestions = () => {
    navigate(`/courses/${validCourseId}?tab=questions`);
  };

  const handleCancel = () => {
    if (confirmDiscardDrafts()) navigateBackToQuestions();
  };

  // Loads a queued draft into the form, keeping the prompt and model typed in the AI panel.
  const loadDraft = (index: number, list: QueuedDraft[]) => {
    setForm((prev) => ({
      ...list[index].form,
      generationPrompt: prev.generationPrompt,
      generationModel: prev.generationModel,
    }));
    setCurrentDraftIndex(index);
    setAttemptedSave(false);
    setError(null);
  };

  const selectDraft = (index: number) => {
    const updated = drafts.map((d, i) => (i === currentDraftIndex ? { ...d, form } : d));
    setDrafts(updated);
    loadDraft(index, updated);
  };

  // Marks the current draft saved or discarded, then moves on or returns to the bank.
  const finishDraft = (status: Exclude<DraftStatus, "pending">) => {
    const updated = drafts.map((d, i) => (i === currentDraftIndex ? { form, status } : d));
    const next = nextPendingIndex(
      updated.map((d) => d.status),
      currentDraftIndex,
    );
    if (next === -1) {
      const saved = updated.filter((d) => d.status === "saved").length;
      setDrafts([]);
      toast(saved > 0 ? `Saved ${saved} of ${updated.length} questions` : "No questions saved", {
        description: "All generated drafts have been reviewed.",
      });
      navigateBackToQuestions();
      return;
    }
    setDrafts(updated);
    loadDraft(next, updated);
  };

  const buildVariantChoices = (): MCQChoice[] | null => {
    if (form.questionType !== "MCQ") return null;
    return form.choices.filter((c) => c.text.trim().length > 0);
  };

  const handleSave = async () => {
    setAttemptedSave(true);
    if (!validation.valid) {
      // Scroll the first invalid field into view (mirrors dialog behaviour).
      const fieldId = validation.errors.questionText
        ? "composer-question-text"
        : validation.errors.choices
          ? "composer-mcq-choices"
          : null;
      if (fieldId)
        document.getElementById(fieldId)?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (!validCourseId) {
      setError("Select a course before saving.");
      return;
    }

    try {
      setIsSubmitting(true);
      setError(null);
      const choices = buildVariantChoices();
      const answer = form.answer.trim() || null;
      const selectAllThatApply = form.questionType === "MCQ" ? form.selectAllThatApply : false;
      const correctAnswers =
        form.questionType === "MCQ" && form.selectAllThatApply ? form.correctAnswers : null;
      // Route components can be reused while the course parameter changes.
      // Never let a stale checked instructor control approve or share a write
      // after the current course resolves to TA-only permissions.
      const approveOnSave = canApproveVariant && markAsReviewed;
      const shareOnSave = approveOnSave && shareWithExtensions;

      if (mode === "edit") {
        if (sourceQuestionId == null || !sourceVariant)
          throw new Error("Source question is not loaded.");
        // §19/#1080 approved-variant lock: a reviewed variant rejects edits to its content
        // (questionText/difficulty/secondaryTopics) AND, via the parent question, its
        // type/primaryTopic — all fields that feed the Core push payload — with a 409
        // unless the same request reopens it as a draft. So when editing an already-approved
        // question we force it back to draft for re-review (the only edit path the API
        // allows). The variant revert must land FIRST: it also clears coreQuestionId
        // (#1080), which is what un-blocks the question-metadata update right after it —
        // reversing this order would 409 on type/primaryTopic while the variant is still
        // reviewed.
        const wasApproved = sourceVariant.isDraft === false;
        const nextIsDraft = wasApproved ? true : approveOnSave ? false : undefined;
        // Only send type/primaryTopicId when they actually changed: a question can have
        // more than one variant, and reverting `sourceVariant` below doesn't unlock a
        // *sibling* variant that's still reviewed — resending the unchanged value would
        // otherwise 409 on an edit that never touched these fields (e.g. description-only).
        const typeChanged = form.questionType !== sourceQuestion?.type;
        const primaryTopicChanged =
          form.primaryTopicId.trim() !== (sourceQuestion?.primaryTopicId ?? "");
        // #1974: a topic change can be refused by a topic-limited assessment the question
        // is in. Check that before the variant write, which may already have reopened an
        // approved question as a draft by the time the metadata update 409s.
        if (primaryTopicChanged) {
          await questionService.checkQuestionTopicChange(
            sourceQuestionId,
            form.primaryTopicId.trim(),
          );
        }
        // Revert (if approved) + save the variant content …
        await questionService.updateVariant(sourceVariant.id, {
          questionText: form.questionText.trim(),
          difficulty: form.difficulty,
          reasoningLevel: form.reasoningLevel,
          answer,
          choices,
          selectAllThatApply,
          correctAnswers,
          secondaryTopicsId: form.secondaryTopicIds.length ? form.secondaryTopicIds : undefined,
          isDraft: nextIsDraft,
          // The sharing choice only travels with a write that approves. On the
          // `wasApproved` path this write reverts to draft, where sharing does
          // not apply and the author re-decides when they mark it reviewed
          // again; omitting it there keeps the edit branch from silently
          // dropping a checked box on the approval path (#1652 review).
          ...(nextIsDraft === false && { shareWithExtensions: shareOnSave }),
        });
        // … then the question metadata (description, topic, type), now unlocked.
        await questionService.updateQuestion(sourceQuestionId, {
          description:
            form.description.trim() || createDescriptionFromText(form.questionText) || null,
          ...(primaryTopicChanged && { primaryTopicId: form.primaryTopicId.trim() }),
          ...(typeChanged && { type: form.questionType }),
        });
        if (wasApproved) {
          toast("Saved — reopened for review", {
            description:
              "Editing an approved question reopens it as a draft. Mark it reviewed again to publish.",
          });
        } else {
          toast("Question updated", { description: "Your changes have been saved." });
        }
        navigateBackToQuestions();
        return;
      }

      if (mode === "variant") {
        if (sourceQuestionId == null) throw new Error("Missing source question for the variant.");
        const referenceId = sourceVariant?.referenceId ?? sourceVariant?.id;
        await questionService.createVariant(sourceQuestionId, {
          questionText: form.questionText.trim(),
          difficulty: form.difficulty,
          reasoningLevel: form.reasoningLevel,
          answer,
          choices,
          selectAllThatApply,
          correctAnswers,
          secondaryTopicsId: form.secondaryTopicIds.length ? form.secondaryTopicIds : undefined,
          referenceId: referenceId != null ? Number(referenceId) : undefined,
          isAiGenerated,
          isDraft: !approveOnSave,
          shareWithExtensions: shareOnSave,
        });
        toast("Variant added", { description: "The new variant has been saved." });
        navigateBackToQuestions();
        return;
      }

      // create
      const description =
        form.description.trim() || createDescriptionFromText(form.questionText) || null;
      const createdQuestion = await questionService.createQuestion({
        description: description || undefined,
        courseId: validCourseId,
        primaryTopicId: form.primaryTopicId.trim(),
        type: form.questionType,
      });
      await questionService.createVariant(createdQuestion.id, {
        questionText: form.questionText.trim(),
        difficulty: form.difficulty,
        reasoningLevel: form.reasoningLevel,
        answer,
        choices,
        selectAllThatApply,
        correctAnswers,
        secondaryTopicsId: form.secondaryTopicIds.length ? form.secondaryTopicIds : undefined,
        isAiGenerated,
        isDraft: !approveOnSave,
        shareWithExtensions: shareOnSave,
      });
      if (queueActive) {
        toast("Question created", {
          description: `Draft ${currentDraftIndex + 1} of ${drafts.length} saved.`,
        });
        finishDraft("saved");
        return;
      }
      toast("Question created", { description: "The question has been added to the bank." });
      navigateBackToQuestions();
    } catch (err: unknown) {
      const e = err as { response?: { data?: { error?: string } }; message?: string };
      const raw = e?.response?.data?.error ?? e?.message ?? "Failed to save question.";
      // Surface the §19 lock in plain language instead of a raw error code.
      const message =
        raw === "VARIANT_LOCKED"
          ? "This question is approved and locked. Only an instructor can reopen it for editing."
          : raw;
      setError(message);
      toast.error("Save failed", { description: message });
    } finally {
      if (mountedRef.current) setIsSubmitting(false);
    }
  };

  saveRef.current = handleSave;

  // Cmd/Ctrl+Enter saves (matches the kbd hint on the Save button).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // ── Guards / loading states ──────────────────────────────────────────────
  if (!validCourseId) {
    return (
      <ComposerShell title="Question composer" onCancel={() => navigate("/courses")}>
        <Card>
          <CardContent className="py-10 text-center">
            <p className="text-sm text-muted-foreground">This course could not be found.</p>
            <Button className="mt-4" onClick={() => navigate("/courses")}>
              Back to courses
            </Button>
          </CardContent>
        </Card>
      </ComposerShell>
    );
  }

  if (accessLoading) {
    return (
      <ComposerShell title={contextTitle} onCancel={navigateBackToQuestions}>
        <ComposerSkeleton />
      </ComposerShell>
    );
  }

  if (!canWrite) {
    return (
      <ComposerShell title={contextTitle} onCancel={navigateBackToQuestions}>
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <IconLock className="size-8 text-muted-foreground" aria-hidden />
            <div>
              <p className="text-base font-medium text-foreground">
                You have read-only access to this course
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                You do not have permission to create or edit questions here.
              </p>
            </div>
            <Button variant="outline" onClick={navigateBackToQuestions}>
              Back to questions
            </Button>
          </CardContent>
        </Card>
      </ComposerShell>
    );
  }

  if (sourceLoading) {
    return (
      <ComposerShell title={contextTitle} onCancel={navigateBackToQuestions}>
        <ComposerSkeleton />
      </ComposerShell>
    );
  }

  if (sourceError) {
    return (
      <ComposerShell title={contextTitle} onCancel={navigateBackToQuestions}>
        <Card>
          <CardContent className="py-10 text-center">
            <p className="text-sm text-destructive">{sourceError}</p>
            <Button className="mt-4" variant="outline" onClick={navigateBackToQuestions}>
              Back to questions
            </Button>
          </CardContent>
        </Card>
      </ComposerShell>
    );
  }

  const showErr = (key: keyof typeof validation.errors) =>
    attemptedSave ? validation.errors[key] : undefined;

  // ── Main render ──────────────────────────────────────────────────────────
  return (
    <ComposerShell
      title={contextTitle}
      courseCode={course?.code ?? undefined}
      onCancel={handleCancel}
      onSave={handleSave}
      saving={isSubmitting}
      saveLabel={
        mode === "variant"
          ? "Add variant"
          : mode === "edit"
            ? "Save changes"
            : queueActive
              ? "Save & next"
              : "Save question"
      }
    >
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        {/* LEFT: form */}
        <div className="flex flex-col gap-6">
          {queueActive && (
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
                <DraftQueueStrip
                  statuses={drafts.map((d) => d.status)}
                  currentIndex={currentDraftIndex}
                  onSelect={selectDraft}
                  disabled={isSubmitting || isGenerating}
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => finishDraft("discarded")}
                  disabled={isSubmitting}
                >
                  Discard draft
                </Button>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2.5 text-base">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary/15 text-secondary">
                  <IconCategory className="size-3.5" aria-hidden />
                </span>
                Question type
              </CardTitle>
            </CardHeader>
            <CardContent>
              {mode === "variant" ? (
                <p className="text-sm text-muted-foreground">
                  {questionTypeLabels[form.questionType]}{" "}
                  <span className="text-xs">(inherited from the original question)</span>
                </p>
              ) : (
                <QuestionTypeSelector
                  value={form.questionType}
                  onChange={(t) => setField("questionType", t)}
                  disabled={isSubmitting}
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2.5 text-base">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent/15 text-accent">
                  <IconPencil className="size-3.5" aria-hidden />
                </span>
                Content
              </CardTitle>
            </CardHeader>
            <CardContent>
              {/* Reuse the dialog's output panel (stem + MCQ choices / answer). */}
              <div id="composer-question-text" />
              <div id="composer-mcq-choices" />
              <QuestionOutputPanel
                questionType={form.questionType}
                variantText={form.questionText}
                variantChoices={form.choices}
                variantAnswer={form.answer}
                onVariantTextChange={(v) => setField("questionText", v)}
                onVariantChoicesChange={(c) => setField("choices", c)}
                onVariantAnswerChange={(v) => setField("answer", v)}
                selectAllThatApply={form.selectAllThatApply}
                correctAnswers={form.correctAnswers}
                onSelectAllThatApplyChange={(v) => setField("selectAllThatApply", v)}
                onCorrectAnswersChange={(letters) => setField("correctAnswers", letters)}
                disabled={isSubmitting}
                isStreaming={isGenerating}
                onClear={() =>
                  setForm((prev) => ({
                    ...prev,
                    questionText: "",
                    choices: DEFAULT_CHOICES.map((c) => ({ ...c })),
                    answer: "",
                    selectAllThatApply: false,
                    correctAnswers: [],
                  }))
                }
                idPrefix="composer"
                answerRequired={false}
              />
              {showErr("questionText") && (
                <p className="mt-2 text-xs text-destructive">{validation.errors.questionText}</p>
              )}
              {showErr("choices") && (
                <p className="mt-2 text-xs text-destructive">{validation.errors.choices}</p>
              )}
              {showErr("answer") && (
                <p className="mt-2 text-xs text-destructive">{validation.errors.answer}</p>
              )}
            </CardContent>
          </Card>

          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>

        {/* RIGHT: metadata + AI assist + variant list */}
        <div className="flex flex-col gap-6 lg:sticky lg:top-20 lg:self-start">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2.5 text-base">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--color-gold-500)]/15 text-[var(--color-gold-600)]">
                  <IconTags className="size-3.5" aria-hidden />
                </span>
                Metadata
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ComposerMetadataFields
                value={metadataValue}
                topics={topics}
                topicsLoading={topicsLoading}
                disabled={isSubmitting}
                primaryTopicReadOnly={mode === "variant"}
                primaryTopicName={sourcePrimaryTopicName}
                errors={{ primaryTopic: showErr("primaryTopic") }}
                onDifficultyChange={(v) => setField("difficulty", v)}
                onReasoningChange={(v) => setField("reasoningLevel", v)}
                onPrimaryTopicChange={(v) => setField("primaryTopicId", v)}
                onSecondaryTopicsChange={(v) => setField("secondaryTopicIds", v)}
                onDescriptionChange={(v) => setField("description", v)}
                onCreateTopic={mode === "variant" ? undefined : handleCreateTopic}
              />
            </CardContent>
          </Card>

          <QuestionAIControls
            value={{
              generationPrompt: form.generationPrompt,
              generationModel: form.generationModel,
            }}
            onChange={(field, value) => setField(field, value)}
            onGenerate={handleGenerateWithAI}
            isGenerating={isGenerating}
            questionCount={questionCount}
            onQuestionCountChange={mode === "create" ? setQuestionCount : undefined}
            availableModels={availableModels}
            providerApiKey={providerApiKey}
            onProviderApiKeyChange={(value) => {
              setProviderApiKey(value);
              setApiKeySaveState("idle");
            }}
            onSaveProviderApiKey={async () => {
              const provider = apiKeyStorage.getProviderFromModel(form.generationModel);
              if (!provider || !providerApiKey.trim()) return;
              setApiKeySaveState("saving");
              try {
                const result = await apiKeyStorage.setApiKey(provider, providerApiKey.trim());
                setApiKeySaveState("saved");
                toast("API key saved", {
                  description: result.storedRemotely
                    ? "Stored securely in EduAI for your account."
                    : "Core is unavailable; using an encrypted browser fallback until it reconnects.",
                });
              } catch {
                setApiKeySaveState("error");
                toast.error("Failed to save API key", {
                  description: "Could not store the key locally. Try again.",
                });
              }
            }}
            apiKeySaveState={apiKeySaveState}
            status={eduaiStatus.status}
            statusMessage={eduaiStatus.message}
            statusProvider={eduaiStatus.provider}
            onRefreshStatus={eduaiStatus.refresh}
            questionGenerationPhase={eduaiStatus.questionGenerationPhase}
            courseWarningMessage={courseWarningMessage}
            mode={mode === "variant" ? "variant" : "new"}
            // The prompt lists course topic IDs and drafts resolve against them, so wait for them.
            disabled={isSubmitting || topicsLoading}
          />

          {mode === "edit" && sourceQuestion && (sourceQuestion.variants?.length ?? 0) > 1 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Other variants</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                {sourceQuestion
                  .variants!.filter((v) => v.id !== sourceVariant?.id)
                  .map((v) => (
                    <div
                      key={v.id}
                      className="rounded-[var(--radius-lg)] border border-border bg-muted/40 px-3 py-2"
                    >
                      <p className="line-clamp-2 text-sm text-foreground">
                        {v.questionText || "Untitled variant"}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Variant #{v.id} · {v.difficulty}
                      </p>
                    </div>
                  ))}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {/* Mark-as-reviewed control lives near the save area for parity with the dialog. */}
      <Separator className="my-6" />
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="composer-mark-reviewed"
            checked={markAsReviewed}
            onChange={(e) => {
              const reviewed = e.target.checked;
              setMarkAsReviewed(reviewed);
              // Sharing only takes effect on approval, so a question that stops
              // being reviewed stops being shared with it (#1555).
              if (!reviewed) setShareWithExtensions(false);
            }}
            disabled={isSubmitting || !canApproveVariant}
            className="size-4 cursor-pointer rounded border-border [accent-color:var(--secondary)]"
          />
          <Label
            htmlFor="composer-mark-reviewed"
            className="cursor-pointer text-sm text-foreground"
          >
            Mark as reviewed{" "}
            <span className="text-muted-foreground">(otherwise saved as a draft)</span>
          </Label>
          <HelpHint {...QUESTION_MAKER_HELP.draftVsReviewed} LinkComponent={Link} />
        </div>
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="composer-share-with-extensions"
            data-testid="share-with-extensions"
            checked={shareWithExtensions}
            onChange={(e) => setShareWithExtensions(e.target.checked)}
            disabled={isSubmitting || !canApproveVariant || !markAsReviewed}
            className="size-4 cursor-pointer rounded border-border [accent-color:var(--secondary)]"
          />
          <Label
            htmlFor="composer-share-with-extensions"
            className={`cursor-pointer text-sm ${
              markAsReviewed ? "text-foreground" : "text-muted-foreground"
            }`}
          >
            Usable by other EduAI extensions{" "}
            <span className="text-muted-foreground">
              {markAsReviewed ? "(available to AI Tutor once synced)" : "(mark as reviewed first)"}
            </span>
          </Label>
        </div>
      </div>

      {/* AI error details */}
      {showErrorDetails && errorModalMessage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowErrorDetails(false)}
        >
          <Card className="max-w-2xl" onClick={(e) => e.stopPropagation()}>
            <CardHeader>
              <CardTitle>AI generation error details</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="rounded-[var(--radius-lg)] border border-destructive/40 bg-destructive/10 p-4">
                <p className="whitespace-pre-wrap break-words text-sm text-foreground">
                  {errorModalMessage}
                </p>
              </div>
              <div className="mt-4 flex justify-end">
                <Button onClick={() => setShowErrorDetails(false)}>Close</Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </ComposerShell>
  );
}

// ── Shell (sticky action bar + page padding) ─────────────────────────────────
interface ComposerShellProps {
  title: string;
  courseCode?: string;
  children: ReactNode;
  onCancel: () => void;
  onSave?: () => void;
  saving?: boolean;
  saveLabel?: string;
}

function ComposerShell({
  title,
  courseCode,
  children,
  onCancel,
  onSave,
  saving,
  saveLabel = "Save",
}: ComposerShellProps) {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 pb-16 lg:px-6">
      <div className="sticky top-[var(--header-height)] z-10 -mx-4 mb-6 flex items-center justify-between gap-3 border-b border-border bg-background/95 px-4 py-3 backdrop-blur lg:-mx-6 lg:px-6">
        <div className="flex items-center gap-2 min-w-0">
          <Button variant="ghost" size="icon" onClick={onCancel} aria-label="Cancel">
            <IconArrowLeft className="size-5" />
          </Button>
          <h1 className="truncate text-base font-semibold text-foreground">
            {title}
            {courseCode && (
              <span className="ml-2 text-sm font-normal text-muted-foreground">{courseCode}</span>
            )}
          </h1>
        </div>
      </div>
      {children}
      {onSave && (
        <div className="sticky bottom-0 z-10 -mx-4 mt-6 flex items-center justify-end gap-2 border-t border-border bg-background/95 px-4 py-3 backdrop-blur lg:-mx-6 lg:px-6">
          <Button variant="ghost" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={onSave} disabled={saving} className="gap-1.5">
            <IconDeviceFloppy className="size-4" />
            {saving ? "Saving…" : saveLabel}
            <kbd className="ml-1 hidden items-center gap-0.5 rounded border border-primary-foreground/30 px-1 text-[10px] sm:inline-flex">
              <IconCornerDownLeft className="size-3" />
            </kbd>
          </Button>
        </div>
      )}
    </div>
  );
}
