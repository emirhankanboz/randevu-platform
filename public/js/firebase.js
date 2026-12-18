// Firebase initialisation (compat SDK loaded globally by index.html; config from firebase-config.js).
// On localhost the app talks ONLY to the local emulators, so development can never touch live data.
import { initAppCheck } from './appcheck.js';

export const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);

// Locally we use the emulators' "demo-randevu" project: that is the namespace the emulator applies
// database.rules.json to (any other namespace would be unprotected).
const config = isLocal
    ? { ...firebaseConfig, projectId: 'demo-randevu', databaseURL: 'https://demo-randevu-default-rtdb.firebaseio.com' }
    : firebaseConfig;
if (!firebase.apps.length) firebase.initializeApp(config);
// App Check must be activated before any Firebase service is used (no-op unless configured; never on localhost).
export const appCheckStatus = initAppCheck({ firebase, config: firebaseConfig, local: isLocal });

export const auth = firebase.auth();
export const db = firebase.database();

if (isLocal) {
    auth.useEmulator('http://127.0.0.1:9099', { disableWarnings: true });
    db.useEmulator('127.0.0.1', 9000);
}

export const ts = () => firebase.database.ServerValue.TIMESTAMP;
