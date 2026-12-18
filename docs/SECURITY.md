# Security, abuse protection and free-plan limits

Status: Phase 9 (hardening). Everything here is verified on the Firebase **Emulator** only; nothing was deployed and no live
rules were changed. Run `npm test` to re-check all claims below (rules are tested by behaviour, not by reading the JSON).

## 1. Threat model in one page
| Actor | May | May not |
|---|---|---|
| Visitor (no account) | read the public directory, approved business pages, staff names, services, hours, free/busy locks | write anything, read any appointment, customer, invitation, pairing or membership data |
| Customer (verified e-mail) | book (max 3 active bookings per business), see/cancel/reschedule only their own appointments inside the cancel window | read other customers' data, release or take others' slot locks, book in the past, change prices |
| Staff (paired by invitation) | read/act on **their own** appointments; edit own hours/time off only if the owner granted `canEditHours` | read other staff's appointments, settings, prices, members, invitations, platform data; promote themselves |
| Business owner | manage own business (staff, services, hours, appointments, invitations) | touch another business, approve own business, change owner/slug, write reference tables |
| Platform admin | approve/suspend businesses, write reference tables, free a business quota | (rules still validate shapes: cannot make an invalid owner/slug) |

Tenant isolation is enforced **only** by `database.rules.json` (generated from `rules/*.js`). The UI merely hides things.

## 2. What the rules enforce (and the test that proves it)
* Double booking / race conditions: one atomic multi-path update with create-only slot locks (`phase6`, `phase7`, fuzz tests in `phase9`).
* Cancel / reschedule / complete release every lock and the anti-spam hold atomically; a failed reschedule changes nothing.
* Anti-spam (new): **3 active bookings per customer and business** (`customerHolds`), **3 business registrations per owner** (`businessQuota`),
  verified e-mail for every write that creates data, timestamps within ±10 min of the server clock, closed schemas (`$other: false`).
* Pairing: staff invitations are bound to a **verified e-mail**, expire (max 7 days), are single use, and are consumed in the same atomic update.
* Public nodes carry no personal data: a crawler test reads the whole tree as visitor / other customer / other tenant and fails when any
  phone number, customer name, invitation e-mail, uid or pending-business data is reachable.

## 3. Accepted / residual risks (honest list)
1. **No server-side rate limiting.** Realtime Database rules cannot count requests. Mitigations: App Check (below), Firebase Auth's own
   throttling, e-mail verification, per-user holds/quotas, client-side brakes (`public/js/throttle.js`, *not* a security boundary).
2. **Account farming.** A bot can create many verified accounts (needs a real mailbox each) and hold 3 bookings each at one business. Hold-limited, not eliminated.
   Detect via Authentication user counts; enable App Check enforcement; businesses can cancel bookings.
3. **Pending-business storage spam.** Max 3 per owner; admin approval gates publication; pending data is not public. Data volume is bounded by the Spark 1 GB cap.
4. **`profile/ownerUid` is public** (needed by the rules). A Firebase uid is an identifier, not a credential.
5. **Booking codes** are random 10-character strings but uniqueness is not enforced by the database (collision chance is negligible, impact low).
6. **Time is Europe/Istanbul (UTC+3) only**; reference tables (`calendar`, `grid`) must be refreshed yearly by the admin ("Takvimi hazırla").
7. **No e-mail/SMS notifications** (needs Cloud Functions / paid services). Invitation links are shared by the owner manually.
8. **Client SDK keys** in `firebase-config.js` are identifiers, not secrets; security comes from the rules.
9. App Check cannot be exercised in the emulator; the integration is unit-tested (`tests/unit/hardening.test.js`) but not verified against real reCAPTCHA.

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

## 6. Pre-launch checklist (needs your explicit approval; nothing below has been done)
1. Review `database.rules.json` once more, then deploy rules (`firebase deploy --only database`) -- **not done**.
2. Deploy hosting -- **not done**. Create the first platform admin by hand in the console (`platformAdmins/{uid}: true`).
3. Platform panel -> "Takvimi hazırla" once per year.
4. Optional: App Check per section 4, in monitor mode first.
