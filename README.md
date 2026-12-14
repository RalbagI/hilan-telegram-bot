# Hilan Telegram Bot

A standalone, self-hosted Hilan attendance bot for one employee and one private Telegram chat. This is a development preview, not a production release. Use a **new** bot token, not a token used by another Telegram service.

## Quick start (Ubuntu 24.04 x86-64)

### Docker Compose

```sh
docker compose build
docker compose run --rm bot setup
docker compose up -d
```

Send the local, expiring pairing code to the new bot in a private Telegram chat. To check real provider access, stop the service, then run `docker compose run --rm bot doctor YYYY-MM-DD` against a date known to have an ordinary report. This only reads Hilan and records the verified account identity locally. Start the bot again afterward. The container keeps its state and encryption key in separate volumes. Do not copy either volume to shared storage. Back up both securely; if a key is lost, restore the original instead of reinitializing over encrypted data. No port or webhook is opened.

### Native service

Install Node.js 24, Git, Rust/Cargo, a compiler, Python 3, pkg-config, OpenSSL development headers, and Chromium runtime dependencies. Run:

```sh
bash scripts/install-native.sh
npm run setup
systemctl --user enable --now hilan-telegram-bot.service
```

Stop the bot before upgrading or running `npm run doctor -- YYYY-MM-DD`, refreshing setup, exporting a PDF or changing write permissions. All commands share one state-directory lock; a busy lock exits without accessing the state. Use a persistent user session or enable systemd lingering on a host where the operator approves it. Neither installation path starts a service before local setup. See [Hebrew instructions](docs/setup.he.md).

## Workflows

- `/review on` opts in after attendance writes have been enabled locally. At 10:00 Asia/Jerusalem the bot checks the previous workday, skips Friday/Saturday and full Israeli work holidays, and stays quiet on healthy days. If a verified day is short or empty, it shows recorded hours and, when a non-overlapping interval fits, proposes one exact interval and attendance type. One tap approves the displayed change; tap only if it matches the hours you actually worked. If it does not, enter the actual hours, skip, or select an applicable leave option. Without a valid interval, the reminder has no approval button. Turning review off invalidates outstanding automatic review approvals; manual previews remain separate.
- `/day YYYY-MM-DD` reads the exact day. `/add YYYY-MM-DD HH:MM HH:MM [type]` appends an interval. `/fix YYYY-MM-DD HH:MM HH:MM` corrects the times of one unambiguous existing interval. `/type YYYY-MM-DD code` changes only its type, and `/leave YYYY-MM-DD sick|vacation` previews eligible whole-day leave. Every write requires a fresh, date-specific Telegram approval, a matching Hilan record and exact readback. An in-flight or unknown write locks that date until `/reconcile YYYY-MM-DD` can verify it without resending. Multiple intervals can be read and appended to; editing a particular interval in a multi-interval day is not yet supported.
- `/month YYYY-MM`, `/types`, `/reports [corrections]`, `/balances`, and `/payroll` are read-only. `/alerts on` opts in to one daily meaningful-change check. `/payslip YYYY-MM` and `/form106 YYYY` save locally; export with `npm run export -- exact-file.pdf new-destination.pdf`. To send the selected PDF to the paired chat, explicitly opt in with `/pdfsharing on`, then request `/sendpdf payslip YYYY-MM` or `/sendpdf form106 YYYY`. Bot chats are not end-to-end encrypted.
- Setup and doctor do not write attendance. Keep writes disabled until the operator has verified the employer in an authorized pilot. With the service stopped, use `npm run enable-writes -- YYYY-MM-DD` (Docker: `docker compose run --rm bot enable-writes YYYY-MM-DD`) only after checking compatibility in an authorized pilot. The command requires explicit local confirmation and another read-only check. Refreshing setup disables writes and invalidates outstanding Telegram approvals. Rotate secrets locally; no credentials, bearer tokens or passwords should be sent in Telegram.

## Usage and privacy

This is an independent, unofficial project and is not sponsored or endorsed by Hilan, Telegram, Hebcal.com, or any employer. Use it only for an account you are authorized to access and only where the employer and applicable service terms permit the workflow. The Hilan adapters depend on unofficial portal behavior; compatibility and permission can vary. Stop on a login challenge or a change in portal behavior; this project does not bypass access controls. Check reports in Hilan before relying on the bot for payroll.

Daily reviews use an offline, attributed [Israel holiday dataset](licenses/hebcal-data-CC-BY-4.0.md), valid for 2020–2035. Outside that range the bot suppresses calendar-based alerts and proposals rather than assuming a workday. Manual exact-date commands are unaffected.

Your local host holds credentials, attendance state, and any cached payroll documents. Payroll PDF files stored by the provider are not encrypted by the application. Protect the host and volumes, keep PDF sharing disabled unless needed, and keep credentials, payroll data, and unredacted logs out of GitHub issues or public posts. See [SECURITY.md](SECURITY.md) for reporting.

## Verification status and limits

| Capability | Employer/support status |
|---|---|
| Exact-day read, add, timed correction, type and leave | Local synthetic coverage; must validate real provider behavior for each employer. Writes default off. |
| Payroll, Form 106 and leave balances | Optional adapter for standard Hilan tenant URLs. Verify the employer’s login, document identity and absence table before relying on it. |
| Native installation and Docker Compose | Included; full clean-host install and authorized live pilot are release gates. |

Add, type, and time changes carry the full exact-day snapshot into the provider’s save precondition. Time corrections target only the present, enabled inputs of one already-recorded timed row; they never fall back to the upstream legacy delete/fix path. The bot verifies the saved day and preserves other fields. Validate these behaviors on the authorized employer in the pilot.

If a Telegram send may have happened, the bot will not automatically send the proposal again. If an attendance save may have happened, it will only read back. A structured, verified Hilan rejection before saving releases the lock, but still requires a fresh preview and approval to try again. Ambiguous outcomes need the original date and provider evidence; repeat requests do not override those protections.

First-party code is Apache-2.0; see [attribution](THIRD_PARTY.md) for upstream notices. A tagged release is gated on the [pilot checklist](docs/pilot-checklist.md). No live employer or fresh Docker host has been certified.
