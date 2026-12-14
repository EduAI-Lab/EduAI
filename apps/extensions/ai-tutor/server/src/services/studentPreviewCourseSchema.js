import { z } from "zod";

export const studentPreviewCourseSchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string().nullable(),
  description: z.string().nullable(),
  term: z.string().nullable(),
  year: z.number().nullable(),
});
