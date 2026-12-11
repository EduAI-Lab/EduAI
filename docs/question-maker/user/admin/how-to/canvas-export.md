# Canvas LMS Export Guide

Export a Question Maker assessment as a graded quiz in the linked Canvas course. For the reverse workflow, see [Import from Canvas](canvas-import-assessment.md).

## Table of Contents

- [Prerequisites](#prerequisites)
- [Export the assessment](#step-4-export-assessment-from-question-maker)
- [Verify the quiz](#step-5-find-exported-quiz-in-canvas)
- [Test mode](#testing-without-canvas-access)
- [Troubleshooting](#troubleshooting)

## Prerequisites

Use a Core instructor, unit administrator, or platform administrator account with at least instructor-level access to the assessment's course. A unit administrator's course access depends on their authorized units or active enrollment. The assessment's course must already be linked to the intended Canvas course. The Canvas account used for a real export needs teacher access and permission to create quizzes and questions in that course. Core must allow instructor Canvas connections if you have the instructor platform role.

<a name="step-1-create-instructor-account"></a>

## Open Question Maker

Sign into Core with an eligible account and open Question Maker from the app switcher. Confirm you can open the assessment in the intended course.

<a name="step-2-generate-canvas-api-key"></a>

## Connect your Canvas account

<a name="steps-to-generate-api-key"></a>

### Get a personal token

If you need a personal token, use your institution's Canvas account instructions. See [Core Canvas token setup](../../../../core/developer/how-to/canvas-api-integration-guide.md#5-create-a-canvas-api-token).

### Security Notes

Enter the token in **Settings → Canvas**. Core stores this connection for your account. Keep the token out of shared notes and issue reports. Reconnect in Settings when Canvas revokes or expires it.

<a name="step-3-create-a-course-in-canvas"></a>

## Link a Canvas course

Use a Canvas course you teach and fetch it into Core before exporting. Then open that linked course in Question Maker. Both the dialog and the server require the linked course. If you need a sandbox course, ask your Canvas administrator for one.

## Step 4: Export Assessment from Question Maker

### 4.1 Navigate to Assessment

Open the course's **Assessments** tab and select the assessment. Include at least one question in a section and mark every variant **Reviewed** before exporting.

### 4.2 Initiate Export

1. In the assessment header, choose **Export → Send to Canvas**.
2. If prompted to connect, enter the Canvas instance URL and API key, then select **Connect Canvas**. To manage an existing connection or use test mode, open **Settings → Canvas**.
3. Confirm the linked **Canvas course** shown in the dialog. If the app cannot verify the link, retry or open the course fetched from Canvas in Core.
4. Leave **Publish in Canvas** off to inspect the quiz before releasing it. Turn it on when the quiz is ready for students.
5. Select **Export to Canvas** and check the success result.

### 4.3 What Gets Exported

Question Maker creates a graded quiz with the assessment title and exports its section questions in display order. Multiple-choice questions use their structured choices and answer. Short and long answers become the corresponding Canvas question types. If a question fails during export, Question Maker attempts to remove the partial quiz and reports a cleanup failure if it occurs.

## Step 5: Find Exported Quiz in Canvas

In Canvas, open the linked course and find the quiz under **Quizzes**. Confirm the title, question count and order, answers, and publish state. If you kept the quiz unpublished, review it in Canvas before publishing.

## Testing Without Canvas Access

### Using Test Mode

Choose test mode in **Settings → Canvas**. It simulates Canvas operations and can be used without a real Canvas token. The app still requires access to the assessment and a linked course for export. Before a real export, check that **Settings → Canvas** shows the intended connection and test mode is off.

### Benefits of Test Mode

Use test mode to check the Question Maker dialog and export result. Verify Canvas permissions and publishing with a real connection.

## Troubleshooting

<a name="1-canvas-integration-not-configured"></a>

<a name="2-no-courses-found"></a>

<a name="3-failed-to-export-assessment"></a>

<a name="4-canvas-api-error-401-unauthorized"></a>

<a name="5-canvas-api-error-403-forbidden"></a>

<a name="6-questions-not-appearing-correctly"></a>

<a name="7-quiz-created-but-questions-missing"></a>

### Common Issues and Solutions

| Symptom | Check |
| --- | --- |
| Canvas integration is missing | Save a connection under **Settings → Canvas**. |
| Question Maker cannot verify the link | Open the course fetched from Canvas in Core, then check that the same course is linked in Question Maker. |
| The assessment cannot be exported | Add questions, review draft variants, and verify your course permissions. |
| Canvas rejects the export | Check the token and verify your Canvas account has quiz permissions in the linked course. |
| Questions are missing or appear unexpected | Review the Question Maker variants and the exported Canvas quiz. If a partial quiz remains after a reported cleanup failure, inspect it in Canvas before retrying. |

### Getting Help

Record the course and assessment, the exact error, and whether test mode was enabled. Use the in-app bug report for Question Maker issues. Omit Canvas credentials.

## Best Practices

### Before Exporting

Review each variant and confirm the intended Canvas course and publish setting.

### After Exporting

Check the quiz and its publish state directly in Canvas.

### Security

Keep each Canvas connection tied to the account that uses it. Manage or disconnect the token in Settings.

## Additional Resources

- [Core Canvas integration guide](../../../../core/developer/how-to/canvas-api-integration-guide.md)
- [Question Maker staff guides](../README.md)
