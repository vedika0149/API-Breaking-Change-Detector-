<div align="center">

# API Break

**Know what your API change breaks before you ship it.**

A web-based tool that compares two versions of an OpenAPI specification, detects breaking changes, classifies their severity, and produces actionable reports.

[![Status](https://img.shields.io/badge/status-in%20development-orange)](#roadmap)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![OpenAPI](https://img.shields.io/badge/OpenAPI-2.0%20%7C%203.0%20%7C%203.1-6BA539)](https://spec.openapis.org/)
[![Python](https://img.shields.io/badge/python-3.12+-3776AB)](https://www.python.org/)
[![Next.js](https://img.shields.io/badge/next.js-14+-000000)](https://nextjs.org/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[Overview](#overview) · [Features](#features) · [Quick Start](#quick-start) · [Usage](#usage) · [Architecture](#architecture) · [Security](#security) · [Roadmap](#roadmap) · [Contributing](#contributing)

</div>

---

## Overview

Applications depend on APIs whose structure and behavior evolve over time. Renaming an endpoint, adding a required parameter, or changing a response field's type can silently break every client that relies on the previous version. Most teams discover these problems through manual review or after something fails in production.

**API Break** gives developers a systematic way to identify and understand those changes *before deployment*. Upload two versions of an OpenAPI specification and get:

- A clear verdict: **safe to deploy** or **breaking**
- Every change classified by **severity** (Critical, Major, Minor, Safe)
- For each change: **where** it is, **what** changed, **who** is affected, and **how** to fix it
- Exportable reports (Markdown, JSON, PDF) and shareable links

Think of it as **`git diff`, but API-aware**: it understands the *meaning* of a change, not just the text difference.

## Features

| | Feature | Description |
|---|---|---|
| 🔍 | **Semantic diffing** | Compares paths, operations, parameters, request bodies, response schemas, enums, required fields, and auth |
| ⚖️ | **Severity classification** | Rule engine tags every change as Critical, Major, Minor, or Safe with directional awareness (request vs. response) |
| 📄 | **Actionable reports** | Plain-language explanation, affected clients, and suggested migration for each change |
| 🔗 | **`$ref` resolution** | Resolves local references, including circular and nested schemas, with hard safety limits |
| 🧩 | **Composition support** | Handles `allOf`, `oneOf`, `anyOf`, and `discriminator` |
| 🧮 | **Version bump suggestion** | Recommends a semantic version bump (patch / minor / major) based on detected changes |
| 📤 | **Export & share** | Markdown, JSON, and PDF export; expiring, revocable share links |
| 🛡️ | **Secure by design** | Sandboxed workers, safe YAML parsing, SSRF protection, strict resource limits |
| ⚙️ | **CI/CD ready** | CLI and GitHub Action that fail a pull request on breaking changes |

## How It Works

```mermaid
flowchart LR
    A[Upload / URL<br/>two specs] --> B[Validate &<br/>safe parse]
    B --> C[Resolve $refs<br/>and normalize]
    C --> D[Diff engine]
    D --> E[Rule engine<br/>severity tagging]
    E --> F[Report generator]
    F --> G[Web UI · API ·<br/>Markdown · JSON · PDF]
```

1. **Input**: two spec files (YAML/JSON), pasted content, or a URL.
2. **Validate & parse**: strict size limits and safe loaders; no code is ever executed.
3. **Resolve & normalize**: `$ref`s are resolved, and both specs are converted into a comparable internal model.
4. **Diff**: the engine walks paths, operations, parameters, bodies, and responses to produce a change list.
5. **Classify**: each change is matched against the rule set and assigned a severity.
6. **Report**: results are grouped by endpoint with summary, impact, and suggested fixes.

## Severity Model

| Severity | Meaning | Examples |
|---|---|---|
| **Critical** | Existing clients will fail | Endpoint or method removed · response field removed · response type changed · path renamed |
| **Major** | Existing clients will likely fail | New required parameter · new required request field · enum value removed · optional → required |
| **Minor** | May affect some clients | Field deprecated · constraint tightened (`maxLength`, `pattern`) · description or example changes with semantic impact |
| **Safe** | Backward compatible | New endpoint · new optional parameter · new optional request field · new response field · documentation updates |

> **Direction matters.** For *requests*, becoming stricter breaks clients. For *responses*, removing or changing data breaks clients. Adding to a response is safe; adding a required field to a request is not.

## Quick Start

### Prerequisites

- [Docker](https://docs.docker.com/get-docker/) and Docker Compose v2
- Or, for local development: Node.js 20+, Python 3.12+, PostgreSQL 15+, Redis 7+

### Run with Docker

```bash
git clone https://github.com/vedika0149/API-Breaking-Change-Detector-.git
cd API-Breaking-Change-Detector-

cp .env.example .env        # review and fill in values
docker compose up --build
```

| Service | URL |
|---|---|
| Web app | http://localhost:3000 |
| API | http://localhost:8000 |
| API docs (Swagger UI) | http://localhost:8000/docs |

### Local development

```bash
# Backend
cd apps/api
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
alembic upgrade head
uvicorn app.main:app --reload --port 8000

# Worker (separate terminal)
cd apps/api
celery -A app.worker worker --loglevel=info

# Frontend (separate terminal)
cd apps/web
npm install
npm run dev
```

## Usage

### Web app

1. Open the app and choose **New comparison**.
2. Add the **base** (old) and **revision** (new) specs by upload, paste, or URL.
3. Click **Compare specs**.
4. Review the verdict, filter by severity or endpoint, and export or share the report.

Not ready with files? Use **Load sample specs** to try a demo comparison.

### REST API

```bash
# Create a comparison
curl -X POST http://localhost:8000/v1/comparisons \
  -H "Authorization: Bearer $API_BREAK_TOKEN" \
  -F "base=@payments-api-v2.3.0.yaml" \
  -F "revision=@payments-api-v3.0.0.yaml"

# Fetch the report
curl http://localhost:8000/v1/comparisons/{id}/report?format=json \
  -H "Authorization: Bearer $API_BREAK_TOKEN"
```

Example report excerpt:

```json
{
  "verdict": "breaking",
  "suggested_bump": "major",
  "summary": { "critical": 3, "major": 5, "minor": 4, "safe": 12 },
  "changes": [
    {
      "severity": "critical",
      "type": "response-property-type-changed",
      "location": "GET /v2/invoices/{id} → 200 → amount",
      "description": "Response field `amount` changed from integer to string.",
      "impact": "Clients parsing `amount` as a number will fail.",
      "suggestion": "Keep `amount` as an integer, add `amount_decimal` as a string, and deprecate `amount` for one version."
    }
  ]
}
```

Full interactive documentation is available at `/docs` when the API is running.

### CLI

```bash
npx apibreak diff old.yaml new.yaml --fail-on major
```

Exits with a non-zero status if any change at or above the given severity is found.

### GitHub Action

```yaml
name: API compatibility
on: [pull_request]

jobs:
  api-break:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: vedika0149/API-Breaking-Change-Detector-@main
        with:
          base: origin/main:openapi.yaml
          revision: openapi.yaml
          fail-on: major
```

## Configuration

All configuration is via environment variables. Copy `.env.example` to `.env` to get started.

| Variable | Description | Default |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string | none (required) |
| `REDIS_URL` | Redis connection string (queue and rate limiting) | none (required) |
| `STORAGE_BACKEND` | `s3` or `local` | `local` |
| `S3_BUCKET` / `S3_ENDPOINT` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` | Object storage credentials (private bucket) | none |
| `AUTH_PROVIDER` / `AUTH_SECRET` | Authentication provider settings | none (required) |
| `ALLOWED_ORIGINS` | Comma-separated CORS allow-list | `http://localhost:3000` |
| `MAX_UPLOAD_MB` | Maximum spec file size | `5` |
| `MAX_REF_DEPTH` | Maximum `$ref` resolution depth | `32` |
| `JOB_TIMEOUT_SECONDS` | Hard timeout for a comparison job | `30` |
| `FILE_RETENTION_HOURS` | Auto-deletion window for uploaded specs | `24` |
| `ENABLE_URL_IMPORT` | Allow fetching specs from URLs (SSRF-guarded) | `false` |
| `RATE_LIMIT_PER_HOUR` | Anonymous comparisons per hour per IP | `20` |

> **Never commit secrets.** `.env` is git-ignored. Use your platform's secret manager in production.

## Architecture

```mermaid
flowchart TB
    U[User / CI] --> CF[Cloudflare<br/>CDN · WAF · DDoS]
    CF --> WEB[Next.js frontend]
    CF --> API[FastAPI]
    API --> PG[(PostgreSQL)]
    API --> R[(Redis)]
    API --> S3[(Private object storage)]
    API -->|enqueue| Q[[Job queue]]
    Q --> W[Sandboxed worker<br/>no network · non-root · limits]
    W --> S3
    W --> PG
```

| Layer | Technology |
|---|---|
| Frontend | Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui, TanStack Query |
| Backend | Python, FastAPI, Pydantic |
| Workers | Celery (or ARQ) + Redis, isolated Docker containers |
| Database | PostgreSQL |
| Storage | S3-compatible (AWS S3 / Cloudflare R2), private buckets, signed URLs |
| Auth | Managed provider (Clerk / Auth0 / Supabase Auth) |
| Edge | Cloudflare (CDN, WAF, DDoS protection, Turnstile) |
| CI/CD | GitHub Actions |
| Observability | Sentry, structured logging, uptime monitoring |

### Project structure

```
.
├── apps/
│   ├── web/               # Next.js frontend
│   └── api/               # FastAPI backend and workers
│       ├── app/
│       │   ├── api/       # Route handlers
│       │   ├── core/      # Config, security, limits
│       │   ├── engine/    # Parser, normalizer, diff engine, rule engine
│       │   ├── reports/   # Report generation (MD / JSON / PDF)
│       │   └── worker.py  # Background job entrypoint
│       └── tests/
├── packages/
│   └── cli/               # `apibreak` CLI
├── fixtures/              # Spec pairs with expected diff output
├── docs/                  # Rule reference, architecture notes
├── docker-compose.yml
├── .env.example
├── SECURITY.md
└── README.md
```

## Security

Specs are **untrusted input**. API Break is designed around that assumption.

| Threat | Mitigation |
|---|---|
| YAML bombs / oversized files | Safe loaders only; file size, node count, and nesting-depth limits |
| Circular or deeply nested `$ref` | Resolution depth limit and cycle detection |
| SSRF via remote `$ref` or URL import | Remote refs disabled; URL import blocks private/link-local ranges, re-validates after redirects, enforces HTTPS, timeouts, and size caps |
| Code execution | Specs are treated strictly as data and are never evaluated |
| Resource exhaustion / ReDoS | Per-job timeouts, CPU and memory limits, regex patterns are never executed |
| XSS | Spec-derived text is rendered as plain text or sanitized; strict CSP |
| Worker compromise | Sandboxed containers: no network, read-only filesystem, non-root, resource limits |
| IDOR / data exposure | Ownership checks on every request, unguessable IDs, private storage, signed URLs |
| Abuse | Rate limiting, bot protection, auth on write endpoints |
| Data retention | Uploaded specs auto-deleted after the configured window (default 24h) |

Additional practices: HTTPS and HSTS everywhere, strict security headers, parameterized queries only, secrets in a secret manager, dependency and container scanning in CI, and least-privilege access.

> No system is perfectly secure. If you discover a vulnerability, please **do not open a public issue**. Follow the process in [SECURITY.md](SECURITY.md).

## Testing

```bash
# Backend unit and integration tests
cd apps/api && pytest

# Frontend tests
cd apps/web && npm test

# End-to-end tests
cd apps/web && npx playwright test
```

The `fixtures/` directory contains pairs of specs with expected diff results. Every rule in the engine should have at least one fixture. Results are cross-checked against [oasdiff](https://github.com/oasdiff/oasdiff) for correctness.

## Deployment

- **Frontend**: Vercel or Cloudflare Pages
- **Backend and workers**: Docker containers on Railway, Render, Fly.io, or AWS ECS/Fargate
- **Database / Redis / Storage**: managed services (Neon, Supabase, or RDS; Upstash; R2 or S3)
- Put **Cloudflare** in front of everything and keep the database on a private network or IP allow-list
- Run migrations on deploy (`alembic upgrade head`) and verify backups regularly

A production checklist is available in [`docs/production-checklist.md`](docs/production-checklist.md).

## Roadmap

- [x] Project scope and architecture
- [ ] Spec parser with safety limits (OpenAPI 3.0 / 3.1)
- [ ] Diff engine and core rule set (paths, parameters, bodies, responses)
- [ ] Composition support (`allOf` / `oneOf` / `anyOf`)
- [ ] REST API and background workers
- [ ] Web UI: upload, results report, spec diff view
- [ ] Authentication, history, and share links
- [ ] Markdown / JSON / PDF export
- [ ] CLI and GitHub Action
- [ ] Swagger 2.0 support
- [ ] Custom rule configuration
- [ ] AI-generated migration guides
- [ ] Version history and trend timeline

See the [open issues](https://github.com/vedika0149/API-Breaking-Change-Detector-/issues) for proposed features and known problems.

## Contributing

Contributions are welcome.

1. Fork the repository and create a branch: `git checkout -b feat/my-change`
2. Make your changes with tests (new rules need fixtures)
3. Run linting and tests locally
4. Commit using [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`)
5. Open a pull request describing what and why

Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) first.

## Acknowledgements

- [OpenAPI Initiative](https://www.openapis.org/) for the specification
- [oasdiff](https://github.com/oasdiff/oasdiff) for being the reference for breaking-change rules
- The open-source maintainers behind FastAPI, Next.js, and shadcn/ui

## License

Distributed under the MIT License. See [LICENSE](LICENSE) for details.

---

<div align="center">

**Built to catch the break before your users do.**

</div>
