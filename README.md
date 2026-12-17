# YN Build & Civil API server

This server stores quote enquiries in MongoDB and uploaded PDFs/photos in MongoDB GridFS. The admin page uses an HttpOnly cookie session and can download uploaded files after login.

## Local setup

1. Copy `.env.example` to `.env` and fill in the MongoDB URI, admin credentials and a long session secret.
2. Install dependencies: `npm install`
3. Start the API: `npm run dev`
4. In a second terminal, start the frontend from the project root: `npm run dev`
5. Open `/quote.html` to submit an enquiry and `/admin/enquiries.html` to sign in.

The frontend Vite server proxies `/api` to `http://localhost:5000` during local development.

## Production

Deploy this `Server` directory to a Node host such as Render, Railway or Fly.io. Add the variables from `.env.example` in the host dashboard. Then set the frontend `VITE_QUOTE_ENDPOINT` to the deployed API URL plus `/api/submit-enquiry` and add the deployed frontend origin to `FRONTEND_ORIGINS`.

Current Render API URL: https://yn-build-civil-server.onrender.com

For a frontend hosted on a different domain, set `COOKIE_SAMESITE=none`, `NODE_ENV=production`, and include the cPanel domain in `FRONTEND_ORIGINS`.

Never commit `.env`, MongoDB credentials, admin passwords or session secrets.
