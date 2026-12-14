import { StudentViewNotice } from "@eduai/ui/student-view-notice";
import { useLocalUser } from "~/hooks/useLocalUser";
import { getCoreUrl } from "~/lib/coreUrl";

/** Mark the entire Tutor outlet for a Core-issued learner session. Only Core can confirm exit. */
export function PreviewNotice() {
  const { user } = useLocalUser();
  if (!user?.preview) return null;
  const { courseId, courseName } = user.preview;
  return (
    <>
      <title>{`Student view · ${courseName} | AI Tutor`}</title>
      <StudentViewNotice
        courseName={courseName}
        exitHref={`${getCoreUrl().replace(/\/$/, "")}/student-preview/${encodeURIComponent(courseId)}`}
      />
    </>
  );
}
