import ts from "typescript";

// Infer literal response shapes only. Expressions whose types depend on service
// results remain unconstrained until a maintained schema is supplied.
function inferValue(node) {
  if (!node) return {};
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return { type: "string" };
  if (ts.isNumericLiteral(node)) return { type: "number" };
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
    return { type: "boolean" };
  if (node.kind === ts.SyntaxKind.NullKeyword) return { type: "null" };
  if (ts.isArrayLiteralExpression(node))
    return { type: "array", items: node.elements.length ? inferValue(node.elements[0]) : {} };
  if (ts.isObjectLiteralExpression(node)) {
    const properties = {};
    for (const p of node.properties) {
      if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) {
        properties[p.name.text] = inferValue(p.initializer);
      } else if (ts.isShorthandPropertyAssignment(p)) properties[p.name.text] = {};
    }
    return { type: "object", properties, additionalProperties: true };
  }
  return {};
}

export function literalResponses(fragment) {
  const source = ts.createSourceFile(
    "route.js",
    fragment,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const results = new Map();
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "json"
    ) {
      const receiver = node.expression.expression;
      let status = 200;
      let isResponse = ts.isIdentifier(receiver) && receiver.text === "res";
      if (
        ts.isCallExpression(receiver) &&
        ts.isPropertyAccessExpression(receiver.expression) &&
        receiver.expression.name.text === "status" &&
        receiver.expression.expression.getText(source) === "res"
      ) {
        isResponse = true;
        status = Number(receiver.arguments[0]?.getText(source)) || 0;
      }
      if (isResponse && status) {
        const schema = inferValue(node.arguments[0]);
        const list = results.get(status) ?? [];
        if (!list.some((x) => JSON.stringify(x) === JSON.stringify(schema))) list.push(schema);
        results.set(status, list);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return results;
}
