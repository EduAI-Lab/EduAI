# Using AI Tutor as course staff

Open **Courses** in AI Tutor and select the course you want to work on. Create courses in EduAI Core. Use AI Tutor to build and teach with modules, lessons, and activities inside an existing course.

## Course access by role

### Teaching assistants

You need a TA enrollment in the course. You can review and grade submissions and view feedback and analytics for that course. Course content is read-only for TAs, and an assisted course does not give you student access to submit answers or chat with the study buddy. If you are enrolled as a student in another course, you can complete activities there.

### Instructors

Use the course tools for courses you instruct. Your course assignment determines which courses you can author, publish, and review.

### Unit administrators

Use the course tools for courses in units you are authorized to manage. Platform-wide AI settings and bug report triage require the platform administrator role.

#### Unit administrator tour

Open the help button in the header and select the offered tour. The unit administrator tour covers the **Dashboard** and **Courses**.

## Build course content

You need to be an instructor assigned to the course, a unit administrator authorized for its unit, or a platform administrator.

1. On the course page, select **Add module** and enter a title.
2. Open the module, select **Add lesson**, and add the lesson content.
3. Open the lesson, select **Add activity**, and set up a multiple-choice or short-answer question. Add the expected answer, a main topic, and any hints or secondary topics.
4. Keep at least one of **Teach me** or **Guide me** enabled and save the activity.
5. To add a custom mode, turn on **Custom prompt** on the saved activity, enter a title and prompt, and select **Save prompt**.

For a course linked to Core, **Add activity** → **From the question bank** lets you start from an available shared question. Review the copied fields before saving.

On the course page, **Preview as student** opens a read-only learner layout when available. Check publication separately, because staff preview can show drafts.

## Publish course content

You need course authoring access. Publish from the course down to the lesson.

1. Publish the course in Core, or use the course publish action when it appears on your AI Tutor dashboard.
2. On the AI Tutor course page, publish the module after the course is published.
3. Open the module and publish each lesson you want students to see. The course and module must both be published.

Publishing a parent does not publish its children. Unpublishing a module also unpublishes its lessons. To take a course offline, unpublish it in EduAI Core. This hides the course from students. Check the module and lesson publish states before making the course available again.

## Reuse course content

You need permission to manage both the source and destination courses to import content.

- To copy modules with their lessons and activities, open **Import** on the destination course page. Select a source course you can manage and choose the modules.
- To copy individual lessons, open **Import** on the destination module page. Choose the lessons from a source course you can manage.
- To copy a single activity within its lesson, use **Duplicate** on the activity. To bring an activity into a different lesson, open **Import** from the destination lesson and select an available activity.

Review the copied questions, answers, and topics in the destination before publishing.

## Use course topics

Set a main topic for each activity and add secondary topics if needed. Manage the topics for your course in EduAI Core. AI Tutor refreshes the topic list from Core automatically, so reopen the course after a topic change if the new topic has not appeared.

## Manage enrollments

Use **Enrollments** on the course page in EduAI Core. You need an instructor assignment or administrator access for the course, and any applicable enrollment policy must allow the action. Assign the TA role only for courses the person assists. For roster tools and access rules, see the [Core instructor guide](../../../core/user/admin/instructor-onboarding.md#enrollments).

## Review course activity

Open **Submissions**, **Feedback**, or **Analytics** on a course you instruct, assist, or administer. Use **Submissions** to review student answers and grade them when the grading controls are available. **Feedback** shows activity ratings and comments. **Analytics** summarizes activity results for the course.

## Platform administration

The **Admin** area requires the platform administrator role. Open **AI oversight** to review tutor activity across courses.

### Configure the AI model policy

1. Open **Admin** → **AI settings**.
2. Choose which tutor models students may use, and set the default tutor and supervisor models.
3. Set whether supervisor review is enabled and the maximum number of review iterations.
4. Select **Save loop settings**.

### Triage bug reports

Open **Admin** → **Bug reports**. Review the report and any attachments the reporter chose to include, then update its status. Reports submitted anonymously hide the reporter's name and email in the triage view.
