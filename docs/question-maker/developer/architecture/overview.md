# Question Maker - Architecture Documentation

Question Maker is the staff assessment and question-authoring application in the EduAI workspace. It uses Core for identity, course records, Canvas access, and AI completion.

## Application architecture (current)

| Layer | Responsibility |
| --- | --- |
| [React and Vite SPA](../../../../apps/extensions/question-maker/app/frontend/src/App.tsx) | Renders course, question, and assessment screens. React Router handles browser navigation. The [API client](../../../../apps/extensions/question-maker/app/frontend/src/services/api.ts) sends requests to the Question Maker backend with cookies. |
| [Express API](../../../../apps/extensions/question-maker/app/backend/src/app.js) | Handles app requests and calls Core when the operation needs shared data or AI. It installs the origin guard and request parsers before registering route modules. The health and readiness endpoints are separate from the authenticated application flows. |
| [Prisma and PostgreSQL](../../../../apps/extensions/question-maker/app/backend/prisma/schema.prisma) | Store Question Maker's own records, including assessments, variants, mappings, and local course and user references. Course display fields are read through from Core. |

### Request flow

1. The staff member signs into Core. The browser carries the Core session cookie to Question Maker.
2. The SPA loads session and course state from the Question Maker API. Protected handlers use [authentication middleware](../../../../apps/extensions/question-maker/app/backend/src/middleware/auth.js), which asks Core to validate the cookie. Question Maker uses the resulting Core identity for permission checks and for its local user relation.
3. On protected course operations, [course access middleware](../../../../apps/extensions/question-maker/app/backend/src/middleware/courseAccess.js) resolves access using Core course, enrollment, and authorized-unit data. The server applies the relevant access rank. The UI uses access information to show the permitted actions.
4. The handler uses Prisma for local state and calls the relevant Core API for shared data. A user-scoped course list forwards the session, while privileged roster reads support the server's access checks. Course anchors link through `coreCourseId`. Older local course rows can lack that link.

The workspace loads after the frontend confirms the session through `/api/auth/me`. If that request or a matching session failure triggers the API client’s sign-in handler, the browser returns to Core sign-in with the current Question Maker page as its return URL.

### Platform boundaries

- **Identity and courses.** Core owns shared identity, role, enrollment, and course data. See [Core sessions and sign-in](../../../core/developer/reference/extension-contracts.md#sessions-and-sign-in), [course access](../../../core/developer/reference/extension-contracts.md#platform-roles-and-course-access), and [course read-through](../../../core/developer/reference/extension-contracts.md#course-read-through).
- **Canvas.** Core stores the Canvas connection and makes Canvas requests. Question Maker applies its course guards, forwards the caller's session, and stores its own mapping records. See [Core Canvas credentials](../../../core/developer/reference/extension-contracts.md#canvas-credentials).
- **AI and retrieval.** Question Maker requests stateless generation and extraction through Core completion. Core owns course material indexing and retrieval. See [Core retrieval and completion](../../../core/developer/reference/extension-contracts.md#retrieval-and-completion) and the [Question Maker caller map](../../../core/developer/reference/question-maker-eduai-api.md).
- **Deployment.** Use the [platform deployment guide](../../../core/developer/how-to/deployment.md) for the shared production and s378 procedures. See [Question Maker Compose](../how-to/deployment/README.md) for that separate deployment mechanism.

Use the [codebase summary](integration-summary.md) to find route and UI entry points for specific workflows.

## Historical Docker and proxy topology

The sections and diagrams below describe an earlier Docker Compose deployment. Their host paths, ports, authentication, and operational examples reflect that setup. Use the current runtime and deployment links above when working on today's application.

## System Architecture Overview

```
Internet → Apache (Reverse Proxy) → Docker Containers
                                    ├── Frontend (Nginx + React)
                                    ├── Backend (Node.js API)
                                    └── Database (PostgreSQL)
```

## Component Details

### 1. Apache Reverse Proxy
**Role**: Entry point, SSL termination, request routing
**Configuration**: `/etc/httpd/conf.d/question-maker.conf`
**Ports**: 80 (HTTP), 443 (HTTPS)

**Routing Logic:**
- `/api/*` → Backend container (port 8000)
- `/*` → Frontend container (port 3005)

### 2. Frontend Container
**Base Image**: nginx:alpine
**Build Process**: Multi-stage Docker build
**Port**: 3005 (external) → 80 (internal)
**Technology Stack**: React + Vite + Nginx

**Build Stages:**
1. **Builder Stage**: Node.js 18 Alpine
   - Installs dependencies
   - Builds React app with Vite
   - Outputs static files to `/app/dist`

2. **Production Stage**: nginx:alpine
   - Copies built files from `/app/dist` to `/usr/share/nginx/html`
   - Serves static files via Nginx
   - Handles React Router with `try_files`
   - Includes API proxy configuration (fallback, not used in production)

### 3. Backend Container
**Base Image**: node:18-alpine
**Port**: 8000
**Technology Stack**: Node.js + Express.js
**Database**: PostgreSQL (separate container)

**Features:**
- RESTful API endpoints
- Authentication middleware
- Database connection pooling
- Health check endpoint

### 4. Database Container
**Base Image**: postgres:15-alpine
**Port**: 5432 (internal only; no host binding in production Compose)
**Database**: eduquery
**User**: postgres

**Features:**
- Persistent data storage
- Health checks
- Initialization scripts support

## Network Architecture

### Docker Network
**Name**: eduquery-network
**Type**: Bridge network
**Purpose**: Container-to-container communication

### Port Mapping
```
Host Port → Container Port → Service
3005     → 80            → Frontend (Nginx)
8000     → 8000          → Backend (Node.js)
—        → 5432          → Database (PostgreSQL; internal-only)
```

### Internal Communication
```
Browser → Apache → Frontend: http://localhost:3005/*
Browser → Apache → Backend: http://localhost:8000/api/*
Frontend Container → Backend Container: http://backend:8000 (via Docker network, fallback only)
Backend Container → Database Container: postgres:5432 (via Docker network)
```

**Note**: In production, API requests from the browser go through Apache proxy. The frontend container's Nginx also has API proxying configured, but it's not used since Apache handles routing.

## Data Flow

### 1. User Request Flow
```
User Browser
    ↓ HTTPS Request
Apache Reverse Proxy
    ↓ Route Decision
    ├── /api/* → Backend Container
    └── /* → Frontend Container
```

### 2. API Request Flow
```
User Browser
    ↓ HTTPS Request (POST /api/auth/login)
Apache Reverse Proxy
    ↓ HTTP Request (routes /api/* to backend)
Backend Container
    ↓ SQL Query
PostgreSQL Container
    ↓ User Data
Backend Container
    ↓ JSON Response (JWT Token)
Apache Reverse Proxy
    ↓ HTTPS Response
User Browser
    ↓ Stores token in localStorage
```

### 3. Static Asset Flow
```
Frontend Container (Nginx)
    ↓ Static File
Apache
    ↓ HTTPS Response
User Browser
```

## Security Architecture

### 1. Network Isolation
- **Docker Network**: Isolates containers from host
- **Port Mapping**: Only necessary ports exposed
- **Internal Communication**: Containers communicate via Docker network

### 2. Authentication Flow

Question Maker has no login form and issues no token. The browser already holds a Core session
cookie (set when the user signed into EduAI Core); every QM request forwards that cookie and Core
is the sole authority on whether it's valid.

```
Browser (has Core session cookie)
    ↓ Any QM request, cookie attached
Backend (middleware/auth.js: requireAuth)
    ↓ POST {cookie} → Core: /api/sessions/validate
Core
    ↓ { user } or 401/403/429
Backend
    ↓ upsert local User FK row (services/authService.js), attach req.user
Route handler
    ↓ per-course access from Core enrollment (middleware/courseAccess.js)
    ↓ JSON response
Browser
```

A 401 from an `/api/*` route redirects the browser to Core's login with a `redirect` back to this
extension (`app/frontend/src/services/api.ts` axios interceptor); non-API routes never see this app
without a valid cookie because `QmAppGate` (`src/components/auth/QmAppGate.tsx`) blocks rendering
until `/auth/me` succeeds.

### 3. CORS Handling
- **Problem**: Cross-origin requests blocked
- **Solution**: Apache proxy eliminates CORS
- **Result**: All requests appear same-origin

## Deployment Architecture

### 1. Build Process
```
Source Code
    ↓ Git Clone
Server
    ↓ Docker Build
    ├── Frontend Image (Nginx + React)
    └── Backend Image (Node.js)
    ↓ Docker Compose Up
Running Containers
```

### 2. Configuration Management
```
Environment Variables
    ↓ .env file
Docker Compose
    ↓ Container Environment
Application Containers
```

### 3. Data Persistence
```
PostgreSQL Data
    ↓ Docker Volume
Host Filesystem
    ↓ Persistent Storage
Container Restart
    ↓ Data Preserved
```

## Performance Considerations

### 1. Frontend Optimization
- **Static Assets**: Served by Nginx with caching headers
- **Build Optimization**: Vite production build
- **Asset Compression**: Gzip enabled in Nginx
- **CDN Ready**: Static assets can be moved to CDN

### 2. Backend Optimization
- **Connection Pooling**: Database connections reused
- **Health Checks**: Container health monitoring
- **Restart Policy**: Automatic container restart
- **Resource Limits**: Can be added to containers

### 3. Database Optimization
- **Persistent Storage**: Data survives container restarts
- **Health Checks**: Database availability monitoring
- **Connection Limits**: PostgreSQL connection management

## Monitoring and Logging

### 1. Container Logs
```bash
# View logs
docker compose logs frontend
docker compose logs backend
docker compose logs postgres

# Follow logs
docker compose logs -f frontend
```

### 2. Apache Logs
```bash
# Error logs
sudo tail -f /var/log/httpd/error_log

# Access logs
sudo tail -f /var/log/httpd/access_log
```

### 3. Health Monitoring
```bash
# Container status
docker compose ps

# Health checks
curl -f http://localhost:3005/
curl -f http://localhost:8000/
curl -f http://questionmaker.ok.ubc.ca/api/
```

## Scalability Considerations

### 1. Horizontal Scaling
- **Frontend**: Multiple Nginx containers behind load balancer
- **Backend**: Multiple API containers with shared database
- **Database**: Read replicas for read-heavy workloads

### 2. Vertical Scaling
- **Resource Limits**: CPU and memory limits per container
- **Database Tuning**: PostgreSQL configuration optimization
- **Caching**: Redis for session storage and caching

### 3. Load Balancing
- **Apache**: Can be replaced with dedicated load balancer
- **Docker Swarm**: Container orchestration
- **Kubernetes**: Full container orchestration platform

## Backup and Recovery

### 1. Database Backup
```bash
# Create backup
docker exec eduquery-postgres pg_dump -U postgres eduquery > backup.sql

# Restore backup
docker exec -i eduquery-postgres psql -U postgres eduquery < backup.sql
```

### 2. Configuration Backup
```bash
# Backup Docker Compose files
cp docker-compose.yml docker-compose.yml.backup
cp .env .env.backup

# Backup Apache configuration
sudo cp /etc/httpd/conf.d/question-maker.conf question-maker.conf.backup
```

### 3. Disaster Recovery
1. **Container Recovery**: `docker compose up -d`
2. **Data Recovery**: Restore from database backup
3. **Configuration Recovery**: Restore configuration files

## Technology Stack Summary

### Frontend
- **Framework**: React 19
- **Build Tool**: Vite
- **Web Server**: Nginx (production static build)
- **Styling**: Tailwind CSS + `@eduai/ui` (the shared cross-app design system)
- **Routing**: React Router 7, course-centric (`/courses/:courseId/...`)

### Backend
- **Runtime**: Node.js 18+ (ESM)
- **Framework**: Express
- **ORM**: Prisma (`app/backend/prisma/schema.prisma`)
- **Database**: PostgreSQL
- **Authentication**: None issued locally — Core session cookie, validated per-request against Core
- **API**: RESTful, JSON envelopes (`{ success, data, ... }` or the paginated `{ success, data, total, page, pageSize }` shape, #1044)

### Infrastructure
- **Containerization**: Docker + Docker Compose
- **Reverse Proxy**: Apache HTTP Server
- **Operating System**: Linux (UBC Server)
- **Domain**: questionmaker.ok.ubc.ca

## Architecture Diagram

```mermaid
graph TB
    %% External Layer
    User[👤 User Browser]
    Internet[🌐 Internet]
    
    %% Apache Reverse Proxy
    Apache[🔀 Apache Reverse Proxy<br/>Port 80/443<br/>SSL Termination]
    
    %% Docker Network
    subgraph Docker["🐳 Docker Network (eduquery-network)"]
        %% Frontend Container
        Frontend[📱 Frontend Container<br/>Nginx + React<br/>Port 3005→80]
        
        %% Backend Container
        Backend[⚙️ Backend Container<br/>Node.js + Express<br/>Port 8000]
        
        %% Database Container
        Database[(🗄️ PostgreSQL Database<br/>Internal port 5432; no host binding<br/>Database: eduquery)]
    end
    
    %% Request Flow
    User --> Internet
    Internet --> Apache
    
    %% Apache Routing
    Apache -->|"/api/* → Backend"| Backend
    Apache -->|"/* → Frontend"| Frontend
    
    %% Internal Communication
    Backend -->|"SQL Queries<br/>postgres:5432"| Database
    
    %% Data Flow Labels
    User -.->|"HTTPS Request"| Apache
    Apache -.->|"HTTP Response"| User
    
    %% Styling
    classDef external fill:#e1f5fe,stroke:#01579b,stroke-width:2px
    classDef proxy fill:#fff3e0,stroke:#e65100,stroke-width:2px
    classDef frontend fill:#e8f5e8,stroke:#2e7d32,stroke-width:2px
    classDef backend fill:#f3e5f5,stroke:#7b1fa2,stroke-width:2px
    classDef database fill:#fff8e1,stroke:#f57f17,stroke-width:2px
    
    class User,Internet external
    class Apache proxy
    class Frontend frontend
    class Backend backend
    class Database database
```

## Request Flow Diagram

```mermaid
sequenceDiagram
    participant U as User Browser
    participant A as Apache Proxy
    participant F as Frontend Container
    participant B as Backend Container
    participant D as PostgreSQL
    
    %% Page Load
    U->>A: HTTPS Request (GET /)
    A->>F: HTTP Request (GET /)
    F->>A: HTML/JS Response
    A->>U: HTTPS Response
    
    %% API Call (from browser JavaScript) — the browser already holds a
    %% Core session cookie; there is no login POST to this application.
    U->>A: HTTPS Request (GET /api/questions)
    Note over U: Cookie: Core session<br/>(withCredentials, no bearer token)
    A->>B: HTTP Request (GET /api/questions)
    participant C as EduAI Core
    B->>C: POST /api/sessions/validate (cookie forwarded)
    C->>B: { user } or 401/403/429
    B->>D: SQL Query (SELECT questions via Prisma)
    D->>B: Questions Data
    B->>A: JSON Response ({ success, data, ... })
    A->>U: HTTPS Response
```

---

**Deployment**: Production (Apache reverse proxy + Docker Compose, per [README.md](../how-to/deployment/README.md))
