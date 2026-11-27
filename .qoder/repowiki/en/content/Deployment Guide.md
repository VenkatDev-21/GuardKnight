# Deployment Guide

<cite>
**Referenced Files in This Document**   
- [DEPLOYMENT.md](file://DEPLOYMENT.md)
- [render.yaml](file://render.yaml)
- [Procfile](file://Procfile)
- [wsgi.py](file://wsgi.py)
- [app.py](file://app.py)
- [runtime_config.py](file://runtime_config.py)
- [requirements.txt](file://requirements.txt)
- [web/app.js](file://web/app.js)
- [web/api/scan.js](file://web/api/scan.js)
- [web/api/health.js](file://web/api/health.js)
- [web/vercel.json](file://web/vercel.json)
</cite>

## Update Summary
**Changes Made**   
- Updated FLASK_SECRET_KEY configuration section to reflect optional nature with automatic fallback
- Enhanced environment variable documentation to include new persistence behavior
- Added detailed explanation of secret key resolution logic and persistence mechanism
- Updated troubleshooting section with new error scenarios related to secret key persistence
- Revised deployment requirements to clarify when FLASK_SECRET_KEY is actually required

## Table of Contents
1. [Introduction](#introduction)
2. [Project Structure](#project-structure)
3. [Core Components](#core-components)
4. [Architecture Overview](#architecture-overview)
5. [Detailed Component Analysis](#detailed-component-analysis)
6. [Dependency Analysis](#dependency-analysis)
7. [Performance Considerations](#performance-considerations)
8. [Troubleshooting Guide](#troubleshooting-guide)
9. [Conclusion](#conclusion)
10. [Appendices](#appendices)

## Introduction
This guide explains how to deploy PhishGuard locally and in production using a dual-service architecture:
- Render hosts the heavy Flask application, including SQLite persistence, ML model loading, file scanning, email analysis, and the public API.
- Vercel serves the lightweight static frontend from `web/` and proxies scan requests through a server-side function so the backend domain never appears in browser traffic.

The recommended deployment order is GitHub → Render → Vercel because the Vercel functions depend on the Render URL, while Render depends only on the repository.

**Section sources**
- [DEPLOYMENT.md:3-12](file://DEPLOYMENT.md#L3-L12)

## Project Structure
PhishGuard separates backend logic, configuration, and deployment definitions from the static frontend:

| Area | Responsibility |
|---|---|
| Repository root | Flask application, security, scanning modules, WSGI entry point, Render blueprint, Procfile, Python dependencies, and environment-driven runtime configuration |
| `templates/` | Jinja HTML templates for the original Flask UI |
| `static/` | Static assets for the original Flask UI |
| `models/` | Machine learning model artifacts used by the URL classifier |
| `instance/uploads/` | Default upload directory when no external data directory is configured |
| `web/` | Vercel static site, client JavaScript, and Node-based API proxy functions |
| `tests/` | Unit and integration tests covering dashboard, email security, file scanning, and production hardening |

```mermaid
graph TB
subgraph "Render Backend"
A["Flask app<br/>app.py"]
B["WSGI entry<br/>wsgi.py"]
C["Runtime config<br/>runtime_config.py"]
D["SQLite database<br/>phishguard.db"]
E["Uploads directory<br/>PHISHGUARD_DATA_DIR/uploads"]
F[".session-key file<br/>Secret key persistence"]
end
subgraph "Vercel Frontend"
G["Static site<br/>web/index.html + web/app.js"]
H["API proxy function<br/>web/api/scan.js"]
I["Health proxy function<br/>web/api/health.js"]
end
J["Render blueprint<br/>render.yaml"]
K["Procfile<br/>Procfile"]
L["Vercel config<br/>web/vercel.json"]
G --> H
H --> A
I --> A
A --> D
A --> E
A --> F
B --> A
J --> A
K --> B
L --> G
C --> A
```

**Diagram sources**
- [app.py:68-96](file://app.py#L68-L96)
- [wsgi.py:1-13](file://wsgi.py#L1-L13)
- [runtime_config.py:90-154](file://runtime_config.py#L90-L154)
- [render.yaml:1-34](file://render.yaml#L1-L34)
- [Procfile:1-2](file://Procfile#L1-L2)
- [web/app.js:1-195](file://web/app.js#L1-L195)
- [web/api/scan.js:1-60](file://web/api/scan.js#L1-L60)
- [web/api/health.js:1-38](file://web/api/health.js#L1-L38)
- [web/vercel.json:1-46](file://web/vercel.json#L1-L46)

**Section sources**
- [DEPLOYMENT.md:3-12](file://DEPLOYMENT.md#L3-L12)
- [render.yaml:1-34](file://render.yaml#L1-L34)
- [web/vercel.json:1-46](file://web/vercel.json#L1-L46)

## Core Components
### Render Blueprint and Process Definition
Render deploys the Python service defined by `render.yaml`. The blueprint specifies:
- Web service type with Python runtime
- Build command installing Python dependencies
- Start command running Gunicorn against the stable WSGI target `wsgi:app`
- Health check path `/healthz`
- Environment variables including generated secret key, production flags, upload limits, rate limiting, and optional access controls

`Procfile` contains an equivalent process definition for platforms that read it directly. It binds Gunicorn to all interfaces and uses the same workers, threads, timeout, and WSGI target as the blueprint.

**Updated** Enhanced with standardized process management configuration for consistent deployment across platforms.

**Section sources**
- [render.yaml:1-34](file://render.yaml#L1-L34)
- [Procfile:1-2](file://Procfile#L1-L2)

### WSGI Entry Point
`wsgi.py` exists so the process manager imports one stable module instead of executing the Flask script directly. It imports the Flask application object from `app.py` and exposes it as the WSGI callable.

**Section sources**
- [wsgi.py:1-13](file://wsgi.py#L1-L13)

### Runtime Configuration
`runtime_config.py` centralizes environment-driven settings:
- Detects development versus production environments
- Loads `.env` for local development
- **Updated** Implements flexible secret key resolution with automatic fallback to persisted files
- Resolves `PHISHGUARD_DATA_DIR`, database path, upload directory, port, host, access code, allowed origins, and feature flags
- Enforces safe defaults for hosted deployments, such as smaller upload limits and stricter behavior

**Updated** Secret Key Resolution Logic:
- **Priority 1**: `FLASK_SECRET_KEY` environment variable (if ≥16 characters)
- **Priority 2**: Persisted `.session-key` file in data directory (production)
- **Priority 3**: Ephemeral key generation (development only)

**Section sources**
- [runtime_config.py:1-8](file://runtime_config.py#L1-L8)
- [runtime_config.py:90-154](file://runtime_config.py#L90-L154)
- [runtime_config.py:192-237](file://runtime_config.py#L192-L237)

### Flask Application
`app.py` defines the Flask application, routes, rate limiting, CSRF protection, SQLite schema initialization, URL classification, file scanning, email analysis, health endpoints, and API documentation. It reads configuration from `runtime_config.py` and applies security headers, session cookie policies, and request size limits.

Key deployment-relevant behaviors include:
- Database initialization at import time
- Health endpoint reporting database and model status
- Public API endpoint for URL scanning
- File upload queueing and background processing
- Rate limiting per route category
- Optional access code gate for sensitive pages

**Section sources**
- [app.py:68-110](file://app.py#L68-L110)
- [app.py:133-251](file://app.py#L133-L251)
- [app.py:511-554](file://app.py#L511-L554)
- [app.py:636-720](file://app.py#L636-L720)

### Vercel Static Frontend
The frontend lives under `web/`:
- `index.html` and `styles.css` are served as static files
- `app.js` fetches `/api/health`, resolves the backend URL, renders results, and posts scans to `/api/scan`
- `vercel.json` disables framework detection, configures clean URLs, sets function timeouts, and adds security and caching headers

**Section sources**
- [web/app.js:1-60](file://web/app.js#L1-L60)
- [web/app.js:161-195](file://web/app.js#L161-L195)
- [web/vercel.json:1-46](file://web/vercel.json#L1-L46)

### Vercel API Proxy Functions
`web/api/scan.js` is a server-side proxy that forwards URL scans to the Render backend without exposing its domain to the browser. It:
- Validates HTTP method and JSON body
- Reads `PHISHGUARD_APP_URL` from environment variables
- Proxies to `/api/v1/scan/url`
- Returns 503 when the environment variable is missing
- Returns 504 when the backend times out or cannot be reached

`web/api/health.js` provides a resilient demo health response. It returns 200 even when the backend is unavailable, allowing the frontend to render links and error messages gracefully.

**Section sources**
- [web/api/scan.js:1-60](file://web/api/scan.js#L1-L60)
- [web/api/health.js:1-38](file://web/api/health.js#L1-L38)

## Architecture Overview
PhishGuard's deployment architecture separates compute-heavy backend work from a lightweight frontend:

```mermaid
sequenceDiagram
participant Browser as "Browser"
participant VercelFrontend as "Vercel Static Site"
participant ScanFunction as "Vercel Function /api/scan"
participant RenderApp as "Render Flask App"
participant Database as "SQLite Database"
participant SecretFile as ".session-key File"
Browser->>VercelFrontend : Load index.html and app.js
VercelFrontend->>ScanFunction : GET /api/health
ScanFunction->>RenderApp : GET /api/v1/health
RenderApp->>Database : Check database status
RenderApp->>SecretFile : Read persistent secret key
RenderApp-->>ScanFunction : Health status
ScanFunction-->>VercelFrontend : Demo health response
VercelFrontend-->>Browser : Online status and backend link
Browser->>VercelFrontend : Submit URL scan form
VercelFrontend->>ScanFunction : POST /api/scan
ScanFunction->>RenderApp : POST /api/v1/scan/url
RenderApp->>Database : Save scan record
RenderApp-->>ScanFunction : Scan result
ScanFunction-->>VercelFrontend : Proxied result
VercelFrontend-->>Browser : Render verdict and features
```

**Diagram sources**
- [web/app.js:161-195](file://web/app.js#L161-L195)
- [web/api/scan.js:17-58](file://web/api/scan.js#L17-L58)
- [app.py:470-508](file://app.py#L470-L508)
- [app.py:511-554](file://app.py#L511-L554)
- [runtime_config.py:111-146](file://runtime_config.py#L111-L146)

## Detailed Component Analysis

### GitHub Repository Setup and Automated Triggers
**Updated** Comprehensive Git-based workflow instructions now included for proper repository initialization and automated deployment triggers.

Before pushing secrets:
- Ensure `.env` is ignored and `.env.example` contains no real keys.
- Generate a stable session key for production (optional - system will auto-generate).
- Rotate any accidentally committed API keys.

Repository setup steps:
1. Initialize Git with the `main` branch.
2. Stage files, inspect status, commit, add the remote, and push.
3. Create the GitHub repository first if needed.

Automated deployment triggers:
- Render has `autoDeploy: true` in the blueprint, so pushes to `main` rebuild the service.
- Vercel also watches the connected repository and redeployments can be triggered by environment changes.

**Section sources**
- [DEPLOYMENT.md:16-49](file://DEPLOYMENT.md#L16-L49)
- [render.yaml:7-14](file://render.yaml#L7-L14)

### Render Deployment Using the Blueprint
**Updated** Enhanced with detailed blueprint deployment process and manual configuration options.

Use the committed `render.yaml` blueprint to create the service automatically:
1. Connect your GitHub repository in the Render dashboard.
2. Select the PhishGuard repository and apply the blueprint.
3. Review the generated service and fill required values:
   - `PHISHGUARD_ACCESS_CODE` for protecting sensitive history
   - `PHISHGUARD_ALLOWED_ORIGINS` for restricting direct API access
4. Verify the health endpoint after deployment.

For manual creation, use the Python runtime, install requirements, start Gunicorn with the WSGI target, set `/healthz` as the health check, and configure the documented environment variables.

**Updated** Secret Key Configuration:
- `FLASK_SECRET_KEY` is now **optional** - the system will automatically generate and persist a secure key
- If you want explicit control over the secret key, provide it via environment variable
- Without `FLASK_SECRET_KEY`, the system creates `.session-key` file in `PHISHGUARD_DATA_DIR`

**Section sources**
- [DEPLOYMENT.md:51-115](file://DEPLOYMENT.md#L51-L115)
- [render.yaml:1-34](file://render.yaml#L1-L34)

### Vercel Static Site Deployment
**Updated** Enhanced with comprehensive environment variable configuration and CLI deployment options.

Deploy the frontend from the same repository:
1. Import the repository into Vercel.
2. Set the root directory to `web`.
3. Leave build, output, and install commands empty because the frontend is static plus Node functions.
4. Add `PHISHGUARD_APP_URL` pointing to the Render backend URL without a trailing slash.
5. Redeploy after changing environment variables.

The frontend calls `/api/scan`, which proxies to the Render backend. This avoids CORS complexity and keeps the backend domain hidden from the browser.

**Section sources**
- [DEPLOYMENT.md:117-160](file://DEPLOYMENT.md#L117-L160)
- [web/vercel.json:1-46](file://web/vercel.json#L1-L46)
- [web/app.js:44-60](file://web/app.js#L44-L60)
- [web/app.js:161-195](file://web/app.js#L161-L195)
- [web/api/scan.js:17-58](file://web/api/scan.js#L17-L58)

### Environment Variable Configuration
#### Required Render Variables
| Variable | Purpose | Required | Notes |
|---|---|---|---|
| `PYTHON_VERSION` | Controls the Python runtime version | No | Defaults to 3.13.7 in blueprint |
| `PHISHGUARD_ENV` | Sets production mode | No | Auto-detected from platform |
| `FLASK_SECRET_KEY` | Stable secret for sessions and CSRF | **Optional** | Auto-generated if omitted; must be ≥16 chars if provided |
| `PHISHGUARD_DATA_DIR` | Directory for SQLite, uploads, and secret key file | Recommended | Required for persistence |
| `PHISHGUARD_ACCESS_CODE` | Optional passcode for protected history | No | Strongly recommended for public instances |
| `PHISHGUARD_ALLOWED_ORIGINS` | Allowed origins for direct API access | No | Restricts cross-origin requests |
| `MAX_UPLOAD_BYTES` | Upload size limit | No | Defaults to 100 MiB in production |
| `FILE_SCAN_WORKERS` | Number of concurrent file scan threads | No | Defaults to 2 |
| `PHISHGUARD_RATE_LIMIT` | Enables or disables rate limiting | No | Defaults to enabled |

#### Required Vercel Variables
| Variable | Purpose | Required |
|---|---|---|
| `PHISHGUARD_APP_URL` | Backend URL used by the proxy functions | Yes |

**Updated** Secret Key Behavior:
- **With `FLASK_SECRET_KEY`**: Uses the provided key (must be ≥16 characters)
- **Without `FLASK_SECRET_KEY`**: Generates and persists key in `<data_dir>/.session-key`
- **Development**: Uses ephemeral key (not persisted)
- **Production**: Falls back to persisted key file if environment variable is missing

**Section sources**
- [DEPLOYMENT.md:81-94](file://DEPLOYMENT.md#L81-L94)
- [DEPLOYMENT.md:133-138](file://DEPLOYMENT.md#L133-L138)
- [runtime_config.py:90-154](file://runtime_config.py#L90-L154)
- [runtime_config.py:192-237](file://runtime_config.py#L192-L237)

### Production Security Considerations
#### Database Persistence
Free Render instances have an ephemeral filesystem. SQLite and uploaded files disappear on restart unless you:
- Accept per-session demo data
- Attach a Render disk and set `PHISHGUARD_DATA_DIR` to the mounted path
- Migrate to an external database (requires code changes)

The application creates the database, upload directories, and `.session-key` file under `PHISHGUARD_DATA_DIR`.

**Updated** Secret Key Persistence:
- The `.session-key` file is created with restrictive permissions (mode `0600`)
- Located alongside the database in `PHISHGUARD_DATA_DIR`
- Automatically generated on first run if not present
- Shared across all worker processes for session consistency

**Section sources**
- [DEPLOYMENT.md:102-115](file://DEPLOYMENT.md#L102-L115)
- [runtime_config.py:111-146](file://runtime_config.py#L111-L146)
- [runtime_config.py:192-237](file://runtime_config.py#L192-L237)
- [app.py:133-135](file://app.py#L133-L135)

#### SSL/TLS Configuration
Both Render and Vercel provide HTTPS termination at the platform edge. The application itself does not manage TLS certificates. For additional security:
- Use HTTPS-only domains
- Restrict `PHISHGUARD_ALLOWED_ORIGINS` to trusted Vercel domains
- Keep `SESSION_COOKIE_SECURE` enabled in production via runtime configuration

**Section sources**
- [runtime_config.py:192-237](file://runtime_config.py#L192-L237)
- [web/vercel.json:11-26](file://web/vercel.json#L11-L26)

#### Monitoring and Health Checks
Render uses `/healthz` as the service health probe. The application reports:
- Overall status
- Environment
- Database state
- Model load state
- Uptime

The public API also exposes `/api/v1/health` with capability and limit metadata. Vercel's `/api/health` function wraps this call and returns a friendly demo response.

**Section sources**
- [render.yaml:13](file://render.yaml#L13)
- [app.py:511-554](file://app.py#L511-L554)
- [web/api/health.js:18-36](file://web/api/health.js#L18-L36)

### Common Deployment Issues
**Updated** Enhanced troubleshooting section with platform-specific error resolution and comprehensive symptom mapping.

| Symptom | Cause | Fix |
|---|---|---|
| Build fails with missing Python module | Dependency not listed | Add it to `requirements.txt`, commit, and push |
| Boot error about `FLASK_SECRET_KEY` | Short or invalid key provided | Provide key ≥16 characters or omit to use auto-generation |
| Secret key persistence errors | Data directory not writable | Set `PHISHGUARD_DATA_DIR` to writable location |
| `/healthz` returns degraded or unhealthy | Database or model could not load | Check logs and verify `PHISHGUARD_DATA_DIR` |
| Vercel shows missing backend URL | `PHISHGUARD_APP_URL` not set | Add it in Vercel environment variables and redeploy |
| Vercel shows timeout warning | Render instance is asleep | Retry after the backend wakes |
| Session or CSRF errors across workers | Secret key changed between restarts | Keep `FLASK_SECRET_KEY` fixed or ensure persistent storage |
| Uploads rejected near platform limit | Platform request body cap | Lower `MAX_UPLOAD_BYTES` |
| History disappears after deploy | Ephemeral filesystem | Attach a disk and set `PHISHGUARD_DATA_DIR` |
| `.session-key` permission errors | Data directory not accessible | Ensure proper file permissions on data directory |

**Section sources**
- [DEPLOYMENT.md:185-197](file://DEPLOYMENT.md#L185-L197)
- [runtime_config.py:141-146](file://runtime_config.py#L141-L146)

### Scaling Considerations
**Updated** Enhanced with detailed memory optimization rationale and worker configuration guidance.

- **Workers and threads**: Gunicorn runs **one worker with four threads** by default. This configuration is specifically optimized for memory efficiency on Render's free tier instances (512 MB RAM). The single worker approach prevents pandas and scikit-learn libraries from being loaded multiple times, keeping memory usage well within the platform's limits while still handling concurrent I/O-bound requests through threading.
- **Memory optimization rationale**: The decision to use one worker instead of two is based on the fact that pandas and scikit-learn are imported per worker process. With two workers, each would consume significant memory for these ML libraries, potentially exceeding the 512 MB free tier limit. One worker maintains authoritative in-process rate limiting while threads handle concurrent requests efficiently.
- **File scan concurrency**: `FILE_SCAN_WORKERS` controls the thread pool for file analysis independently of Gunicorn workers.
- **Rate limiting**: Route-specific rules protect URL scanning, file uploads, email analysis, dashboard access, public API usage, and unlock attempts.
- **Cold starts**: Free Render instances may sleep after inactivity. The Vercel proxy surfaces a readable timeout message when the backend is slow to wake.
- **Storage scaling**: SQLite is simple but not ideal for high-concurrency multi-instance setups. Attach persistent storage or migrate to a managed database if needed.

**Section sources**
- [render.yaml:9-12](file://render.yaml#L9-L12)
- [Procfile:1](file://Procfile#L1)
- [app.py:98-110](file://app.py#L98-L110)
- [DEPLOYMENT.md:102-115](file://DEPLOYMENT.md#L102-L115)

### Maintenance Procedures
#### Rollback
- Render: Use the rollback option on the service page.
- Vercel: Promote a previous deployment from the Deployments view.
- Code rollback: Revert the last commit and push.

#### Post-Deployment Verification
Verify both services:
- Render health endpoint
- Root page status
- Public URL scan endpoint
- Vercel health endpoint
- Browser-based flows for URL scanning, security headers, access code gating, API docs, and file upload

**Updated** Secret Key Verification:
- Check that `.session-key` file exists in data directory (if using auto-generation)
- Verify sessions work consistently across restarts
- Confirm CSRF tokens remain valid

**Section sources**
- [DEPLOYMENT.md:198-205](file://DEPLOYMENT.md#L198-L205)
- [DEPLOYMENT.md:162-184](file://DEPLOYMENT.md#L162-L184)

## Dependency Analysis
The backend depends on Python packages for Flask, Gunicorn, machine learning, data processing, PDF handling, image processing, DNS resolution, and HTTP requests. The frontend depends on Vercel's static hosting and Node-based serverless functions.

```mermaid
graph LR
A["app.py"] --> B["runtime_config.py"]
A --> C["security.py"]
A --> D["feature_extraction.py"]
A --> E["email_security.py"]
A --> F["email_attachment_analysis.py"]
A --> G["file_analysis.py"]
A --> H["soc_dashboard.py"]
I["requirements.txt"] --> A
J["wsgi.py"] --> A
K["render.yaml"] --> I
L["Procfile"] --> J
M["web/app.js"] --> N["web/api/scan.js"]
M --> O["web/api/health.js"]
P["web/vercel.json"] --> M
```

**Diagram sources**
- [app.py:1-66](file://app.py#L1-L66)
- [runtime_config.py:1-21](file://runtime_config.py#L1-L21)
- [requirements.txt:1-35](file://requirements.txt#L1-L35)
- [wsgi.py:10-12](file://wsgi.py#L10-L12)
- [render.yaml:8-9](file://render.yaml#L8-L9)
- [Procfile:1](file://Procfile#L1)
- [web/app.js:1-60](file://web/app.js#L1-L60)
- [web/api/scan.js:1-60](file://web/api/scan.js#L1-L60)
- [web/api/health.js:1-38](file://web/api/health.js#L1-L38)
- [web/vercel.json:1-10](file://web/vercel.json#L1-L10)

**Section sources**
- [requirements.txt:1-35](file://requirements.txt#L1-L35)
- [app.py:1-66](file://app.py#L1-L66)
- [web/app.js:1-60](file://web/app.js#L1-L60)

## Performance Considerations
- Prefer keeping the backend behind a single Render instance during early production use to avoid shared-state issues with SQLite.
- Tune `FILE_SCAN_WORKERS` according to CPU availability and expected file-scan throughput.
- Monitor `/healthz` and `/api/v1/health` for database readiness and model availability.
- Use persistent storage for SQLite if history must survive restarts.
- Cache static frontend assets through Vercel's CDN; keep API responses uncacheable.
- Avoid large uploads beyond platform limits; adjust `MAX_UPLOAD_BYTES` conservatively.
- **Memory optimization**: The single Gunicorn worker configuration is essential for staying within Render's 512 MB free tier memory limits while maintaining acceptable performance through threaded I/O operations.

[No sources needed since this section provides general guidance]

## Troubleshooting Guide
**Updated** Enhanced with comprehensive verification steps and platform-specific diagnostic procedures.

Use the following checks before opening support issues:

1. Confirm the repository is pushed to GitHub.
2. Confirm Render built successfully and `/healthz` reports healthy status.
3. **Updated** Verify secret key configuration:
   - Check if `FLASK_SECRET_KEY` is set (optional)
   - Verify `.session-key` file exists in data directory (if auto-generated)
   - Ensure data directory is writable for key persistence
4. Confirm `PHISHGUARD_DATA_DIR` points to writable storage if persistence is required.
5. Confirm Vercel has `PHISHGUARD_APP_URL` set to the exact Render URL.
6. Test the Vercel `/api/health` endpoint to see whether the frontend can reach the backend.
7. Test the Vercel `/api/scan` endpoint to confirm proxy behavior.
8. Inspect Render logs for database, model, or upload errors.
9. Validate security headers on the Vercel frontend.
10. If rolling back, prefer platform rollbacks before reverting commits.

**Updated** Secret Key Troubleshooting:
- **Error**: "FLASK_SECRET_KEY is too short" → Provide key with ≥16 characters or omit entirely
- **Error**: "signing key could not be written" → Ensure `PHISHGUARD_DATA_DIR` is writable
- **Issue**: Sessions expire between restarts → Use persistent storage or set fixed `FLASK_SECRET_KEY`
- **Issue**: Multiple workers have different keys → Ensure single worker or persistent storage

**Section sources**
- [DEPLOYMENT.md:162-205](file://DEPLOYMENT.md#L162-L205)
- [web/api/scan.js:17-58](file://web/api/scan.js#L17-L58)
- [web/api/health.js:8-36](file://web/api/health.js#L8-L36)
- [app.py:511-554](file://app.py#L511-L554)
- [runtime_config.py:141-146](file://runtime_config.py#L141-L146)

## Conclusion
PhishGuard's deployment strategy intentionally separates responsibilities:
- Render runs the Flask application, handles authentication, scanning, database persistence, and the public API.
- Vercel serves a fast, secure static frontend and proxies sensitive backend calls through server-side functions.

**Updated** The enhanced secret key management system provides flexibility for different deployment scenarios:
- **Explicit control**: Set `FLASK_SECRET_KEY` for predictable, operator-managed secrets
- **Automatic operation**: Omit the variable for hands-off deployment with auto-generated keys
- **Persistence**: Keys are stored securely in the data directory for session consistency across restarts

This separation reduces cross-origin complexity, improves frontend performance, and keeps backend credentials out of the browser. With proper environment variables, persistent storage, and health monitoring, the system can operate reliably in production.

[No sources needed since this section summarizes without analyzing specific files]

## Appendices

### Step-by-Step Local Development
1. Install Python dependencies from `requirements.txt`.
2. Run the Flask application directly for development.
3. Use `.env` for local overrides; do not commit secrets.
4. Access the original Flask UI at the local development port.

**Updated** Local Development Secret Key Behavior:
- Development mode uses ephemeral keys (not persisted)
- Each restart generates a new random key
- Suitable for testing but sessions won't persist across restarts

**Section sources**
- [requirements.txt:1-35](file://requirements.txt#L1-L35)
- [runtime_config.py:1-21](file://runtime_config.py#L1-L21)
- [wsgi.py:1-8](file://wsgi.py#L1-L8)

### Environment Decision Logic
```mermaid
flowchart TD
Start(["Application Start"]) --> ReadEnv["Read environment variables"]
ReadEnv --> DetectEnv{"Production environment?"}
DetectEnv --> |Yes| Production["Set production defaults"]
DetectEnv --> |No| Development["Set development defaults"]
Production --> SecretCheck{"FLASK_SECRET_KEY present and ≥16 chars?"}
Development --> SecretCheck
SecretCheck --> |Yes| EnvKey["Use environment key"]
SecretCheck --> |No| DevMode{"Development mode?"}
DevMode --> |Yes| Ephemeral["Generate ephemeral key"]
DevMode --> |No| Persisted["Generate & persist key to .session-key"]
EnvKey --> SettingsReady["Create RuntimeSettings"]
Ephemeral --> SettingsReady
Persisted --> SettingsReady
SettingsReady --> End(["App Ready"])
```

**Diagram sources**
- [runtime_config.py:90-154](file://runtime_config.py#L90-L154)
- [runtime_config.py:192-237](file://runtime_config.py#L192-L237)

### Secret Key Resolution Flow
```mermaid
flowchart TD
A["Start Secret Key Resolution"] --> B{"FLASK_SECRET_KEY env var set?"}
B --> |Yes| C{"Length ≥ 16 characters?"}
B --> |No| D{"Development environment?"}
C --> |Yes| E["Return env key (source: 'environment')"]
C --> |No| F["Raise ConfigurationError: key too short"]
D --> |Yes| G["Generate ephemeral key (source: 'ephemeral')"]
D --> |No| H["Attempt to read .session-key file"]
H --> I{"File exists and valid?"}
I --> |Yes| J["Return persisted key (source: 'file')"]
I --> |No| K["Generate new key and write to .session-key"]
K --> L["Return new persisted key (source: 'file')"]
E --> M["Complete"]
G --> M
J --> M
L --> M
```

**Diagram sources**
- [runtime_config.py:90-154](file://runtime_config.py#L90-L154)
- [runtime_config.py:111-146](file://runtime_config.py#L111-L146)