// Firebase App Check (web, reCAPTCHA Enterprise provider). Optional and OFF unless `appCheckSiteKey` is present in
// firebase-config.js. It is never started against the local emulators (they do not verify tokens).
//
// Free-plan notes (verified against the Firebase / reCAPTCHA docs when this was written -- re-check before launching):
//   * App Check itself has no charge; the reCAPTCHA Enterprise provider includes 10,000 assessments per month (per organisation).
//     Every App Check token refresh costs one assessment, so keep the token TTL long (1 day) in the console.
//   * Without a billing account only the free "Essentials" reCAPTCHA tier is available (4 score levels) -- enough here.
//   * Enforcement for Realtime Database / Authentication is switched on in the Firebase console, not in code: monitor the
//     request metrics first, then enforce. See docs/SECURITY.md.
export function initAppCheck({ firebase, config, local }) {
    const siteKey = config && config.appCheckSiteKey;
    if (local) return { enabled: false, reason: 'local-emulator' };
    if (!siteKey) return { enabled: false, reason: 'no-site-key' };
    if (!firebase || typeof firebase.appCheck !== 'function' || !firebase.appCheck.ReCaptchaEnterpriseProvider) return { enabled: false, reason: 'sdk-missing' };
    firebase.appCheck().activate(new firebase.appCheck.ReCaptchaEnterpriseProvider(siteKey), true);
    return { enabled: true };
}
