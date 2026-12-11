import { Markdown, MarkdownStylesProvider, cn } from "@eduai/ui";
import type { MCQChoice, QuestionType } from "@/types/question";

const markdownStyles = { loadKatexStyles: () => import("katex/dist/katex.min.css") };
const textClass =
  "min-w-0 break-words text-sm leading-7 text-foreground [&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1 [&_pre]:my-3 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_h1]:text-lg [&_h2]:text-base [&_h3]:text-sm [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_table]:block [&_table]:overflow-x-auto";

interface QuestionPreviewContentProps {
  questionType: QuestionType;
  questionText: string;
  choices: MCQChoice[];
  answer: string;
  selectAllThatApply?: boolean;
  correctAnswers?: string[];
}

/** Render stored Markdown directly: keep the source intact for editing and saving. */
export function QuestionPreviewContent({
  questionType,
  questionText,
  choices,
  answer,
  selectAllThatApply = false,
  correctAnswers = [],
}: QuestionPreviewContentProps) {
  return (
    <MarkdownStylesProvider value={markdownStyles}>
      <div className="min-w-0 space-y-4">
        <section aria-label="Question">
          {questionText.trim() ? (
            <Markdown className={textClass} isAnimating={false}>
              {questionText}
            </Markdown>
          ) : (
            <p className="text-sm text-muted-foreground">No question text</p>
          )}
        </section>
        {questionType === "MCQ" ? (
          <ul aria-label="Answer choices" className="flex flex-col gap-2">
            {choices
              .filter((choice) => choice.text.trim())
              .map((choice) => {
                const correct = selectAllThatApply
                  ? correctAnswers.includes(choice.letter)
                  : answer === choice.letter;
                return (
                  <li
                    key={choice.letter}
                    className={cn(
                      "flex items-start gap-3 rounded-md border p-3",
                      correct ? "border-green-500/60 bg-green-500/10" : "border-border",
                    )}
                  >
                    <span
                      className={cn(
                        "mt-1 flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                        correct ? "bg-green-600 text-white" : "bg-primary/15 text-foreground",
                      )}
                    >
                      {choice.letter}
                    </span>
                    <Markdown className={cn(textClass, "flex-1")} isAnimating={false}>
                      {choice.text}
                    </Markdown>
                    {correct && (
                      <span className="mt-2 shrink-0 text-xs font-semibold text-green-700 dark:text-green-400">
                        Correct
                      </span>
                    )}
                  </li>
                );
              })}
          </ul>
        ) : (
          answer.trim() && (
            <section aria-label="Model answer" className="rounded-md border bg-muted/40 p-4">
              <p className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Model answer
              </p>
              <Markdown className={textClass} isAnimating={false}>
                {answer}
              </Markdown>
            </section>
          )
        )}
      </div>
    </MarkdownStylesProvider>
  );
}
