# AI Tutor — System Overview

<a name="1-introduction--system-overview"></a>
<a name="what-is-ai-tutor"></a>
<a name="how-it-fits-into-eduai"></a>

AI Tutor is part of EduAI. Students complete activities and use the study buddy for explanations and hints. Instructors, unit administrators, and platform administrators can build modules, lessons, and activities in courses they are authorized to manage. Teaching assistants can review and grade work in the courses they assist. EduAI Core manages sign-in and owns course records.

## Table of Contents

- [Choose a guide](#choose-a-guide)
- [Sign in](#sign-in)
- [Find your way](#find-your-way)
- [Settings](#settings)
- [Report a bug](#report-a-bug)
- [Codebase Walkthrough](#6-codebase-walkthrough)

<a name="2-user-roles--permissions"></a>
<a name="role-summary-table"></a>

## Choose a guide

- [Student guide](student/student-guide.md) for opening your courses, completing activities, and getting help from the study buddy.
- [Staff guide](admin/staff-guide.md) for teaching assistants, instructors, unit administrators, and platform administrators. Check the role and course access required for each task.

<a name="5-system-workflows"></a>
<a name="51-signing-in"></a>

## Sign in

Open AI Tutor and sign in with your EduAI account when prompted. You return to the AI Tutor dashboard after signing in. Your course enrollment or staff assignment determines which courses you can open and which actions are available.

<a name="3-navigation--ui-breakdown"></a>
<a name="the-app-shell"></a>
<a name="dashboard-dashboard--shared-across-every-role"></a>

## Find your way

- Open **Dashboard** for shortcuts and work that needs your attention.
- Open **Courses** to find the courses available to you. Teaching assistants can have both courses they assist and courses they take as students.
- Use **Switch app** to go to EduAI Core or Question Maker.
- Open **Help** for page guidance and any tour available for your role.

<a name="settings-settings--any-authenticated-role"></a>

## Settings

Open **Account** → **Settings** to view your profile, change accessibility preferences, or manage provider keys. Follow the [provider API key guide](../../core/user/how-to/provider-api-key-guide.md) if a model asks you to connect a provider.

<a name="49-bug-reporting"></a>
<a name="58-submitting-a-bug-report"></a>

## Report a bug

Anyone signed in to AI Tutor can submit a general report. A report from a lesson can include course and activity details even with diagnostics turned off. If a lesson report is rejected, open **Dashboard** and submit it from there.

1. Open **Help** → **Report a bug**.
2. Select a bug type and describe the issue in 10–2,000 characters. Include the steps to reproduce it and what you expected to happen.
3. Optionally select **Submit anonymously** to hide your name and email in admin triage views.
4. **Include diagnostics** is off by default. Turn it on to attach recent console activity, request metadata, a screenshot, the page URL, and browser information. Check the page for sensitive course or student information first.
5. Select **Submit report**.

<a name="4-main-features"></a>

## More AI Tutor topics

<a name="students"></a>
<a name="student-surfaces"></a>

- [Open a course as a student](student/student-guide.md#open-a-course)

<a name="52-student-completing-an-activity"></a>

- [Complete an activity](student/student-guide.md#complete-an-activity)

<a name="41-ai-powered-tutoring-chat"></a>
<a name="53-student-using-the-ai-tutor"></a>

- [Use the AI study buddy](student/student-guide.md#use-the-ai-study-buddy)

<a name="46-student-progress-tracking"></a>

- [Check your progress](student/student-guide.md#check-your-progress)

<a name="47-activity-feedback"></a>

- [Rate an activity](student/student-guide.md#rate-an-activity)

<a name="48-interactive-guided-tours"></a>

- [Take a guided tour](student/student-guide.md#take-a-guided-tour) or open the [unit administrator tour](admin/staff-guide.md#unit-administrator-tour).

<a name="teaching-assistants-ta"></a>

- [Assist a course as a teaching assistant](admin/staff-guide.md#teaching-assistants)

<a name="instructors"></a>
<a name="instructor--ta--unit-admin-surfaces"></a>

- [Find your staff tasks](admin/staff-guide.md#course-access-by-role)

<a name="unit-administrators"></a>

- [Manage courses in your unit](admin/staff-guide.md#unit-administrators)

<a name="administrators"></a>
<a name="admin-console-admin--admin-only"></a>

- [Open the platform administration tools](admin/staff-guide.md#platform-administration)

<a name="43-course-content-management"></a>
<a name="54-instructor-building-a-course"></a>

- [Build course content](admin/staff-guide.md#build-course-content)

<a name="44-hierarchical-publish-system"></a>

- [Publish course content](admin/staff-guide.md#publish-course-content)

<a name="45-topic-management--core-sync"></a>

- [Manage course topics](admin/staff-guide.md#use-course-topics)

<a name="55-instructor-reusing-content"></a>

- [Reuse course content](admin/staff-guide.md#reuse-course-content)

<a name="56-managing-enrollments"></a>

- [Manage enrollments](admin/staff-guide.md#manage-enrollments)

<a name="410-ai-model-policy-administration"></a>
<a name="57-admin-configuring-the-ai-model-policy"></a>

- [Configure the AI model policy](admin/staff-guide.md#configure-the-ai-model-policy)

<a name="how-the-system-works-at-a-high-level"></a>

- [Understand the runtime architecture](../developer/architecture/overview.md#high-level-topology)

<a name="technology-summary"></a>

- [Find the frontend and backend code](../developer/reference/codebase-walkthrough.md#repository-map)

<a name="42-dual-loop-supervisor-system"></a>

- [See when supervisor review is enabled](../developer/architecture/two-agent-supervisor-system.md#configuration)

## 6. Codebase Walkthrough

See the [AI Tutor codebase walkthrough](../developer/reference/codebase-walkthrough.md) for the repository map and developer entry points.

<a name="repository-map"></a>

- [Repository map](../developer/reference/codebase-walkthrough.md#repository-map)

<a name="frontend-tour-app"></a>

- [Frontend](../developer/reference/codebase-walkthrough.md#frontend)

<a name="backend-tour-server"></a>

- [Backend](../developer/reference/codebase-walkthrough.md#backend)

<a name="database-model"></a>

- [Database model](../developer/architecture/overview.md#data-model-overview-prisma), [migrations](../../../apps/extensions/ai-tutor/server/README.md#migrations), and [seed data](../../../apps/extensions/ai-tutor/server/README.md#seed-data)

<a name="authentication-path"></a>

- [Authentication flow](../developer/architecture/overview.md#authentication-flow)

<a name="ai-tutoring-path"></a>

- [Tutor and supervisor data flow](../developer/architecture/two-agent-supervisor-system.md#data-flow) and API references for [teach](../developer/reference/api-reference.md#post-apiactivitiesactivityidteach), [guide](../developer/reference/api-reference.md#post-apiactivitiesactivityidguide), and [custom](../developer/reference/api-reference.md#post-apiactivitiesactivityidcustom)

<a name="local-development"></a>

- [Monorepo setup](../../../apps/extensions/ai-tutor/README.md#develop-from-the-monorepo-root), [AI Tutor scripts](../../../apps/extensions/ai-tutor/README.md#scripts), and the [canonical test inventory](../../../TESTS.md)

<a name="recommended-reading-order"></a>

- [Further reading](../developer/reference/codebase-walkthrough.md#further-reading)
