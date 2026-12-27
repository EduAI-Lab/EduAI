// resolveCourseAccess is server-only — import from '~/lib/rbac/resolve-course-access.server'
export type {
  CourseAccess,
  UserRole,
  RbacUser,
  RbacCourse,
  NavItem,
  NavGroupItem,
  NavItemKey,
  NavUser,
} from "./types";
export {
  canCreateCourse,
  canEditCourse,
  canPublishCourse,
  canDeleteCourse,
  canViewEnrollments,
  canManageStudents,
  canManageInstructors,
  canUploadMaterial,
  canViewMaterial,
  canDeleteMaterial,
  canRenameMaterial,
  canSetMaterialCategory,
  canViewTopics,
  canManageTopics,
  courseChatViewPolicyKey,
  manageEnrollmentsPolicyKey,
  canViewCourseChats,
  isStudentAccess,
} from "./permissions";
export type { ChatViewGate } from "./permissions";
export { getNavForUser, getNavSecondaryForUser } from "./nav";
export { INSTRUCTOR_CANDIDATE_ROLES } from "./instructor-candidates";
