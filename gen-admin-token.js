// Prints a fresh random ADMIN_TOKEN. Put it in your server environment (Render: Environment page) - never in the repo.
console.log('ADMIN_TOKEN=' + require('crypto').randomBytes(32).toString('hex'));
