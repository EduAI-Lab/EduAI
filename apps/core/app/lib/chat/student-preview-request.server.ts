// Only server code can mark an individual request as a preview chat turn.
const previewCourses = new WeakMap<Request, string>();

export function markStudentPreviewChatRequest(request: Request, courseId: string): void {
  previewCourses.set(request, courseId);
}

export function studentPreviewChatCourse(request: Request): string | undefined {
  return previewCourses.get(request);
}
