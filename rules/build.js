// Generates database.rules.json from the readable source in rules/source.js.
// Usage: node rules/build.js   (also runs automatically before `npm test`)
// The catalog limits (staff / services per business) come from public/js/limits.js, the single place to change them.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
    const limits = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'limits.js')).href);
    const rules = require('./source')({ staffKeys: limits.idRegexSource('staff'), serviceKeys: limits.idRegexSource('services') });
    fs.writeFileSync(path.join(__dirname, '..', 'database.rules.json'), JSON.stringify({ rules }, null, 2) + '\n');
    console.log('database.rules.json generated');
})().catch((e) => { console.error(e); process.exit(1); });
