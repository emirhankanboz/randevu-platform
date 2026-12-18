// Shared emulator helpers for security-rules tests.
// Tests only ever talk to the local emulator (project id "demo-randevu"), never to a live project.
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');

const RULES = fs.readFileSync(path.join(__dirname, '..', '..', 'database.rules.json'), 'utf8');

async function newEnv() {
    const [host, port] = (process.env.FIREBASE_DATABASE_EMULATOR_HOST || '127.0.0.1:9000').split(':');
    return initializeTestEnvironment({
        projectId: 'demo-randevu',
        database: { host, port: Number(port), rules: RULES }
    });
}

// Users of the test world. emailVerified mirrors a verified account.
const USERS = {
    admin: 'uid-admin',
    ownerA: 'uid-owner-a',
    ownerB: 'uid-owner-b',
    staffA: 'uid-staff-a',
    cust1: 'uid-cust-1',
    cust2: 'uid-cust-2'
};

function db(env, who) {
    if (!who) return env.unauthenticatedContext().database();
    return env.authenticatedContext(USERS[who], { email: who + '@test.dev', email_verified: true }).database();
}

module.exports = { newEnv, db, USERS };

// ---- test data builders (written with rules disabled) ----
const now = Date.now();
function profile(ownerUid, slug, extra = {}) {
    return Object.assign({
        name: 'Test Salon ' + slug, slug, city: 'Zonguldak', category: 'berber',
        timezone: 'Europe/Istanbul', ownerUid, createdAt: now
    }, extra);
}

// Seeds a complete business directly in the database.
async function seedBusiness(env, bid, ownerUid, slug, status = 'approved') {
    await env.withSecurityRulesDisabled(async (ctx) => {
        const u = {};
        u[`businesses/${bid}/profile`] = profile(ownerUid, slug);
        u[`businessStatus/${bid}`] = status;
        u[`businessMembers/${bid}/${ownerUid}`] = { role: 'owner' };
        u[`userBusinesses/${ownerUid}/${bid}`] = 'owner';
        u[`slugs/${slug}`] = bid;
        if (status === 'approved') u[`directory/${bid}`] = { name: 'Test Salon ' + slug, slug, city: 'Zonguldak', category: 'berber' };
        await ctx.database().ref().update(u);
    });
}
async function seedAdmin(env) {
    await env.withSecurityRulesDisabled(ctx => ctx.database().ref('platformAdmins/' + USERS.admin).set(true));
}

module.exports.profile = profile;
module.exports.seedBusiness = seedBusiness;
module.exports.seedAdmin = seedAdmin;
