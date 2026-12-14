import { prisma } from "../config/database.js";
import { mapActivity } from "../utils/mappers.js";
import { isFigureDataUrl, parseFigureDataUrl } from "../utils/figureDataUrl.js";

const pageSize = 30;
const orderBy = [{ position: "asc" }, { id: "asc" }];

export async function loadStudentPreview(course, { moduleId, lessonId, figureId, page }) {
  const coreOfferingId = course.id;
  const offering = await prisma.courseOffering.findUnique({ where: { coreOfferingId } });
  if (!offering) return { status: 404 };
  const window = { orderBy, take: pageSize + 1, skip: (page - 1) * pageSize };
  let module = null;
  let lesson = null;
  let rows;
  if (moduleId !== undefined) {
    module = await prisma.module.findFirst({
      where: { id: moduleId, courseOfferingId: offering.id, isPublished: true },
      select: { id: true, title: true, description: true },
    });
    if (!module) return { status: 404 };
  }
  if (lessonId !== undefined) {
    lesson = await prisma.lesson.findFirst({
      where: { id: lessonId, moduleId, isPublished: true, module: { isPublished: true } },
      select: { id: true, title: true, contentMd: true },
    });
    if (!lesson) return { status: 404 };
    const activityScope = {
      lessonId,
      lesson: {
        isPublished: true,
        moduleId,
        module: { courseOfferingId: offering.id, isPublished: true },
      },
    };
    if (figureId !== undefined) {
      const activity = await prisma.activity.findFirst({
        where: { ...activityScope, id: figureId },
        select: { config: true },
      });
      const figure = parseFigureDataUrl(activity?.config?.figure?.dataUrl);
      return figure ? { status: 200, figure } : { status: 404 };
    }
    const activities = await prisma.activity.findMany({
      where: activityScope,
      select: { id: true, title: true, instructionsMd: true, config: true },
      ...window,
    });
    rows = activities.map((activity) => {
      const { id, title, instructionsMd, question, options, hints } = mapActivity(activity);
      const figure = activity.config?.figure;
      return {
        id,
        title,
        instructionsMd,
        question,
        options,
        hints,
        figure: isFigureDataUrl(figure?.dataUrl)
          ? {
              alt: typeof figure.alt === "string" ? figure.alt : "",
              url: `/api/student-preview/${encodeURIComponent(coreOfferingId)}?moduleId=${moduleId}&lessonId=${lessonId}&figureId=${id}`,
            }
          : null,
      };
    });
  } else if (module) {
    rows = await prisma.lesson.findMany({
      where: { moduleId, isPublished: true, module: { isPublished: true } },
      select: { id: true, title: true },
      ...window,
    });
  } else {
    rows = await prisma.module.findMany({
      where: { courseOfferingId: offering.id, isPublished: true },
      select: { id: true, title: true, description: true },
      ...window,
    });
  }
  const [topics, modulesTotal] = module
    ? [[], 0]
    : await Promise.all([
        prisma.topic.findMany({
          where: { courseOfferingId: offering.id, learnerVisible: true },
          select: { name: true },
          orderBy: { name: "asc" },
          take: 100,
        }),
        prisma.module.count({ where: { courseOfferingId: offering.id, isPublished: true } }),
      ]);
  return {
    status: 200,
    data: {
      course: {
        id: offering.id,
        coreOfferingId,
        title: course.name ?? null,
        code: course.code,
        description: course.description,
        term: course.term,
        year: course.year,
        isPublished: true,
      },
      topics: topics.map(({ name }) => name),
      modulesTotal,
      module,
      lesson,
      rows: rows.slice(0, pageSize),
      page,
      hasNextPage: rows.length > pageSize,
    },
  };
}
