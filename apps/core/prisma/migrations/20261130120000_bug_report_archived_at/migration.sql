-- Admins archive resolved bug reports out of the active triage list (#2210).
ALTER TABLE "bug_reports" ADD COLUMN "archivedAt" TIMESTAMP(3);
