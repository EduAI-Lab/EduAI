# EduAI

Question Maker's Express backend calls EduAI Core for account identity, course and topic data, question banks, Canvas access, and AI completion. The [Core extension contracts](extension-contracts.md) explain shared credentials and authorization. Use this page to trace the calls from Question Maker to Core.

## How Question Maker calls EduAI

The [Core API client](../../../../apps/extensions/question-maker/app/backend/src/services/coreApiService.js) uses `CORE_URL`. The [AI client](../../../../apps/extensions/question-maker/app/backend/src/services/eduaiService.js) uses `EDUAI_API_URL` for completion and its companion calls. See the [Question Maker configuration](../../../../apps/extensions/question-maker/app/backend/src/config/settings.js) and [Core route map](../../../../apps/core/app/routes.ts) for the concrete settings and route modules.

| Question Maker caller | Core API | Purpose and caller scope |
| --- | --- | --- |
| [Session middleware](../../../../apps/extensions/question-maker/app/backend/src/middleware/auth.js) and [auth routes](../../../../apps/extensions/question-maker/app/backend/src/routes/auth.js) | `POST /api/sessions/validate`, `GET /api/me`, `POST /api/auth/sign-out` | Validate the cookie with the service key, read the caller's profile, and forward sign-out to Core. The [local user service](../../../../apps/extensions/question-maker/app/backend/src/services/authService.js) maintains a local record linked to Core identity for Question Maker relations. |
| [Course routes](../../../../apps/extensions/question-maker/app/backend/src/routes/course.js), [course list service](../../../../apps/extensions/question-maker/app/backend/src/services/courseListService.js), and [course access middleware](../../../../apps/extensions/question-maker/app/backend/src/middleware/courseAccess.js) | `GET /api/courses`, `GET /api/courses/:id`, `GET /api/courses/:id/enrollments` | Resolve Core course metadata and check access to linked courses. The user course picker uses the session path for its catalog. Privileged roster reads support server-side course access checks. |
| [Topic routes](../../../../apps/extensions/question-maker/app/backend/src/routes/topics.js) and [Core question wiring](../../../../apps/extensions/question-maker/app/backend/src/services/coreWiringService.js) | `GET /api/courses/:id/topics`, `POST /api/courses/:id/topics`, `POST /api/questions`, `PATCH /api/questions/:id` | Read and sync Core topics and publish question variants. Question creation forwards the caller's session for authorship and authorization. The service key on that request satisfies Core's origin guard. |
| [Reconciliation job](../../../../apps/extensions/question-maker/app/backend/src/jobs/reconcile.js) | `GET /api/questions/:id` | Check Core records linked from local variants. |
| [Bug report routes](../../../../apps/extensions/question-maker/app/backend/src/routes/bug-reports.js) | `/api/bug-reports` and `/api/admin/bug-reports/*` | Submit reports and proxy administrator triage operations to Core. |
| [Question bank service](../../../../apps/extensions/question-maker/app/backend/src/services/questionBankService.js) | `/api/courses/:courseId/banks` and its bank and question subpaths | Manage Core-backed banks, including the external-question records used for Canvas imports. |
| [Canvas routes](../../../../apps/extensions/question-maker/app/backend/src/routes/canvas.js) | `/api/canvas/*` | Use the caller's Core Canvas connection to list Canvas data, import quizzes or banks, and export quizzes. The proxy forwards the session cookie and adds the service key on writes for the origin guard. See the [Core Canvas guide](../how-to/canvas-api-integration-guide.md). |
| [AI routes](../../../../apps/extensions/question-maker/app/backend/src/routes/eduai.js) and [question routes](../../../../apps/extensions/question-maker/app/backend/src/routes/questions.js) | `POST /api/completion` | Request stateless chat, question generation, extraction, or a provider-key test. The AI client sends messages, model and prompt settings, and Question Maker routing context. It sends the configured service key and, when available, the session cookie so Core can resolve the caller and their saved provider settings. |
| [AI routes](../../../../apps/extensions/question-maker/app/backend/src/routes/eduai.js) | `GET /api/ai-models?page=1&pageSize=200`, `GET /api/ai-status`, `GET /api/ai-status/history?hours=72` | Load the picker catalog and the caller's AI status. The catalog client tries the cookie first when present. Core requires an admin session on that path, and Question Maker can try key-based credentials. Question Maker uses its fallback catalog when the upstream result is empty or fails for a reason other than authorization. A final `401` or `403` is returned to the caller. Status calls use the session. |
| [AI routes](../../../../apps/extensions/question-maker/app/backend/src/routes/eduai.js) | `GET/POST/DELETE /api/user-provider-settings` | Read or change the caller's provider settings through Question Maker's `/api/eduai/provider-settings` proxy. Core stores the settings. |

Course vectors stay in Core. Question Maker sends completion requests through Core's API. See [Question Maker developer onboarding](../../../question-maker/developer/onboarding.md) for local route and service entry points.

---

<a name="cores-general-api-background-may-not-reflect-the-current-deployment-exactly"></a>

## Historical Core API examples

These examples predate the monorepo integration. The setup commands, endpoint paths, credentials, and payloads describe the earlier Core project. Use the [current caller map](#how-question-maker-calls-eduai) and linked handlers when changing Question Maker.


## Table of Contents

- [Features](#features)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Configuration](#configuration)
- [Usage](#usage)
- [API Documentation](#api-documentation)
- [Contributing](#contributing)

## Features

- **Multi-Provider AI Support**: Switch between Ollama (local), Google Gemini, and OpenAI with a single configuration change
- **Retrieval-Augmented Generation**: Ground responses in course materials with source citations to minimize hallucinations
- **Tool Calling**: Enhanced information retrieval through integrated RAG tools
- **Real-time Streaming**: Server-sent events for responsive chat experiences
- **Course Isolation**: Separate vector indexes and metadata per course for optimal relevance
- **Simple Integration**: Clean REST API endpoints for easy integration
- **Vector Storage**: PGVector-powered embeddings on PostgreSQL for efficient similarity search
- **Role-based Access**: Support for students, professors, and administrators

## Prerequisites

- Node.js 18+
- PostgreSQL with PGVector extension
- Docker (optional, for containerized database)

## Installation

### Local Development Setup

1. **Clone the repository**
   ```bash
   git clone https://github.com/mostafama/EduAICoreLearning.git
   cd EduAICoreLearning
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Database Setup**
   - Ensure PostgreSQL is running with PGVector extension enabled
   - Copy environment configuration:
     ```bash
     cp .env.example .env
     ```

4. **Database Migration**
   ```bash
   npm run db:migrate
   ```

5. **Seed Database**
   ```bash
   npm run db:seed
   ```

6. **Start Development Server**
   ```bash
   npm run dev
   ```

## Configuration

Configure the following environment variables in your `.env` file:

```env
NODE_ENV="development"

DATABASE_URL="postgresql://USER:PASSWORD@HOST:PORT/DATABASE?schema=public"

# Better Auth Config
BETTER_AUTH_SECRET="" # REQUIRED: Generate a strong random secret (e.g., `openssl rand -base64 32`)
BETTER_AUTH_URL="http://localhost:5173" # Base URL of your app

GOOGLE_GENERATIVE_AI_API_KEY="" # For Embeddings
OLLAMA_BASE_URL="http://localhost:11434/"
FIRECRAWL_API_KEY="" # Required for Firecrawl web search tool. If not set, web search is unavailable.
```

## Usage

### Web Interface

1. Navigate to the application in your browser
2. Create an account (default role: student)
3. Sign in to access the dashboard
4. Upload course materials or select existing courses
5. Start chatting with course-aware AI assistance

### Programmatic Access

Core API routes authenticate via **session cookie** (user-context calls) or **`Authorization: Bearer <EDUAI_API_KEY>`** service key (server-to-server calls). The legacy `x-api-key` Better Auth API-key plugin has been removed (#158). Extensions should use `getEduAiCookieForRequest` for user-context calls and the `EDUAI_API_KEY` service key for server-to-server calls such as course and topic management.

## API Documentation

Note on authentication: User-facing routes require a valid session cookie. Server-to-server calls from extensions use `Authorization: Bearer <EDUAI_API_KEY>`. See `apps/core/app/lib/auth/guards.server.ts` (`requireServiceKey`) for the service-key implementation.

### Chat Endpoint

Send chat messages with course context for grounded responses.

#### Request

**Endpoint**: `POST /api/chat`

**Headers**:
- `Content-Type: application/json`
- `Cookie: YOUR_SESSION_COOKIE` (auth via session cookie)

**Body Parameters**:
- `messages` (array): Chat message history
- `model` (string): AI model identifier
- `apiKeys` (object): Provider-specific API keys
- `courseCode` (string): Target course identifier
- `streaming` (boolean): Enable response streaming

#### Examples

##### Windows (PowerShell)
```powershell
curl -X POST "https://eduai.ok.ubc.ca/api/chat" `
  -H "Content-Type: application/json" `
  -H "Cookie: YOUR_SESSION_COOKIE" `
  -d ‘{
    "messages": [
      {
        "role": "user",
        "content": "What are the key concepts?"
      }
    ],
    "model": "google:gemini-2.5-flash",
    "apiKeys": {
      "google": {
        "apiKey": "YOUR_GOOGLE_API_KEY",
        "isEnabled": true
      }
    },
    "courseCode": "DATA 301",
    "streaming": false
  }’
```

##### Linux/macOS (Bash)
```bash
curl -X POST "https://eduai.ok.ubc.ca/api/chat" \
  -H "Content-Type: application/json" \
  -H "Cookie: YOUR_SESSION_COOKIE" \
  -d ‘{
    "messages": [
      {
        "role": "user",
        "content": "What are the key concepts?"
      }
    ],
    "model": "google:gemini-2.5-flash",
    "apiKeys": {
      "google": {
        "apiKey": "YOUR_GOOGLE_API_KEY",
        "isEnabled": true
      }
    },
    "courseCode": "DATA 301",
    "streaming": false
  }’
```

##### Ollama Example (Linux/macOS)
```bash
curl -X POST "https://eduai.ok.ubc.ca/api/chat" \
  -H "Content-Type: application/json" \
  -H "Cookie: YOUR_SESSION_COOKIE" \
  -d ‘{
    "messages": [
      {
        "role": "user",
        "content": "What are the key concepts?"
      }
    ],
    "model": "ollama:gpt-oss:120b",
    "apiKeys": {
      "ollama": {
        "isEnabled": true
      }
    },
    "courseCode": "DATA 301",
    "streaming": true
  }’
```

#### Chat History & Message Persistence

- The backend now stores every chat turn in the `chat_messages` table. Clients only need to send the newest user message plus the `chatId`; the API reconstructs context from the database and trims to the most recent 20 messages for inference.
- **Chat IDs**: The `chatId` is strictly server-generated (CUID). Clients should not attempt to generate their own chat IDs.
- **Message IDs**: Clients **SHOULD** generate a UUID v4 for every message (`message.id`) before sending it. This enables optimistic UI updates and allows the server to deduplicate retries safely.
- If a client references a `chatId` that no longer exists for that user, the API returns `410 Gone` with `{ "chatDeleted": true }`. Callers should drop the stale ID and start a new chat.

### AI Models Endpoint

Retrieve the catalog of configured AI models.

#### Request

**Endpoint**: `GET /api/ai-models`

**Headers**:
- `Content-Type: application/json`
- `Authorization: Bearer <EDUAI_API_KEY>` (service key; admin session cookie also accepted)

#### Response

Returns an array of AI model objects, each including its associated provider metadata (`provider.name`, `providerId`, etc.).

#### Examples

##### Get AI Models (Windows - PowerShell)
```powershell
curl -X GET "https://eduai.ok.ubc.ca/api/ai-models" `
  -H "Content-Type: application/json" `
  -H "Authorization: Bearer YOUR_EDUAI_API_KEY"
```

##### Get AI Models (Linux/macOS)
```bash
curl -X GET "https://eduai.ok.ubc.ca/api/ai-models" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_EDUAI_API_KEY"
```

### Course Topics Endpoint

Manage topics for a specific course. Admin role required for creating and deleting topics.

#### Request

**Endpoints**: 
- `GET /api/courses/:courseId/topics` - List all topics
- `POST /api/courses/:courseId/topics` - Create a topic (admin only)
- `DELETE /api/courses/:courseId/topics` - Delete a topic (admin only)

**Headers**:
- `Content-Type: application/json`
- `Authorization: Bearer <EDUAI_API_KEY>` (service key)

**URL Parameters**:
- `courseId` (string): Course identifier

**Body Parameters** (POST):
- `name` (string): Topic name

**Body Parameters** (DELETE):
- `topicId` (string, optional): Topic identifier
- `name` (string, optional): Topic name
- *Note: Either `topicId` or `name` must be provided*

#### Examples

##### Get Course Topics (Windows - PowerShell)
```powershell
curl -X GET "https://eduai.ok.ubc.ca/api/courses/COURSE_ID/topics" `
  -H "Content-Type: application/json" `
  -H "Authorization: Bearer YOUR_EDUAI_API_KEY"
```

##### Get Course Topics (Linux/macOS)
```bash
curl -X GET "https://eduai.ok.ubc.ca/api/courses/COURSE_ID/topics" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_EDUAI_API_KEY"
```

##### Create Course Topic (Windows - PowerShell)
```powershell
curl -X POST "https://eduai.ok.ubc.ca/api/courses/COURSE_ID/topics" `
  -H "Content-Type: application/json" `
  -H "Authorization: Bearer YOUR_EDUAI_API_KEY" `
  -d '{
    "name": "Introduction to Machine Learning"
  }'
```

##### Create Course Topic (Linux/macOS)
```bash
curl -X POST "https://eduai.ok.ubc.ca/api/courses/COURSE_ID/topics" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_EDUAI_API_KEY" \
  -d '{
    "name": "Introduction to Machine Learning"
  }'
```

##### Delete Course Topic (Windows - PowerShell)
```powershell
curl -X DELETE "https://eduai.ok.ubc.ca/api/courses/COURSE_ID/topics" `
  -H "Content-Type: application/json" `
  -H "Authorization: Bearer YOUR_EDUAI_API_KEY" `
  -d '{
    "topicId": "TOPIC_ID"
  }'
```

##### Delete Course Topic (Linux/macOS)
```bash
curl -X DELETE "https://eduai.ok.ubc.ca/api/courses/COURSE_ID/topics" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_EDUAI_API_KEY" \
  -d '{
    "topicId": "TOPIC_ID"
  }'
```

## Contributing

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/your-feature-name`
3. Make your changes
4. Submit a pull request
