import { z } from "zod";
import { MAX_FIGURE_IMAGE_BYTES } from "@eduai/types";

// Base64 inflates 3 bytes to 4 chars; 64 covers the "data:image/webp;base64," prefix.
const MAX_FIGURE_DATA_URL_LENGTH = Math.ceil(MAX_FIGURE_IMAGE_BYTES / 3) * 4 + 64;
const FIGURE_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const DEFAULT_FIGURE_ALT = "Figure for this question";

// No SVG: it can carry script, and this renders straight into an <img>.
export const FigureSchema = z.object({
  dataUrl: z.string().max(MAX_FIGURE_DATA_URL_LENGTH).regex(FIGURE_DATA_URL),
  alt: z
    .string()
    .max(500)
    .optional()
    .transform((alt) => alt?.trim() || DEFAULT_FIGURE_ALT),
});

// On update, alt alone keeps the stored image (DTOs carry a URL, not the bytes).
export const FigureUpdateSchema = FigureSchema.extend({
  dataUrl: FigureSchema.shape.dataUrl.optional(),
});

export const MCQOptionsSchema = z
  .union([z.array(z.string()), z.object({ choices: z.array(z.string()) })])
  .transform((v) => (Array.isArray(v) ? v : v.choices));

export const CreateActivitySchema = z.object({
  title: z.string().optional().nullable(),
  question: z.string().min(1),
  type: z.enum(["MCQ", "SHORT_TEXT"]).default("MCQ"),
  options: MCQOptionsSchema.nullish().transform((v) => v ?? null),
  answer: z.any().optional(),
  hints: z.array(z.string()).default([]),
  figure: FigureSchema.nullish().transform((v) => v ?? null),
  instructionsMd: z.string().optional(),
  promptTemplateId: z.number().int().nullable().optional(),
  customPrompt: z.string().optional().nullable(),
  customPromptTitle: z.string().max(20).optional().nullable(),
  mainTopicId: z.string().min(1),
  secondaryTopicIds: z.array(z.string().min(1)).default([]),
  enableTeachMode: z.boolean().default(true),
  enableGuideMode: z.boolean().default(true),
  enableCustomMode: z.boolean().default(false),
});

export const UpdateActivitySchema = z.object({
  title: z.string().nullable().optional(),
  instructionsMd: z.string().optional(),
  question: z.string().min(1).optional(),
  type: z.enum(["MCQ", "SHORT_TEXT"]).optional(),
  options: MCQOptionsSchema.nullish()
    .transform((v) => v ?? null)
    .optional(),
  answer: z.any().optional(),
  hints: z.array(z.string()).optional(),
  figure: FigureUpdateSchema.nullable().optional(),
  promptTemplateId: z.number().int().nullable().optional(),
  customPrompt: z.string().optional().nullable(),
  customPromptTitle: z.string().max(20).optional().nullable(),
  mainTopicId: z.string().min(1).optional(),
  secondaryTopicIds: z.array(z.string().min(1)).optional(),
  enableTeachMode: z.boolean().optional(),
  enableGuideMode: z.boolean().optional(),
  enableCustomMode: z.boolean().optional(),
});

export const SubmitAnswerSchema = z.union([
  z.object({ answerOption: z.number().int().nonnegative() }).strict(),
  z.object({ answerText: z.string().trim().min(1).max(10_000) }).strict(),
]);

export default {
  MCQOptionsSchema,
  FigureSchema,
  FigureUpdateSchema,
  CreateActivitySchema,
  UpdateActivitySchema,
  SubmitAnswerSchema,
};
