# ClarityCode — AI-powered Repository Analyzer

ClarityCode analyzes GitHub repositories to surface code smells, dependency risks, security issues, and architectural hotspots using static analysis and multiple AI models (Groq, OpenAI, Gemini).
wiki:-https://deepwiki.com/shreyashpatel5506/githubanalyzer/2-authentication-and-session-management
## 🚀 Working Features
- **Repository Scanning Engine**: Analyzes code architecture, languages, and dependencies via GitHub API.
- **Billing Meters (Local)**: Tracking logic exists to decrement available usage tokens (repo scans, PR creations, deep scans).
- **Multi-AI Routing**: Capable of cascading through Groq, OpenAI, and Gemini for fallback completions.
- **Payments**: PayPal subscription activation is fully supported.

## 🛠 Tech Stack
- **Frontend / Framework**: Next.js (App Router), React, Tailwind CSS 4
- **Backend / DB**: Supabase PostgreSQL + Edge Functions
- **AI Core**: Groq SDK, Google Generative AI (Gemini), OpenAI
- **Billing**: PayPal

## ⚙️ Setup Instructions

### 1. Install Dependencies
```bash
npm install
```

### 2. Environment Variables (.env.local)
Copy `.env.example` to `.env.local` and fill in the values. Every variable is explained there.
PayPal needs a webhook: see [PAYPAL_SETUP_GUIDE.md](PAYPAL_SETUP_GUIDE.md).

Optional site settings: `NEXT_PUBLIC_GTM_ID`, `NEXT_PUBLIC_GOOGLE_VERIFICATION`, `NEXT_PUBLIC_GOOGLE_ADSENSE_CLIENT`.

Apply the SQL files as described in [DATABASE_MIGRATION_GUIDE.md](DATABASE_MIGRATION_GUIDE.md).

### 3. Run Locally
```bash
npm run dev
```

### 4. Tests
```bash
npm test          # unit, payment and database tests
npm run test:e2e  # browser tests, uses your installed Chrome
```
Both use a local test database and a fake PayPal. They need no keys and never charge anyone.

## Security & Secrets
- This repository contains committed environment variables and API keys. Treat this as a secret leak: rotate all exposed keys and remove them from the repo history (use git-filter-repo or BFG).
- Use `.env.local` for development and provider secrets for production.

## Contributing
See `CONTRIBUTING.md` for contribution guidelines and `SECURITY.md` for vulnerability reporting.

## License
MIT — see `LICENSE` for details.

## Changelog
See `CHANGELOG.md` for release notes and versioning guidance.
