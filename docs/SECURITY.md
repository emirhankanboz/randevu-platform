# Security, abuse protection and free-plan limits

Status: last reviewed after security-audit round 2 ("Phase 12": CSP, input hygiene, approved-profile freeze, customer data erasure, dependency overrides; sections 8-12). Everything here is verified on the Firebase **Emulator**
only (`npm test` re-checks every claim below; rules are tested by behaviour, not by reading the JSON).
**This file does not track what is deployed.** It describes the rules and client in this repository; whether and when they were
published to a live Firebase project is not recorded here (the repository never deploys anything by itself). Before publishing, see
section 6; after changing `rules/` or `public/js/limits.js`, the rules must be re-published for the change to reach a live project.

## 1. Threat model in one page
| Actor | May | May not |
|---|---|---|
| Visitor (no account) | read the public directory, approved business pages, staff names, services, hours, free/busy locks | write anything, read any appointment, customer, invitation, pairing or membership data |
| Customer (verified e-mail) | book (max 3 active bookings per business), see/cancel/reschedule only their own appointments inside the cancel window, **download or erase their own data** (section 11) | read other customers' data, release or take others' slot locks, book in the past, change prices |
| Staff (paired by invitation) | read/act on **their own** appointments; edit own hours/time off only if the owner granted `canEditHours` | read other staff's appointments, settings, prices, members, invitations, platform data; promote themselves |
| Business owner | manage own business (staff up to 30, services up to 50, hours, appointments, invitations); edit the profile **while it is still pending** | touch another business, approve own business, change owner/slug, **change the profile after approval (admin only, section 8)**, write reference tables, exceed the catalog limits |
| Platform admin | approve/suspend businesses, write reference tables, free a business quota, **remove** (never create) pairing / membership / slug rows | read customer data (directly **or** indirectly: it cannot pair itself with a staff member or add itself to a business), change owner/slug, redirect a slug |

Tenant isolation is enforced **only** by `database.rules.json` (generated from `rules/*.js`). The UI merely hides things.

## 2. What the rules enforce (and the test that proves it)
* Double booking / race conditions: one atomic multi-path update with create-only slot locks (`phase6`, `phase7`, fuzz tests in `phase9`).
* Cancel / reschedule / complete release every lock and the anti-spam hold atomically; a failed reschedule changes nothing.
* Anti-spam (new): **3 active bookings per customer and business** (`customerHolds`), **3 business registrations per owner** (`businessQuota`),
  verified e-mail for every write that creates data, timestamps within ±10 min of the server clock, closed schemas (`$other: false`).
* Pairing: staff invitations are bound to a **verified e-mail**, expire (max 7 days), are single use, and are consumed in the same atomic update.
* Least privilege for the platform admin (phase 11): `staffAccounts`, `businessMembers`, `userBusinesses` and `slugs` accept an admin write only when it **removes** a row.
  Before, an admin could pair itself with a staff member and read that member's appointments (`phase11-admin-least-privilege`).
* Catalog limits (phase 11): at most **30 staff** and **50 services** per business. Rules cannot count children, so *new* records must use a key
  from a fixed set (`s1..s30`, `v1..v50`); the numbers live in `public/js/limits.js` and are imported by `rules/build.js`
  (`phase11-catalog-limits`, `tests/unit/limits.test.js`). Existing records under older ids keep working.
* Mirror consistency (phase 11): a reschedule or a close must update `customerAppointments/{uid}/{aid}` (date, start, status) in the **same** update,
  so a stale mirror can no longer make an active appointment look over and free its anti-spam hold (`phase11-mirror-consistency`).
* Public nodes carry no personal data: a crawler test reads the whole tree as visitor / other customer / other tenant and fails when any
  phone number, customer name, invitation e-mail, uid or pending-business data is reachable.

## 3. Accepted / residual risks (honest list)
1. **No server-side rate limiting.** Realtime Database rules cannot count requests. Mitigations: App Check (below), Firebase Auth's own
   throttling, e-mail verification, per-user holds/quotas, client-side brakes (`public/js/throttle.js`, *not* a security boundary).
2. **Account farming.** A bot can create many verified accounts (needs a real mailbox each) and hold 3 bookings each at one business. Hold-limited, not eliminated.
   Detect via Authentication user counts; enable App Check enforcement; businesses can cancel bookings.
3. **Pending-business storage spam.** Max 3 businesses per owner, and (phase 11) at most 30 staff + 50 services per business; admin approval gates publication; pending data is not public.
   Account farming still multiplies this, so watch Realtime Database usage and enable App Check enforcement.
4. **`profile/ownerUid` is public** (needed by the rules). A Firebase uid is an identifier, not a credential.
5. **Booking codes** are random 10-character strings but uniqueness is not enforced by the database (collision chance is negligible, impact low).
6. **Time is Europe/Istanbul (UTC+3) only**; reference tables (`calendar`, `grid`) must be refreshed yearly by the admin ("Takvimi hazırla").
7. **No e-mail/SMS notifications** (needs Cloud Functions / paid services). Invitation links are shared by the owner manually.
8. **Client SDK keys** in `firebase-config.js` are identifiers, not secrets; security comes from the rules.
9. App Check cannot be exercised in the emulator; the integration is unit-tested (`tests/unit/hardening.test.js`) but not verified against real reCAPTCHA.
10. **Invisible Unicode** (zero-width characters, right-to-left marks) cannot be rejected by the rules (the rules engine mis-handles non-ASCII character classes; verified by probing). The UI renders all text with `textContent` and never as HTML, so the worst case is a confusing display name, not script execution.
11. **CSP and App Check on a live site are not verified here** (section 9 / 10): the CSP was tested in a real browser against the local emulators only.
12. **Erased customers' records stay in business history in anonymised form** by design (section 11); legal retention periods are a decision for the operator.

## 4. App Check (free-plan compatible, OFF by default)
Code: `public/js/appcheck.js`; activated only when `appCheckSiteKey` is present in `firebase-config.js` and never on localhost.
Checked against the Firebase and reCAPTCHA documentation when this phase was written (re-check before launch, terms change):
* App Check itself has no charge. The web providers are reCAPTCHA Enterprise (recommended; the older reCAPTCHA v3 provider is legacy) and custom/debug.
* reCAPTCHA Enterprise: **10,000 assessments per month free**; more requires a billing account (a paid feature -> **not enabled**).
  One assessment is billed per App Check token refresh, so set the **token TTL to 1 day** in the console and keep auto-refresh on.
  A rough budget: each active browser session costs 1-2 assessments per day -> several thousand sessions/month fit. Beyond the free quota,
  without billing the Essentials tier cannot be extended -> App Check would start failing, so **monitor usage** before enforcing.
* Without billing only the free *Essentials* reCAPTCHA tier (4 score levels) is available; that is sufficient here.
* Enforcement for Realtime Database and Authentication is toggled in the Firebase console. Roll out: register the site key -> deploy the client
  (needs your approval) -> watch the "unverified requests" metric for a few days -> enforce. Enforcing before real users send tokens locks them out.

Needs from you before it can be switched on (none done): a reCAPTCHA Enterprise key for the hosting domain, adding it to `firebase-config.js`,
enabling App Check for the web app in the console, and later the enforcement switch.

## 5. Free-plan (Spark) budget
| Resource | Free limit | How this app stays inside |
|---|---|---|
| Realtime Database storage | 1 GB | ~0.6 KB per appointment + mirror + locks (~1.5 KB total): hundreds of thousands of bookings; history is never deleted by design |
| Database download | 10 GB / month | one-shot `get()` reads, indexed range queries, no long-lived listeners; calendar reads one date range per staff member |
| Simultaneous connections | 100 | no persistent listeners; short-lived requests |
| Hosting | 10 GB storage, ~360 MB/day transfer | static files, no images, no bundler; Firebase SDK comes from Google's CDN |
| Authentication | e-mail/password is free (no SMS / phone auth used) | verification and reset mails are sent by Firebase |
| App Check | no charge; reCAPTCHA Enterprise 10k assessments / month | see section 4 |
| Cloud Functions, SMS, paid APIs | not used | -- |
Abuse that could still exhaust a free quota: bulk reads of public nodes (download), account farming (storage/connections). Watch usage in the console.

## 6. Publishing checklist (optional; each step needs the owner's explicit decision, this repository never does it for you)
1. Review `database.rules.json` once more, then deploy rules (`firebase deploy --only database`). **This replaces the live rules**; re-do it after every rules change (e.g. phase 11).
2. Deploy hosting (`firebase deploy --only hosting`). Create the first platform admin by hand in the console (`platformAdmins/{uid}: true`); give it a unique strong password, since the account is trusted.
3. Platform panel -> "Takvimi hazırla" once per year.
4. Optional: App Check per section 4, in monitor mode first.

## 7. Security audit, round 1 ("Phase 11")
An attacker-style review (about 100 attempts on the emulator) found no critical or high issue. Fixed in this round, each with attack and regression tests:
| Finding | Severity | Fix |
|---|---|---|
| Platform admin could reach customer data indirectly (pair itself with a staff member) | Medium | admin may only remove linking rows (section 2) |
| Unbounded staff/service records per business (storage spam) | Medium | fixed key sets: 30 staff, 50 services, central in `public/js/limits.js` |
| Stale customer mirror let a 4th active booking take over a hold | Low | reschedule/close must update the mirror in the same update |

Notes on the fixes:
* The staff limit is a lifetime limit (staff are hidden, never deleted); services free their id when removed. A removed service's id can be handed out again;
  bookings keep their own snapshot (name, price, duration), so history is unaffected.
* Records created before this round under other ids keep working (edit, hide/remove); the screens count them towards the limit, the rules only stop *new* records outside the fixed key set.
* Round 1 left four items open (App Check enforcement, CSP, moderation of business text, customer data deletion, dev-dependency advisories). Round 2 handles all but enforcement of App Check (needs a live project): sections 8-12.

## 8. Business content and free-text inputs (round 2)
Everything a person types and another person sees (business name/address/description, staff name/title, service name/description, time-off notes, display name, the name on a booking) is now vetted **by the rules**, not only by the UI:
* single-line fields refuse `<`, `>`, control characters (including line breaks) and `://` (no link-like text); descriptions additionally allow line breaks and tabs.
  Implemented as `line()` / `text()` in `rules/source.js`; the client mirrors it with friendly Turkish messages in `public/js/text.js` (`tests/unit/text.test.js`, `tests/rules/phase11-input-hygiene.test.js`).
* Defence in depth: the UI already used `textContent` everywhere and the unit tests forbid `innerHTML`/`eval` sinks (`tests/unit/csp.test.js`).
* **Approved profiles are frozen for the owner.** Before, an owner could rename or rewrite an approved, public business at will (a phishing risk: approve an innocent business, then swap its text).
  Now `businesses/{id}/profile` is writable by the owner only while the business is *pending*; afterwards only the platform admin may change it (also while suspended).
  The app has no screen that edits a profile after registration, so no flow changed. Staff, services, hours and settings stay editable. An admin edit screen is **not built**; until then corrections need the console or a new registration.
* Not blocked: lookalike words and misleading but harmless text ("Ücretsiz!"); that is a moderation question, handled by admin approval before publication.

## 9. Content-Security-Policy and browser hardening (round 2)
`firebase.json` sends, for every page: a strict CSP (`default-src 'none'`; scripts only from the site itself plus `www.gstatic.com` and `apis.google.com` for the Firebase SDK/auth;
no `unsafe-inline`, no `unsafe-eval`; styles only from the site; connections only to Firebase Realtime Database, Identity Toolkit, Secure Token and `googleapis.com`; frames only for the Firebase auth handler; `frame-ancestors 'none'`; `base-uri 'none'`; `form-action 'self'`),
plus `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` (camera, microphone, geolocation, payment, usb off), `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` and HSTS.
What had to change in the app to allow this: the start-up guard moved from an inline script to `public/boot-guard.js`; `el()` sets inline styles through the CSSOM; the 404 page uses classes. No flow changed.
* **Verified:** in a real browser (the in-app browser, with the exact production header set served by a small local harness, because the Hosting *emulator* does not send `firebase.json` headers) every page of every role rendered with **zero CSP violations**, and injected inline script, event-handler, eval, `new Function`, foreign script/iframe/fetch/form post were all blocked and reported.
  `tests/unit/csp.test.js` guards the header and the absence of inline code in the repository.
* **Not verifiable locally:** the live Auth/Identity endpoints and the `apis.google.com` / auth-iframe behaviour. After publishing, log in once as each role; if sign-in breaks, switch the header to `Content-Security-Policy-Report-Only` first and read the console.
* **Subresource Integrity (SRI): not applied, deliberately.** The four Firebase SDK files are classic scripts from Google's CDN (pinned to one version) and SRI is possible, but the hashes must be computed from the real CDN files; hashes taken from the npm copy could differ and would break the site, and a made-up hash is worse than none. It needs permission to download those four files; see section 12 of the final report. Pinning one exact version plus the `script-src` allow-list is the current protection.
* If App Check with reCAPTCHA Enterprise is enabled later, the CSP must be extended (section 10), otherwise it will silently fail.
* **Known compatibility trade-off:** Realtime Database uses WebSockets. If a network blocks them, the SDK falls back to long polling, which loads small scripts from the database host; the strict `script-src` blocks those, so such users would see an empty app. (Seen locally: a stale browser flag `firebase:previous_websocket_failure` left by deliberate attack probes forced this fallback and the directory stayed empty until the flag was cleared.) If this matters after publishing, the fix is to add `https://*.firebaseio.com https://*.firebasedatabase.app` to `script-src`, which loosens the policy a little; it was not done because no live site exists to justify it.
* The erasure flow was also exercised end to end in the browser under the production CSP (anonymised appointments, mirrors/holds/profile and sign-in account removed, other customers untouched, no new CSP violations).

## 10. App Check and abuse scenarios (round 2; analysis only, nothing enabled)
Integration state: `public/js/appcheck.js` starts App Check **only** when `appCheckSiteKey` exists and never on localhost; the SDK script is already loaded. It is **not enabled**, no key exists, nothing was changed in the console.
Runbook (needs the operator): create a reCAPTCHA Enterprise key (free Essentials tier, no billing) for the domain -> add `appCheckSiteKey` -> extend the CSP for what Google documents for reCAPTCHA Enterprise/App Check
(`script-src` and `frame-src` for `https://www.google.com` and `https://www.gstatic.com`; `connect-src` for `https://firebaseappcheck.googleapis.com`, `https://recaptchaenterprise.googleapis.com`, `https://firebaseinstallations.googleapis.com`; **re-verify against the current docs, not tested here**)
-> register the app, token TTL 1 day -> **monitor** "unverified requests" for days -> enforce Realtime Database, then Authentication. Quota: 10,000 assessments/month free; exceeding it without billing makes tokens fail, so watch it before enforcing. Local development keeps working because App Check is skipped on localhost and the emulators do not verify tokens.
Client-side throttling (`public/js/throttle.js`) is **not** a security control; only rules, Auth and App Check are.
| Abuse scenario | What stops it today | What remains |
|---|---|---|
| Mass sign-up / verification-mail abuse | Firebase Auth throttling, verified e-mail required to write, 3 businesses per owner | bot with real mailboxes; App Check enforcement helps |
| Booking spam / blocking all slots | 3 active bookings per customer and business, verified e-mail, owner can cancel, bookings only in the open window | many farmed accounts (hold-limited) |
| Harassment through the phone field | phone is shown only to the business booked with, format validated, no links/markup | a customer can still type someone else's number; business can cancel |
| Scraping public data | public nodes contain no personal data (crawler test) | download quota (10 GB/month): watch usage |
| Fake business registrations | admin approval before publication, 30/50 limits, pending data not public | admin must review; frozen profile after approval (section 8) |
| Invitation abuse | bound to verified e-mail, expiring, single use | owner shares links manually |

## 11. Customer data erasure (KVKK/GDPR style) (round 2)
A signed-in customer can, on the "Hesabım" page, **download** everything stored about the account (JSON) or **erase it** (re-authentication with the password required). Flow (`public/js/erasure.js`, planning in `public/js/privacy.js`):
1. refused for admin and business-member (owner/staff) accounts (a business needs its owner; removal is an admin action);
2. future bookings are cancelled first (slots are freed); if one is inside the business's cancel window the erasure stops and says so;
3. every appointment is **anonymised, not deleted**: name -> "Silinen müşteri", phone -> "0000000", account link -> `deleted-customer`; time, service, staff and price stay so the business's history and reports stay consistent;
4. the customer's own copies (`customerAppointments`, `customerHolds`, `users`) are deleted, then the sign-in account.
The rules allow exactly this and nothing more: only the customer, only on their own appointment, only once it is closed or started, only that exact anonymised shape (`tests/rules/phase11-erasure.test.js`: other users, the business, staff, admin and visitors cannot anonymise or delete someone else's data; a future booking cannot be erased; no partial or altered anonymisation; nobody can re-attach an erased record).
A revert check found and removed one design flaw while building this (the anonymisation shape was initially allowed on future bookings through the generic update path).
**This is a technical measure, not legal advice and no compliance guarantee.** Open decisions for the operator (not made here): retention periods for business records and any legal obligation to keep them; the privacy notice (aydınlatma metni) and consent wording; whether a controller registration (VERBİS) applies; how businesses (separate controllers?) treat anonymised history; backups outside this app (none exist in the repo); how to handle requests from business-member accounts and the admin; identity checks for erasure requests made outside the app.

## 12. Dependencies and supply chain (round 2)
* **Shipped site: no npm dependencies.** The browser loads only the repository's own files plus the pinned Firebase SDK 9.23.0 from `www.gstatic.com`. `npm audit --omit=dev` = 0.
* Dev/test tooling (`firebase` 10.x for the emulator-side libraries, `@firebase/rules-unit-testing` 3.x): `npm audit` reported 12 advisories (6 moderate, 6 high), all in transitive packages `undici` and `@grpc/grpc-js`.
  npm's own fix was a **major** upgrade of `firebase` (13.x) and the test library (6.x) with breaking risk, **not applied**. Instead `package.json` pins those two transitive packages to patched releases of the *same major version* via `overrides` (`undici` ^6.23, `@grpc/grpc-js` ^1.14); all tests pass and `npm audit` reports 0. Guarded by `tests/unit/dependencies.test.js`.
  Revisit the override when upgrading `firebase`; the Firebase CLI used for emulators is a separate global tool and not covered by this repository's lock file.
