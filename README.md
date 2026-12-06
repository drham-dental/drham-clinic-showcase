# Dr. Ham Dental Clinic — In-house Systems (sanitized showcase)

This repository is a public, sanitized copy of the in-house software of a small dental clinic in South Korea (닥터함치과). It runs on a single server inside the clinic's LAN. Staff use it every day from desk PCs, treatment-room PCs, tablets, and a waiting-room TV.

It contains two applications that started in separate private repositories and are deployed together:

| Folder | What it is |
|---|---|
| [`portal/`](portal/) | **Staff portal**: staff records, annual leave, attendance, owner dashboard, and the access gate for the reports (lab ledger, surgery schedule). Also holds the server installer, backup and operations scripts. |
| [`messenger/`](messenger/) | **In-clinic messenger**: chat between rooms and staff, notices, to-do lists, the treatment queue, and the waiting-room TV board. It signs in through the portal and has no login screen of its own. |

Most documentation, code comments, and UI text are in Korean, because the users and the owner are Korean.

> **All data in this repository is fake.** Staff names, phone numbers, addresses, patients, and schedules in fixtures, seeds, tests, and mockups are made up. No real personal or patient data is included.

## Who built it

The clinic owner, a dentist with no professional software background, directed AI coding agents to build the system. The owner wrote the requirements, made the product, legal, and security decisions (recorded in `Concept.md`, `ToDo.md`, and `docs/adr/` in each app), reviewed the results, and ran the system in the clinic. The agents wrote the code, tests, and docs to those decisions. The decision logs and progress notes are left in place as a record of how the project was run.

## Main features

### Staff portal (`portal/`)

- **Annual leave engine** (`packages/engine`): accrual, use, expiry, and year-end settlement under the Korean Labor Standards Act, with pro-rated leave for part-time staff, attendance-rate exceptions, and the 15-hours-a-week threshold. It is a pure calculation package with no UI, covered by its own test suite and a generated results table (`docs/test-report.md`).
- **Leave workflow**: requests, bulk approval, date changes and cancellation, compensatory half-days, and group leave deduction under Article 62 (with a draft written agreement in `docs/`). Includes a calendar that warns when two or more people are off on the same day.
- **Attendance**: a QR-card kiosk on a front-desk tablet. An optional clock-in photo is taken only with each employee's consent and is deleted after a retention period. Also has PIN fallback, owner review of corrections, and weekly hours for part-time staff.
- **Accounts and devices**: device enrolment (each PC or tablet is registered by the owner), staff PIN login, desk login, and owner login with password + TOTP (OTP app) + printed one-time recovery codes. Includes session revocation and lockouts.
- **Data protection in the database**: PostgreSQL row-level security, append-only leave and attendance ledgers, an audit log, and a hash-chained access log.
- **Reports gate**: lab ledger, surgery schedule, and today's appointments come from a separate DentWeb-reporting service (not in this repo). The portal decides who may open which report. Caddy calls it through `forward_auth`, and it passes a short-lived signed assertion upstream.
- **Owner dashboard**: server health, last successful backup, NAS connection, settlement deadlines, and notices.
- **Operations** (`ops/`): a signed install bundle (Ed25519) and an 8-step installer. It sets up an nftables firewall, internal HTTPS with a local CA, egress through an allow-list proxy, TPM-unlocked disk encryption, automatic security updates, encrypted (age) backups to an on-site NAS, monthly automatic restore tests, a self-check script, and updates that roll back on failure.

### Messenger (`messenger/`)

- **Chat**: channels, room-to-room chat (chairs, treatment rooms, lab, desk), and 1:1 staff chat, delivered live over WebSocket. Shared room PCs and personal logins see different things.
- **Privacy guards**: messages that look like a phone number or resident registration number get a warning before sending. Retention is set by the owner in the portal.
- **Notices, to-dos, and the treatment queue**: pinned notices with read confirmation, per-room to-do lists, and a queue that the desk and treatment rooms can reorder.
- **Waiting-room TV board**: shows the queue with patient names masked.
- **DentWeb report intake**: owner-only alerts from the reporting side, with token-authenticated intake.
- **Single sign-on**: the messenger checks the portal session through an internal introspection API. Lockouts, sign-outs, and staff departures are decided by the portal.

## Tech stack

- **Language**: TypeScript (Node.js 26 for the portal, Node.js 22+ for the messenger)
- **Server**: Fastify, Kysely, Zod, node-postgres, WebSocket (`@fastify/websocket`)
- **Database**: PostgreSQL 18 (row-level security, triggers, versioned SQL migrations with checksums)
- **Web**: React, React Router, TanStack Query, Vite
- **Security**: argon2id password and PIN hashes, TOTP, HMAC-signed tokens and assertions, an X25519 key pair (with a paper recovery code) for a planned inbound message relay
- **Tests**: Vitest (unit, API, and DB-backed), Playwright (end-to-end), shell tests for the install and ops scripts
- **Deployment**: Docker Compose, Caddy, Ubuntu Server, nftables, LUKS + TPM, age-encrypted backups, GitHub Actions
- **Remote administration**: a private VPN only. No port forwarding.

## Architecture

```mermaid
flowchart LR
  subgraph LAN["Clinic LAN"]
    PCs["Desk / room PCs<br/>tablets, kiosk"]
    TV["Waiting-room TV"]
    NAS[("NAS<br/>(encrypted backups)")]
    subgraph Server["Clinic server (Docker Compose)"]
      Caddy["Caddy<br/>internal HTTPS"]
      Portal["Portal app<br/>(Fastify + React)"]
      Messenger["Messenger app<br/>(Fastify + React, WebSocket)"]
      DB[("PostgreSQL 18<br/>portal + messenger schemas")]
      Reports["Reports service<br/>(external, not in repo)"]
    end
  end
  DentWeb[("DentWeb PC DB<br/>(read-only)")]
  Owner["Owner devices<br/>(private VPN)"]

  PCs -->|HTTPS| Caddy
  TV -->|HTTPS| Caddy
  Owner -.->|VPN| Caddy
  Caddy --> Portal
  Caddy -->|/messenger| Messenger
  Caddy -->|/reports, forward_auth to portal| Reports
  Messenger -->|session introspection| Portal
  Portal --> DB
  Messenger --> DB
  Reports -.-> DentWeb
  Server -->|age-encrypted backup| NAS
```

- One server, one database. The portal owns the schema and all migrations. The messenger has its own schema and database role and does not run DDL.
- Inbound traffic comes only from the LAN, plus the owner over the VPN. Containers cannot reach the internet directly. Outbound traffic goes through an allow-list proxy.

## What was changed for this public copy

This copy was redacted before publishing, so that it does not help anyone find or map the clinic's real network:

- Real LAN and VPN IP addresses were replaced with documentation addresses (RFC 5737, e.g. `192.0.2.10`).
- Hostnames and account names were made neutral (`clinic-server`, `admin`, `bot`, `clinic.lan`).
- The DentWeb database address is a configuration value (`DENTWEB_DB_HOST` / `DENTWEB_DB_PORT` in the server's `install.env`), with no real value anywhere in the repo.
- The messenger's portal URL is a build-time setting (`VITE_PORTAL_ORIGIN`). It defaults to the same origin.
- VPN access rules, the exact remote-access layout, and the clinic's procedure for storing secrets were removed from the docs. Secrets are kept offline under the clinic's own procedure.
- The release-signing fingerprint in the install guide and the names of private repositories and accounts were replaced with placeholders.

Behavior was not changed beyond these configuration placeholders. Git history was not rewritten.

## Running the tests

Each app is a separate workspace.

```bash
cd portal && pnpm install && pnpm test        # unit + API tests (DB tests: pnpm db:up && pnpm test:db)
```

```bash
cd messenger && npm ci && npm test
```

The portal's DB-backed tests and some ops shell tests need PostgreSQL 18 (via Docker), and some need root. See each app's `README.md` (Korean) for details.
