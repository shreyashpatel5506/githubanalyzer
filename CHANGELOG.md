# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Fixed
- A completed PayPal payment now activates the plan, once, in every order of browser and webhook.
- Expired plans end, usage limits reset monthly and cannot be passed by parallel requests.
- Plan, limits and buttons change without a reload, also in other tabs.
- Switching accounts no longer leaves the previous account's plan or analysis on screen, and GitHub asks which account to use.
- Scan pages show errors and stop waiting. Clean repositories get no invented findings.
- AI features use models that are still available.
- See BUG_REPORT.md for all 35 fixes.

### Security
- The sign-in cookie is signed. Everyone has to sign in once after the release.
- Users can no longer write to plan, subscription or usage tables. The scan worker needs a token.

### Added
- PayPal webhook, `payments` table, payment recovery command, unit, API and browser tests, and guides.

### Changed
- Checkout says that it is a one-time payment. Prices are unchanged.

### Earlier
- Initial audit and repository hygiene improvements.


