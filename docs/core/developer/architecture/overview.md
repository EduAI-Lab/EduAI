# EduAI — Architecture guide

EduAI Core, AI Tutor, and Question Maker share a Turborepo monorepo and deploy as separate applications with separate databases. Core provides identity, course data, and shared AI services. The extensions serve their own workflows and read shared data through Core's HTTP API.

## Table of Contents

- [Core and the extensions](#1-simple-terms-core-vs-hosted)
- [Models and provider settings](#3-provider-config-two-different-paths)
- [Request flows](#5-end-to-end-flows-diagrams)
- [Where to look in the repository](#7-codebase-walkthrough-where-to-look)
- [Extension data and identity](#8-extension-data-flows)

## 1. Simple terms: Core vs. hosted

| Component | Responsibility |
| --- | --- |
| Core (`apps/core`) | React Router web application and API. Owns platform identity, course and enrollment records, Canvas credentials, and course materials. PostgreSQL stores application records and pgvector embeddings. |
| AI Tutor (`apps/extensions/ai-tutor`) | Learner and staff UI, Express API, and a local database for Tutor activities, content, and progress. |
| Question Maker (`apps/extensions/question-maker`) | Staff authoring UI, Express API, and a local database for assessments and question variants. |
| External and campus-hosted services | Canvas, cloud AI providers, and campus inference services. Core calls them through the relevant provider or integration client. |

```mermaid
flowchart LR
  Browser --> Core[Core application and API]
  Browser --> Extensions[AI Tutor and Question Maker]
  Extensions -->|Core HTTP API| Core
  Extensions --> ExtensionDB[(Separate extension databases)]
  Core --> CoreDB[(Core PostgreSQL and pgvector)]
  Core --> Models[Campus and cloud inference]
  Core --> Canvas[Canvas]
```

<a name="2-what-is-the-vercel-ai-sdk-here"></a>

## Vercel AI SDK

Core uses the AI SDK and provider adapters to request text generation and embeddings. The SDK runs inside the application. A provider adapter connects the SDK to a model API.

## 3. Provider config (two different paths)

<a name="a-chat--completion-models-providermodel"></a>

Core resolves chat and completion models through its provider registry. A request can specify a concrete model or use automatic routing. Selection, admission, and overflow depend on the requested model and deployment configuration. See [model routing](rag-ai/model-routing.md) and [vLLM request paths](rag-ai/vllm.md#request-path).

<a name="b-embeddings-for-rag-course-materials"></a>

Core resolves the embedding provider and model from deployment settings and, when present, course settings. Ingestion and retrieval must use compatible embeddings. See [embedding provider resolution](rag-ai/embeddings.md#provider-resolution).

## 4. Key cheat sheet

Use the [environment reference](../reference/environment.md) for server settings, the [model routing reference](rag-ai/model-routing.md) for model selection, and [extension contracts](../reference/extension-contracts.md#calling-core-apis) for calls between services.

## 5. End-to-end flows (diagrams)

### 5.1 Request lifecycle (browser)

A browser request reaches React Router. Core's route loader or action resolves identity and applies permission checks for the operation. Core returns a page, JSON, or a streaming response, depending on the route.

### 5.2 RAG material upload → vectors

Core extracts text from supported course materials, chunks it, and stores embeddings for course-scoped retrieval. See [material ingestion and lifecycle](rag-ai/embeddings.md#material-lifecycle-storage-failure-retry-delete-and-re-upload).

<a name="sec-53-chat-with-course-context"></a>

### 5.3 Chat with course context

In a learning-chat request, Core resolves the caller and course, selects a model, and uses course retrieval when enabled. The chat pipeline describes the conditions for injecting retrieved excerpts or making retrieval tools available. See [Chat and RAG pipeline](rag-ai/chat-rag-pipeline.md).

### 5.4 Extension calling Core

The browser sends its session cookie to the extension. The extension validates it with Core before applying its own route permissions. Subsequent calls use the credentials required by each Core endpoint. See [extension identity and API calls](../reference/extension-contracts.md).

### 5.5 Cross-origin mutation guard (CSRF)

Core's root middleware checks the origin of cookie-bearing mutations before the route handler runs. An extension making a server-side write with a user's cookie must also satisfy the origin guard. See [cookie-bearing writes](../reference/extension-contracts.md#cookie-bearing-writes).

<a name="6-chat--rag-pipeline-detailed"></a>

## 6. Chat & RAG pipeline

The [RAG and AI index](rag-ai/README.md) leads to the chat pipeline, embedding lifecycle and query retrieval, and model routing.

### cmps01 GPU inference host

See [vLLM deployment configuration](rag-ai/vllm.md) for the campus inference path and fleet settings.

## 7. Codebase walkthrough (where to look)

Start with [Core API discovery](../../../../apps/core/README.md#api-discovery) for the code map and [the root README](../../../../README.md) for the workspace layout.

### Routes worth memorizing

The [Core route map](../../../../apps/core/app/routes.ts) maps URLs to handlers. The [endpoint and tool inventory](../reference/agent-readiness.md) explains the available API families and their credentials.

### 7.1 Database (centralized schema)

The [Core Prisma schema](../../../../apps/core/prisma/schema.prisma) defines the platform records. The extensions use their own schemas for product-specific data and reference Core course IDs.

### 7.2 RBAC (role model & permissions)

See [platform roles and course access](../reference/extension-contracts.md#platform-roles-and-course-access) for the distinction between identity and course membership.

## 8. Extension data flows

<a name="course-data--anchor--live-read-through-1072"></a>

Extensions link their local course records to Core IDs and resolve Core-owned display data through Core. See [course read-through](../reference/extension-contracts.md#course-read-through).

<a name="service-key-pattern-eduai_api_key"></a>

See [calling Core APIs](../reference/extension-contracts.md#calling-core-apis) for user-scoped and service-level calls.

## 9. Extension auth pipeline

<a name="session-validation-pattern"></a>
<a name="login-redirect"></a>

See [sessions and sign-in](../reference/extension-contracts.md#sessions-and-sign-in) for session validation, redirect rules, and the response shape.

<a name="role-enforcement"></a>

See [platform roles and course access](../reference/extension-contracts.md#platform-roles-and-course-access) for authorization checks.

<a name="local-user-rows-question-maker-only"></a>

Question Maker's [caller map](../reference/question-maker-eduai-api.md#how-question-maker-calls-eduai) describes its identity bridge and Core API calls.

<a name="key-files"></a>

Use [extension onboarding](../how-to/extension-onboarding.md) to set up and verify an extension. Its reference implementations link to the middleware and clients.

## 10. Saving as PDF

Print this page to PDF in a browser that renders the diagram, or use a Markdown export tool.

## 11. One-page mental model

Core owns shared identity, course data, and retrieval. Extensions own their product workflows and use Core's APIs to work with shared records. Campus and cloud provider APIs run the models that Core calls.
