import { config } from "../config/settings.js";
import eduaiService from "../services/eduaiService.js";
import { FALLBACK_GENERATION_MODEL } from "../services/modelCatalog.js";
import { qmAiProviderCallAdmission, qmAiUserRateLimit } from "../middleware/aiAdmission.js";
import {
  generateProgressiveQuestions,
  progressiveProviderCost,
  validateComposerGeneration,
} from "../services/progressiveGeneration.js";

/** Extends the authenticated QM router without changing its legacy JSON flow. */
export function attachProgressiveGeneration(
  router,
  { resolveCourse, courseFields, getMaterialContext = async () => [], sendFailure },
) {
  const admission = qmAiProviderCallAdmission({
    getDeadlineMs: () => config.qmGenerateDeadlineMs ?? 240_000,
    validate: (body) => {
      const budget = validateComposerGeneration(body);
      if (["QM_PROMPT_REQUIRED", "QM_PROMPT_TOO_LARGE"].includes(budget.code)) return budget;
      const hasCourseId = body.courseId != null && String(body.courseId).trim() !== "";
      const hasCourseCode = typeof body.courseCode === "string" && body.courseCode.trim() !== "";
      if (!hasCourseId && !hasCourseCode)
        return {
          status: 400,
          code: "QM_COURSE_REQUIRED",
          message: "Course id or course code is required",
        };
      return budget;
    },
    getCost: (req) => progressiveProviderCost(req.aiAdmission.numQuestions),
  });
  router.post(
    "/generate-questions",
    (req, _res, next) =>
      req.body?.streaming === true || Number(req.body?.numQuestions) > 5 ? next() : next("route"),
    qmAiUserRateLimit,
    admission,
    async (req, res) => {
      let heartbeat;
      const streaming = req.body.streaming === true;
      const send = (event) => {
        if (res.destroyed || res.writableEnded) return;
        res.write(JSON.stringify(event) + "\n");
        res.flush?.();
      };
      try {
        const budget = req.aiAdmission;
        const resolved = await resolveCourse(req, req.aiOperation.signal);
        if (resolved.error) return res.status(resolved.error.status).json(resolved.error.body);
        const { course: qmCourse } = resolved;
        const fields = courseFields(
          qmCourse,
          typeof req.body.courseCode === "string" ? req.body.courseCode.trim() : "",
        );
        const materialSources = await getMaterialContext({
          qmCourseId: qmCourse.id,
          coreCourseId: fields.coreCourseId,
          topicIds: req.body.topicIds,
          prompt: budget.prompt,
          cookie: req.headers.cookie ?? "",
          signal: req.aiOperation.signal,
        });
        const choiceCount = Number(req.body.mcqRequiredChoiceCount);
        const params = {
          ...budget,
          materialSources,
          courseId: fields.coreCourseId,
          courseCode: fields.resolvedCourseCode,
          model: req.body.model || FALLBACK_GENERATION_MODEL,
          apiKeys: req.body.apiKeys || {},
          difficultyDistribution: req.body.difficultyDistribution || {
            easy: 0,
            medium: budget.numQuestions,
            hard: 0,
          },
          reasoningDistribution: req.body.reasoningDistribution || {
            factual: 40,
            analytical: 30,
            application: 30,
          },
          timeoutMs: config.qmGenerateProviderTimeoutMs ?? 120_000,
          cookie: req.headers.cookie ?? "",
          signal: req.aiOperation.signal,
          deadlineAt: req.aiOperation.deadlineAt,
          ...(Number.isInteger(choiceCount) && choiceCount >= 2
            ? { mcqRequiredChoiceCount: Math.min(26, choiceCount) }
            : {}),
        };
        if (streaming) {
          res.set({
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
          });
          res.flushHeaders();
          send({ type: "started", requested: budget.numQuestions });
          heartbeat = setInterval(() => send({ type: "heartbeat" }), 10_000);
          heartbeat.unref?.();
        }
        const result = await generateProgressiveQuestions(
          (request) => eduaiService.generateQuestions(request),
          params,
          streaming
            ? (question, count) =>
                send({ type: "question", question, count, requested: budget.numQuestions })
            : undefined,
        );
        const incomplete = result.questions.length < budget.numQuestions;
        const failureCode =
          result.failure?.reasonCode === "PROVIDER_API_KEY_REQUIRED"
            ? "PROVIDER_API_KEY_REQUIRED"
            : "QM_GENERATION_INCOMPLETE";
        const message =
          failureCode === "PROVIDER_API_KEY_REQUIRED"
            ? "The AI provider rejected your API key. Save completed drafts and check the saved key before retrying."
            : `Generated ${result.questions.length} of ${budget.numQuestions} questions. Save completed drafts before trying the remaining questions, or try another model.`;
        const payload = {
          success: result.questions.length > 0,
          ...(incomplete
            ? {
                code: failureCode,
                error: message,
              }
            : {}),
          data: {
            questions: result.questions,
            count: result.questions.length,
            requested: budget.numQuestions,
            incomplete,
            course: {
              id: qmCourse.id,
              name: qmCourse.name,
              code: fields.resolvedCourseCode,
              coreCourseId: fields.coreCourseId ?? null,
            },
            sources: materialSources.map(({ text, ...source }) => source),
          },
        };
        if (streaming) {
          send({ type: "complete", ...payload });
          res.end();
        } else res.status(payload.success ? 200 : 422).json(payload);
      } catch (error) {
        if (!res.headersSent)
          return sendFailure(res, error, "EDUAI_GENERATION_FAILED", "Failed to generate questions");
        send({
          type: "error",
          code: "QM_GENERATION_FAILED",
          error: "Question generation stopped. Keep any drafts already shown and try again.",
        });
        res.end();
      } finally {
        if (heartbeat) clearInterval(heartbeat);
      }
    },
  );
}
