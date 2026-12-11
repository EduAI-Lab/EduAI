import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";
import { resolveChatReadAccess, getChatMessages } from "~/lib/chat-history/server";
import { applyStoredAssistVariant } from "~/lib/chat/assist-variant.server";
import { reviveStoredMessage, toLearnerTranscript } from "~/lib/chat/revive-message.server";
import {
  readerSeesMaterialFiles,
  loadVisibleLearnerMaterialTitles,
  loadVisibleLearnerTopicNames,
} from "~/lib/chat/learner-sources.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { withErrorResponse } from "~/lib/errors.server";

/**
 * GET /api/chats/:chatId/messages — full ordered transcript for restore /
 * read-only viewing. Gated by the same visibility contract as the metadata
 * route; `canEdit` is owner-only.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  return withErrorResponse(
    async () => {
      const session = await getRequestSession(request);
      if (!session?.user) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }

      const chatId = params.chatId;
      if (!chatId) {
        return new Response(JSON.stringify({ error: "Chat ID required" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }

      const access = await resolveChatReadAccess(
        { id: session.user.id, role: session.user.role },
        chatId,
      );

      if (!access) {
        // Missing chat OR not authorized — same 404, no existence leak.
        return new Response(JSON.stringify({ error: "Chat not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }

      const { chat, canEdit } = access;
      // #2002/#2304: a student sees only the topics and files the course shows them now.
      const [rows, seesFiles] = await Promise.all([
        getChatMessages(chatId),
        readerSeesMaterialFiles({ id: session.user.id, role: session.user.role }, access),
      ]);
      const revived = rows.map(reviveStoredMessage);
      const messages = seesFiles
        ? revived
        : toLearnerTranscript(
            revived,
            await loadVisibleLearnerTopicNames(chat.courseId),
            await loadVisibleLearnerMaterialTitles(chat.courseId),
          );

      return new Response(
        JSON.stringify({
          chat: {
            id: chat.id,
            title: chat.title,
            systemPrompt: chat.systemPrompt,
            adhdAssist: chat.adhdAssist,
            courseId: chat.courseId,
            courseCode: chat.course?.code ?? null,
            courseName: chat.course?.name ?? null,
            ownerId: chat.userId,
            ownerName: chat.user.name,
            updatedAt: chat.updatedAt,
          },
          messages,
          canEdit,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
    { request },
  );
}

const assistVariantBodySchema = z.object({ adhdAssist: z.boolean() });

type AssistVariantResponse = { error: string } | { applied: boolean };

const jsonResponse = (body: AssistVariantResponse, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * PATCH /api/chats/:chatId/messages — switch the latest reply to its stored
 * Assistive Mode variant (#2212). Owner-only; the text comes from the row.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  return withErrorResponse(
    async () => {
      if (request.method !== "PATCH") return jsonResponse({ error: "Method not allowed" }, 405);

      const session = await getRequestSession(request);
      if (!session?.user) return jsonResponse({ error: "Unauthorized" }, 401);

      const chatId = params.chatId;
      if (!chatId) return jsonResponse({ error: "Chat ID required" }, 400);

      const parsed = assistVariantBodySchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return jsonResponse({ error: "adhdAssist must be a boolean" }, 400);

      const access = await resolveChatReadAccess(
        { id: session.user.id, role: session.user.role },
        chatId,
      );
      // Readers who can't edit get the same 404 as a missing chat.
      if (!access?.canEdit) return jsonResponse({ error: "Chat not found" }, 404);

      const applied = await applyStoredAssistVariant({
        chatId,
        adhdAssist: parsed.data.adhdAssist,
      });
      return jsonResponse({ applied }, 200);
    },
    { request },
  );
}
