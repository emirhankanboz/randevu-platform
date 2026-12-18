// Generates database.rules.json from the readable source in rules/source.js.
// Usage: node rules/build.js   (also runs automatically before `npm test`)
const fs = require('node:fs');
const path = require('node:path');
const rules = require('./source');
fs.writeFileSync(path.join(__dirname, '..', 'database.rules.json'), JSON.stringify({ rules }, null, 2) + '\n');
console.log('database.rules.json generated');
