import * as activity from "../../apps/extensions/ai-tutor/shared/schemas/activity.js";
import * as guidance from "../../apps/extensions/ai-tutor/shared/schemas/aiGuidance.js";
import * as mutations from "../../apps/extensions/ai-tutor/shared/schemas/mutations.js";
import * as provider from "../../apps/extensions/ai-tutor/shared/schemas/aiProviderKey.js";

const schemas = { ...activity, ...guidance, ...mutations, ...provider };

// The shared schemas use Zod 3, including input transforms. Describe the input
// side so transformed output types do not change the documented wire format.
function inputSchema(schema) {
  const d = schema?._def;
  if (!d) return {};
  switch (d.typeName) {
    case "ZodOptional":
    case "ZodDefault":
      return inputSchema(d.innerType);
    case "ZodNullable":
      return { anyOf: [inputSchema(d.innerType), { type: "null" }] };
    case "ZodEffects":
      return inputSchema(d.schema);
    case "ZodString": {
      const out = { type: "string" };
      for (const c of d.checks ?? []) {
        if (c.kind === "min") out.minLength = c.value;
        if (c.kind === "max") out.maxLength = c.value;
        if (c.kind === "regex") out.pattern = c.regex.source;
      }
      return out;
    }
    case "ZodNumber": {
      const out = { type: "number" };
      for (const c of d.checks ?? []) {
        if (c.kind === "int") out.type = "integer";
        if (c.kind === "min") out.minimum = c.value;
        if (c.kind === "max") out.maximum = c.value;
      }
      return out;
    }
    case "ZodBoolean":
      return { type: "boolean" };
    case "ZodEnum":
      return { type: "string", enum: d.values };
    case "ZodLiteral":
      return { const: d.value };
    case "ZodArray":
      return Object.assign(
        { type: "array", items: inputSchema(d.type) },
        d.minLength && { minItems: d.minLength.value },
      );
    case "ZodRecord":
      return { type: "object", additionalProperties: inputSchema(d.valueType) };
    case "ZodUnion":
      return { anyOf: d.options.map(inputSchema) };
    case "ZodObject": {
      const properties = {};
      const required = [];
      for (const [key, value] of Object.entries(d.shape())) {
        properties[key] = inputSchema(value);
        if (!value.isOptional()) required.push(key);
      }
      const result = { type: "object", properties };
      if (required.length) result.required = required;
      return result;
    }
    default:
      return {};
  }
}

/** Return a wire schema for a Tutor handler's shared validator, if present. */
export function tutorRequestSchema(fragment) {
  const match = fragment.match(/\b([A-Z]\w*Schema)\.(?:safeParse|parse)\(/);
  return match && schemas[match[1]]?._def ? inputSchema(schemas[match[1]]) : null;
}
