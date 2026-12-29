import ts from "typescript";

// Collect fields read directly or destructured from the request body. Unknown
// service-owned values remain unconstrained until explicitly overridden.
export function questionMakerBody(fragment) {
  const source = ts.createSourceFile(
    "route.js",
    fragment,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const names = new Set();
  function visit(node) {
    if (
      ts.isPropertyAccessExpression(node) &&
      /^req\.body\??$/.test(node.expression.getText(source))
    )
      names.add(node.name.text);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      /^req\.body(?:\s*\?\?\s*\{\})?$/.test(node.initializer.getText(source))
    ) {
      for (const e of node.name.elements)
        if (ts.isIdentifier(e.name)) names.add(e.propertyName?.getText(source) ?? e.name.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  const strings = new Set([
    "description",
    "content",
    "name",
    "type",
    "semester",
    "prompt",
    "message",
    "model",
    "courseCode",
    "providerName",
    "apiKey",
    "baseUrl",
    "title",
    "status",
    "answer",
    "questionText",
    "difficulty",
    "reasoningLevel",
    "primaryTopicId",
    "coreCourseId",
    "text",
    "questionType",
  ]);
  const integers = new Set([
    "courseId",
    "classId",
    "assessmentId",
    "questionId",
    "variantId",
    "sectionId",
    "orderNumber",
    "position",
    "numQuestions",
    "mcqRequiredChoiceCount",
    "bankId",
  ]);
  const booleans = new Set([
    "isAiGenerated",
    "isDraft",
    "isEnabled",
    "streaming",
    "testable",
    "selectAllThatApply",
    "shareWithExtensions",
  ]);
  const arrays = new Set([
    "topicIds",
    "secondaryTopicsId",
    "secondaryTopicIds",
    "choices",
    "correctAnswers",
    "questionIds",
    "variantIds",
    "messages",
    "questions",
    "orderedIds",
  ]);
  const properties = {};
  for (const name of names) {
    properties[name] = strings.has(name)
      ? { type: "string" }
      : integers.has(name)
        ? { type: ["integer", "string"] }
        : booleans.has(name)
          ? { type: "boolean" }
          : arrays.has(name)
            ? { type: "array", items: {} }
            : [
                  "apiKeys",
                  "blueprintConfig",
                  "questionOrder",
                  "difficultyDistribution",
                  "reasoningDistribution",
                ].includes(name)
              ? { type: "object", additionalProperties: true }
              : {};
  }
  return Object.keys(properties).length
    ? { type: "object", properties, additionalProperties: true }
    : null;
}
