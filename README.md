# Randevu – Multi-Business Appointment Platform

A free-tier, dependency-free web platform where businesses (barbers, hair and beauty salons, …) register, get approved by a platform administrator, and let customers book appointments online. Customers pick a service, a staff member and a free time slot; owners and staff manage everything from a calendar. The UI is minimal, white and mobile-first, in Turkish.

Built as a portfolio project with one hard requirement: **strict tenant isolation** – a business can never read or change another business's data. That is enforced by Firebase Realtime Database security rules (not by the UI) and verified with behaviour tests on the Firebase Emulator.

## Features

- **Customers** – register/login with e-mail verification, browse the directory, book through a short step-by-step wizard (service → staff → day & time → confirm; tapping a service on a business page starts it with that service selected), optionally save the phone number to their profile, and manage "my appointments": upcoming first, history folded away, reschedule or cancel (inside the business's cancel window) with a clear confirmation.
- **Business owners** – apply for a business and follow a short getting-started checklist (service → staff → hours → share); manage services, staff, weekly working hours, time off and settings; day/week/month calendar; invite staff by e-mail.
- **Staff** – accept an invitation, land directly on their own calendar (today first), see only their own appointments, edit their own hours when the owner allows it.
- **Platform admin** – approve, reject, suspend and re-publish businesses; prepare the reference calendar.
- **Safe concurrency** – double booking is impossible: every booking, cancellation and reschedule is a single atomic multi-path update guarded by create-only slot locks.
- **Abuse limits** – at most 3 active bookings per customer and business, 3 business applications per owner, 30 staff / 50 services per business, optional Firebase App Check (off by default).
- **Privacy and hardening** – strict Content-Security-Policy and browser security headers, free-text inputs vetted by the database rules, approved business profiles frozen for their owner, and customers can download or erase their own data (appointments are anonymised, not deleted). See [docs/SECURITY.md](docs/SECURITY.md); this is a technical measure, not legal advice.

## Stack (all free tier)

- Vanilla HTML, CSS and JavaScript (native ES modules, hash router, no build step, no UI libraries)
- Firebase Authentication (e-mail/password), Realtime Database, Hosting – **Spark plan only**; no Cloud Functions, no paid APIs, no runtime npm dependencies
- Dev-only: Firebase Emulator Suite, `@firebase/rules-unit-testing`, Node's built-in test runner

## Project layout

```
public/                   Static site (Firebase Hosting)
  index.html, 404.html    App shell and 404 page
  css/app.css             Design system
  js/                     firebase, session, router, ui, availability, holds, throttle, appcheck, text, privacy, erasure, limits, views/*
  boot-guard.js           Start-up guard (external file so the CSP needs no inline script)
  firebase-config.example.js
rules/                    Readable source of the security rules (source.js, booking.js) + build.js
database.rules.json       Generated rules (committed; `npm run build:rules`)
tests/rules/              Behaviour tests of the rules, run on the emulator
tests/unit/               Unit tests (availability, booking wizard, my-appointments helpers, navigation, onboarding, weekly hours, UI copy rules, throttling, holds, App Check bootstrap, CSP/headers, input hygiene, data erasure, dependency pins, repo hygiene)
docs/PLATFORM_PLAN.md     Architecture, data model, roadmap
docs/SECURITY.md          Threat model, rule audit, abuse protection, free-plan limits
```

## Getting started

Requirements: Node.js 20.11+, Java 11+ (needed by the emulators) and the Firebase CLI (`npm i -g firebase-tools`).

**1. Install the dev dependencies**

```bash
npm install
```

**2. Create your local config file.** `public/firebase-config.js` is git-ignored; copy the example (placeholder values are enough for local use).

```bash
cp public/firebase-config.example.js public/firebase-config.js
```

On Windows PowerShell:

```powershell
Copy-Item public/firebase-config.example.js public/firebase-config.js
```

**3. Run the tests.** This builds the rules, starts the database emulator and runs every test.

```bash
npm test
```

**4. Start the local app.** Auth, database and hosting emulators run at http://127.0.0.1:5000 (stop them before running `npm test`; both use port 9000).

```bash
npm run emulators
```

On `localhost` / `127.0.0.1` the app talks **only to the emulators** (project `demo-randevu`) and never to a live project, so you can try it safely.

Local walkthrough (everything stays on your machine): open http://127.0.0.1:5000, register an account, verify the e-mail (the emulator prints the link, or open the Auth emulator REST endpoint), then in the emulator database add `platformAdmins/<your-uid>: true` to become platform admin, press **Takvimi hazırla** once, and approve a business application.

### Troubleshooting

- **Blank page after updating the code:** the browser may be mixing cached old and new JavaScript files. The app detects this and refreshes itself once; if it still shows a message, press Ctrl+F5. The Hosting emulator does not apply the cache headers from `firebase.json` (real Firebase Hosting does).
- **"Sayfa yüklenemedi" message:** make sure `npm run emulators` is running and that the Firebase libraries (loaded from Google's CDN) are reachable.

## Deployment (optional)

Deploying is optional: the project is fully usable and testable locally with the emulators. This repository's tooling never deploys anything by itself. If you do want to publish it:

1. Create a Firebase project on the **Spark** plan; enable Email/Password sign-in and a Realtime Database.
2. `cp .firebaserc.example .firebaserc` and set the project id; create `public/firebase-config.js` from the example.
3. Deploy rules and hosting: `firebase deploy --only database,hosting`. **This replaces the project's database rules.**
4. Create the first platform admin: sign up, then add `platformAdmins/<uid>: true` in the console.
5. In the platform panel press **Takvimi hazırla** (once; repeat before the reference years run out).
6. Optional hardening: App Check (see [docs/SECURITY.md](docs/SECURITY.md)).

## Free-plan notes

Realtime Database Spark limits: 1 GB stored, 10 GB/month download, 100 simultaneous connections. The app uses short-lived reads and no long-lived listeners. There are no e-mail/SMS notifications (those need paid services). Details and abuse risks: [docs/SECURITY.md](docs/SECURITY.md).

## Testing

`npm test` runs rules tests (isolation, roles, booking, concurrency, privilege escalation, information-leak crawler) and unit tests, all against the local Realtime Database emulator (project `demo-randevu`). Tests never contact a live Firebase project. Stop `npm run emulators` before running `npm test` (both use port 9000).

## License

Copyright © 2026. All rights reserved. No license is granted to use, copy, modify or distribute this code.
