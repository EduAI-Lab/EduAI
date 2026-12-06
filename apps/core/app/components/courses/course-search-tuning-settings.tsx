import { useState } from "react";
import { IconSettings } from "@tabler/icons-react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Switch,
} from "@eduai/ui";
import { usePolicyGate } from "~/components/policy/policy-gate";
import type { CourseDetail } from "~/hooks/api/use-course-detail";
import { ASSISTANT_DISPLAY_NAME } from "~/lib/assistant/assistant-settings";

type SearchTuning = Pick<
  CourseDetail,
  "ragTopK" | "ragSimilarityThreshold" | "aiAssistantEnabled"
> & {
  courseScopeGuardrailEnabled: boolean;
};

export function CourseSearchTuningSettings({
  course,
  courseId,
}: {
  course: SearchTuning;
  courseId?: string;
}) {
  const { isEnabled } = usePolicyGate();
  const [ragTopK, setRagTopK] = useState<string>(course.ragTopK?.toString() ?? "");
  const [ragThreshold, setRagThreshold] = useState<string>(
    course.ragSimilarityThreshold?.toString() ?? "",
  );
  const [courseScopeGuardrailEnabled, setCourseScopeGuardrailEnabled] = useState(
    course.courseScopeGuardrailEnabled,
  );
  const [aiAssistantEnabled, setAiAssistantEnabled] = useState(course.aiAssistantEnabled !== false);
  const [ragSaving, setRagSaving] = useState(false);
  const [ragSaveMsg, setRagSaveMsg] = useState<string | null>(null);

  const saveRagSettings = async () => {
    if (!courseId) return;
    setRagSaving(true);
    setRagSaveMsg(null);
    try {
      // `null` on either tuning field means "use the deployment default", so
      // both are always sent rather than omitted when blank.
      const payload: Required<SearchTuning> = {
        courseScopeGuardrailEnabled,
        aiAssistantEnabled,
        ragTopK: ragTopK === "" ? null : parseInt(ragTopK, 10),
        ragSimilarityThreshold: ragThreshold === "" ? null : parseFloat(ragThreshold),
      };
      const res = await fetch(`/api/courses/${courseId}/rag-settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        setRagSaveMsg("Saved.");
      } else {
        const err = await res.json().catch(() => ({}));
        setRagSaveMsg(err?.error ?? "Save failed.");
      }
    } catch {
      setRagSaveMsg("Network error.");
    } finally {
      setRagSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <IconSettings className="h-5 w-5" />
          Search Tuning
        </CardTitle>
        <CardDescription>
          Override how course chat searches this course's materials by default. Leave a field blank
          to use the platform default.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid gap-6 max-w-sm">
          <div className="flex items-center justify-between gap-3 rounded-lg border p-4">
            <div className="flex flex-col gap-1">
              <Label htmlFor="course-scope-guardrail">Restrict Course Chat to this course</Label>
              <p className="text-xs text-muted-foreground">
                When enabled, clearly off-topic student requests are redirected. This is off by
                default.
              </p>
              {/* #1938: without this the switch looks live while doing nothing. */}
              {!isEnabled("chat.courseScopeGuardrailEnabled") && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  Turned off for the whole platform in Admin → Settings, so this has no effect right
                  now.
                </p>
              )}
            </div>
            <Switch
              id="course-scope-guardrail"
              checked={courseScopeGuardrailEnabled}
              onCheckedChange={setCourseScopeGuardrailEnabled}
              aria-label="Restrict Course Chat to this course"
            />
          </div>
          <div className="flex items-center justify-between gap-3 rounded-lg border p-4">
            <div className="flex flex-col gap-1">
              <Label htmlFor="course-ai-assistant">
                Let {ASSISTANT_DISPLAY_NAME} answer from this course
              </Label>
              <p className="text-xs text-muted-foreground">
                The help assistant can answer questions about this course&apos;s materials for
                people who can see them. Turn off to keep this course&apos;s content out of the
                assistant entirely.
              </p>
            </div>
            <Switch
              id="course-ai-assistant"
              checked={aiAssistantEnabled}
              onCheckedChange={setAiAssistantEnabled}
              aria-label={`Let ${ASSISTANT_DISPLAY_NAME} answer from this course`}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="ragTopK">
              Results per question{" "}
              <span className="text-muted-foreground text-xs">(default: 4)</span>
            </Label>
            <Input
              id="ragTopK"
              type="number"
              min={1}
              max={20}
              placeholder="e.g. 6"
              value={ragTopK}
              onChange={(e) => setRagTopK(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Maximum number of material excerpts course chat can use to answer each question
              (1–20).
            </p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="ragThreshold">
              Minimum match relevance{" "}
              <span className="text-muted-foreground text-xs">(default: 0.5)</span>
            </Label>
            <Input
              id="ragThreshold"
              type="number"
              min={0.01}
              max={0.99}
              step={0.05}
              placeholder="e.g. 0.6"
              value={ragThreshold}
              onChange={(e) => setRagThreshold(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Minimum relevance score for a match (0–1). Higher values return fewer but more
              relevant results.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <Button onClick={saveRagSettings} disabled={ragSaving}>
              {ragSaving ? "Saving…" : "Save settings"}
            </Button>
            {ragSaveMsg && <span className="text-sm text-muted-foreground">{ragSaveMsg}</span>}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
