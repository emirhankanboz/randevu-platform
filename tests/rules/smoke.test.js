const { test, before, after, beforeEach } = require('node:test');
const { assertFails } = require('@firebase/rules-unit-testing');
const { newEnv, db } = require('./helpers');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
beforeEach(async () => { await env.clearDatabase(); });

test('default deny: unauthenticated user cannot read or write the root', async () => {
    await assertFails(db(env).ref('/').get());
    await assertFails(db(env).ref('/anything').set({ x: 1 }));
});
