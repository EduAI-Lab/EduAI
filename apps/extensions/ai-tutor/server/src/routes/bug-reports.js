import express from "express";
import { requireRole } from "../middleware/auth.js";
import { getEduAiCookieForRequest } from "../services/eduaiAuth.js";
import {
  BugReportError,
  archiveResolvedAdminBugReports,
  createBugReport,
  getAdminBugReport,
  listAdminBugReports,
  setAdminBugReportArchived,
  updateBugReportStatus,
} from "../services/bugReports.js";
import { logSafeError, sendSafeError } from "../utils/safeErrors.js";
import {
  BugReportArchiveUpdateSchema,
  BugReportCreateSchema,
  BugReportStatusUpdateSchema,
} from "../../../shared/schemas/mutations.js";

const router = express.Router();

router.post("/bug-reports", async (req, res) => {
  const authUser = req.user;
  if (!authUser) return res.status(401).json({ error: "Authentication required" });
  const parsedBody = BugReportCreateSchema.safeParse(req.body);
  if (!parsedBody.success) {
    const issue = parsedBody.error.issues[0];
    const descriptionIssue = issue?.path[0] === "description";
    return res.status(400).json({
      error: descriptionIssue
        ? "description must be between 10 and 2000 characters"
        : "Invalid payload",
    });
  }
  try {
    await createBugReport(authUser, parsedBody.data);
    res.status(201).json({ ok: true });
  } catch (error) {
    if (error instanceof BugReportError) {
      return res.status(error.status).json({ error: error.message });
    }
    logSafeError("[bug-reports] create failed", error);
    sendSafeError(res, error, "Unable to submit bug report");
  }
});

router.get("/admin/bug-reports", requireRole("ADMIN"), async (req, res) => {
  try {
    const cookie = getEduAiCookieForRequest(req);
    const rows = await listAdminBugReports(cookie);
    res.json(rows);
  } catch (error) {
    logSafeError("[bug-reports] list failed", error);
    const status = typeof error?.status === "number" ? error.status : 500;
    sendSafeError(res, error, "Unable to load bug reports", { status });
  }
});

router.get("/admin/bug-reports/:bugReportId", requireRole("ADMIN"), async (req, res) => {
  try {
    const cookie = getEduAiCookieForRequest(req);
    const row = await getAdminBugReport(cookie, req.params.bugReportId);
    res.json(row);
  } catch (error) {
    if (error instanceof BugReportError) {
      return res.status(error.status).json({ error: error.message });
    }
    logSafeError("[bug-reports] get failed", error);
    const status = typeof error?.status === "number" ? error.status : 500;
    sendSafeError(res, error, "Unable to load bug report", { status });
  }
});

router.post("/admin/bug-reports/archive-resolved", requireRole("ADMIN"), async (req, res) => {
  try {
    const cookie = getEduAiCookieForRequest(req);
    res.json(await archiveResolvedAdminBugReports(cookie));
  } catch (error) {
    logSafeError("[bug-reports] archive resolved failed", error);
    const status = typeof error?.status === "number" ? error.status : 500;
    sendSafeError(res, error, "Unable to archive resolved bug reports", { status });
  }
});

router.patch("/admin/bug-reports/:bugReportId", requireRole("ADMIN"), async (req, res) => {
  const archiveBody = BugReportArchiveUpdateSchema.safeParse(req.body);
  if (archiveBody.success) {
    try {
      const cookie = getEduAiCookieForRequest(req);
      res.json(
        await setAdminBugReportArchived(req.params.bugReportId, archiveBody.data.archived, cookie),
      );
    } catch (error) {
      if (error instanceof BugReportError) {
        return res.status(error.status).json({ error: error.message });
      }
      logSafeError("[bug-reports] archive failed", error);
      const status = typeof error?.status === "number" ? error.status : 500;
      sendSafeError(res, error, "Unable to update bug report", { status });
    }
    return;
  }

  const parsedBody = BugReportStatusUpdateSchema.safeParse(req.body);
  if (!parsedBody.success) {
    return res.status(400).json({ error: "Invalid bug report status" });
  }
  try {
    const cookie = getEduAiCookieForRequest(req);
    const updated = await updateBugReportStatus(
      req.params.bugReportId,
      parsedBody.data.status,
      cookie,
    );
    res.json(updated);
  } catch (error) {
    if (error instanceof BugReportError) {
      return res.status(error.status).json({ error: error.message });
    }
    logSafeError("[bug-reports] update failed", error);
    // Preserve the upstream status like the two GET handlers above. Collapsing
    // it to 500 is what hid a Core 403 behind "Unable to update bug report".
    const status = typeof error?.status === "number" ? error.status : 500;
    sendSafeError(res, error, "Unable to update bug report", { status });
  }
});

export default router;
