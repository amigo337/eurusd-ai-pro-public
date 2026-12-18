'use strict';
// Usage: npm run hash-password   (password is typed hidden, never passed on the command line)
const readline = require('readline');
const { hashPassword } = require('./server.js');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
rl._writeToOutput = (s) => { if (s.includes('\n') || s.includes('\r')) process.stdout.write(s); };
process.stdout.write('בחר סיסמה (לפחות 12 תווים): ');
rl.question('', (pw) => {
  rl.close();
  if (pw.length < 12) { console.error('\nהסיסמה קצרה מדי (מינימום 12 תווים).'); process.exit(1); }
  console.log('\nהדבק בקובץ .env:\nAPP_PASSWORD_HASH=' + hashPassword(pw));
});
