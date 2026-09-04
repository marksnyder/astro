# Agent Workflow Context

## Stack Overview
- Backend: FastAPI (`src/api.py`), launched via `python -m src.main serve`.
- Frontend: React + Vite (`web/`), dev server proxies `/api` to `http://localhost:8000`.
- Packaging: Docker image built from `deploy/Dockerfile`.

## Common Local Commands
- Python env: `python -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt`
- Frontend deps: `cd web && npm ci`
- Backend dev server: `python -m src.main serve --reload --port 8000`
- Frontend dev server: `cd web && npm run dev`
- Frontend production build: `cd web && npm run build`

## Run/Debug in VS Code
- `.vscode/launch.json` includes backend profiles plus `Frontend (Vite dev server)`.
- Use the `Full Stack (FastAPI + Vite)` compound launch for the standard managed-app dev flow.

## CI/CD Notes
- Container publish workflow: `.github/workflows/docker-publish.yml`.
- Primary Dockerfile: `deploy/Dockerfile`.
- Keep Docker Hub publishing behavior intact; GHCR and AppStack operational registry publishing run in parallel.
- AppStack operational registry target: `appstack.tailce22f9.ts.net:5000/marksnyder/astro`.
- AppStack GitHub secrets: `APPSTACK_REGISTRY_USERNAME`, `APPSTACK_REGISTRY_PASSWORD`.

## Change Guidance
- Preserve existing application behavior and API routes.
- Prefer minimal, targeted edits over broad refactors.
- When touching docs, update root `README.md` first.
