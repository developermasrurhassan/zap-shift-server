const fs = require('fs');
const key = fs.readFileSync('./firebase-adminsdk.json', 'utf-8');
const bse64 = Buffer.from(key).toString('base64');
console.log(bse64);