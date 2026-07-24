# GDPR Compliance Posture & Sub-Processor List

**Status: internal engineering documentation, not reviewed legal copy.** This document exists to give an
honest, code-verified account of what data LectureAI actually collects, where it goes, and what technical
capability already exists to support GDPR data-subject rights — so that a real Privacy Policy (tracked
separately as a Critical/Legal task in `production_tasks.md`, and requiring actual legal counsel review
before publication) can be written against ground truth instead of guesswork. Nothing in this document
should be presented to end users as the Privacy Policy itself, and it should be re-verified against the
code any time a model in `server/src/models/` changes.

## 1. Data controller

LectureAI (the operator of this application) is the data controller for account and usage data described
below, and a data processor for the lecture content users upload (processed solely to generate that user's
own study package — never used to train models, shared between users, or repurposed).

## 2. Categories of personal data collected, and legal basis

| Data | Where (model) | Legal basis |
|---|---|---|
| Name, email, password hash | `User` | Contract performance (account creation is the service) |
| OAuth-linked account (provider, provider account id, email, avatar URL) | `User.connectedAccounts` | Consent (user-initiated linking) |
| Session metadata: IP, user agent, parsed device/browser/OS, session timestamps | `User.refreshTokens` | Legitimate interest (account security — powers the Sessions UI's revoke-a-device feature) |
| Uploaded lecture content and AI-generated study packages | `StudyPackage` | Contract performance (this is the product) |
| Quiz/flashcard study activity | `QuizAttempt`, `FlashcardReview`, `DailyActivity` | Contract performance (progress tracking is a product feature) |
| Billing identifiers (Stripe customer/subscription IDs, plan, invoice records) | `User`, `Invoice` | Contract performance / legal obligation (invoicing) — LectureAI never stores card numbers; Stripe is the processor of record for payment instruments |
| Support/contact messages | `SupportTicket`, `ContactMessage` | Consent (user-initiated) / contract performance for existing customers |
| AI call metadata (token counts, cost, model, kind) | `AiUsage` | Legitimate interest (cost control, quota enforcement, abuse detection) — does not store the AI request/response content itself |
| Error/exception details | `ErrorLog` | Legitimate interest (operating and debugging the service) |
| Admin action audit trail | `AdminActionLog` | Legal obligation / legitimate interest (accountability for privileged actions taken on a user's account) |

## 3. Data retention

| Data | Current retention | Notes |
|---|---|---|
| Active `User` account | Indefinite while active | Standard for an ongoing service relationship |
| `User` after deletion request | 30-day soft-delete window, then hard-purged hourly by `purgeExpiredDeletions()` (`server/src/services/auth/deletion.js`) | Grace period exists so an accidental/regretted deletion is recoverable; the account is fully unusable during this window |
| `StudyPackage` + its `QuizAttempt`/`FlashcardReview`/`AiUsage` records | Deleted immediately on package deletion (cascade-delete, `routes/packages.js`) | No orphaned child records survive a package's deletion |
| `ErrorLog` | **90 days**, auto-expired via a MongoDB TTL index on `createdAt` | No real long-term value past a debugging window |
| `AiUsage` (for packages that still exist) | **Unbounded today** — deliberate, not an oversight: it has real long-term analytics/cost-history value, so the plan is periodic archival rather than deletion, not a TTL. **Blocked**: archival needs object storage, which doesn't exist in this app yet (the same underlying gap as ADR-0002, just not avatar-specific) | Tracked as an open item in `production_tasks.md`'s Database category |
| `ProcessedWebhookEvent` (Stripe idempotency records) | 30-day TTL index | Auto-expires; not personal data itself, only a Stripe event ID |
| `DailyActivity` (streaks) | Indefinite while the account is active; deleted with the account | Small per-user-per-day documents; no independent retention concern beyond the account's own |
| `SupportTicket`, `ContactMessage` | Indefinite | Legitimate business need to retain a support history; **not currently deleted alongside account deletion** — flagged here as a real gap, not yet a resolved policy: a deleted account's past support tickets currently outlive the account. Worth an explicit decision (anonymize vs. delete vs. retain) rather than the current default-indefinite non-decision |
| `AdminActionLog` | Indefinite | Legal/accountability audit trail — deliberately not time-limited, matches how audit logs are conventionally treated |
| `Invoice` | Indefinite | Mirrors Stripe records; typically also has its own tax/accounting-driven retention requirement independent of this app's own policy (jurisdiction-dependent, not decided here) |
| Refresh token sessions (`User.refreshTokens`) | 30 days ("remember me") / 1 day (default) TTL per session, capped at 10 concurrent, oldest evicted | Already covered above under session metadata, repeated here for completeness of this table specifically |

**Honest gap surfaced by writing this table, not previously tracked**: `SupportTicket`/`ContactMessage` records are not covered by the account-deletion cascade at all — a user who deletes their account today still has their support history retained indefinitely under that user's now-deleted identity. This wasn't part of the original scope of any existing task in `production_tasks.md`; flagging it here as newly discovered rather than silently leaving it out of a document specifically about retention.
| Refresh token sessions | 30 days ("remember me") or 1 day (default), capped at 10 concurrent, oldest evicted | |

**Honest gap**: `ErrorLog` and `AiUsage` having no retention limit is a real, disclosed gap, not
resolved by this document — the fix is tracked as engineering work, not a documentation change.

## 4. Sub-processors

| Sub-processor | Purpose | Data shared |
|---|---|---|
| **Stripe** | Payment processing, subscription billing | Name, email, payment instrument (Stripe never shares full card numbers back to LectureAI) |
| **OpenRouter** | AI provider abstraction for study package generation (`server/src/ai/provider/openrouter.js`) — routes to an underlying model provider on OpenRouter's side, which is not currently pinned/documented at the LectureAI level | Uploaded lecture content and generated study package text, transiently, for the duration of each generation call |
| **Resend** | Transactional email (verification, password reset, billing notifications) | Name, email, and the specific transactional content of each email |
| **MongoDB** (Atlas, assumed — confirm actual hosting arrangement before publishing) | Primary datastore for every model in this table | Everything in this table |
| **Hosting/infrastructure provider** | Not yet decided — no deployment target exists in this repo (see root `CLAUDE.md`'s maturity note) | N/A until a provider is chosen |

**Open item**: OpenRouter's own downstream model provider (which model, which region) should be confirmed
and pinned before this list is published, since it affects the international-transfer answer in section 6.

## 5. Data subject rights — what's already implemented vs. still manual

| Right | Status |
|---|---|
| Right to access / portability | **Implemented** — `GET /api/auth/export-data` returns profile data and study-package metadata as a downloadable JSON file |
| Right to erasure | **Implemented** — self-serve account deletion with a 30-day grace period, then automatic hard purge |
| Right to rectification | **Implemented** for profile fields (name, email — via the Settings page); no separate process exists for correcting AI-generated content, since that content is inherent to the product itself, not stored personal data about the requester |
| Right to restrict processing | **Not implemented** — no mechanism to pause processing short of deleting the account |
| Right to object | **Not implemented** — no separate objection workflow; account deletion is the current path |
| Right to lodge a complaint with a supervisory authority | N/A (informational — belongs in the published Privacy Policy, not here) |

## 6. International data transfers

Not yet confirmed. MongoDB Atlas region, Resend's processing region, and OpenRouter's downstream model
provider/region all need to be pinned down before this section can make an accurate claim about
adequacy decisions or Standard Contractual Clauses. Left as an explicit open item rather than guessed at.

## 7. What this document is not

This is not the published Privacy Policy, not a Data Processing Agreement, and not legal advice. It exists
so that whoever writes the real, legally-reviewed Privacy Policy (and any DPAs signed with the
sub-processors above) has an accurate technical starting point instead of having to reverse-engineer it
from the codebase themselves.
