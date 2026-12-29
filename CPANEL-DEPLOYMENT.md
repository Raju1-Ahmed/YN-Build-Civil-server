# cPanel Node.js deployment

Create a Node.js application in cPanel with this project directory as the application root and `src/server.js` as the startup file. Set the application to **Production**, run `npm install`, and restart the application after saving environment variables.

Required environment variables are listed in `.env.example`:

- `YNDEV_MONGODB_URI`
- `YNDEV_ADMIN_EMAIL`
- `YNDEV_ADMIN_PASSWORD`
- `YNDEV_SESSION_SECRET`
- `FRONTEND_ORIGINS`
- `YNDEV_COOKIE_SAMESITE=none` when the frontend is on another domain
- `YNDEV_NODE_ENV=production`
- `YNDEV_BREVO_API_KEY`
- `YNDEV_BREVO_SENDER_EMAIL`
- `YNDEV_ADMIN_NOTIFICATION_EMAIL`
- `YNDEV_PUBLIC_API_BASE`

Do not upload a local `.env` file or commit credentials. Allow the cPanel server IP in MongoDB Atlas Network Access. Use a verified Brevo sender email. After the API is live, set the frontend `VITE_PROPERTY_API_BASE` to:

`https://api.your-domain.com/api/property-development`
