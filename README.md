# JJ PowerGrades storefront

A starter storefront for JJ PowerGrades. It includes the burgundy/Bhutanese-inspired design, a draggable Log-vs-grade comparison, five currency display/checkout options, editable owner profile, private digital product uploads, Stripe Checkout, and payment-verified downloads.

## Important before taking real money

This is a deployable starter, not a finished, legally reviewed commerce operation. You must configure Stripe, hosting, persistent storage, a database, real product files, real preview images, product prices, contact details, and policies. Test every purchase and download before launch. The no-refund wording is qualified by applicable consumer protection law; it cannot remove statutory rights.

The comparison image is an illustrative CSS landscape, not your actual camera footage. Replace it with two stills from the same clip: an ungraded Log frame and your graded frame. The admin form supports a preview image URL for each product; upload that preview to a trusted image host first. Product downloads are stored privately and are never served as public static files.

## Run locally

1. Install Node.js 20 or newer.
2. Open this folder in Terminal.
3. Run `npm install`.
4. Copy `.env.example` to `.env`.
5. Set `SESSION_SECRET` to a long random string, `ADMIN_EMAIL`, and a strong `ADMIN_PASSWORD`.
6. For local payment testing, add your Stripe **test** secret key (`sk_test_...`). Do not use a live key yet.
7. Run `npm start`.
8. Visit `http://localhost:3000` for the store and `http://localhost:3000/admin.html` for the owner dashboard.

For local webhook testing, install the Stripe CLI, run `stripe listen --forward-to localhost:3000/api/stripe-webhook`, and copy the CLI's `whsec_...` value into `STRIPE_WEBHOOK_SECRET`. The webhook records paid orders in the dashboard. Checkout download verification also checks the Stripe session directly.

## Deploy on Render (one practical route)

1. Create a GitHub account if you do not have one. Create a **private** repository named `jj-powergrades`.
2. Upload the contents of this folder to that repository. Do not upload `.env`, secret keys, customer data, or actual paid product files to GitHub. `.gitignore` blocks the usual private folders and `.env`.
3. In Render, create a **PostgreSQL** database. Copy its internal connection string for `DATABASE_URL`.
4. In Render, create a **Web Service** connected to your GitHub repository. Use:
   - Runtime: Node
   - Build command: `npm install`
   - Start command: `npm start`
5. Add a persistent disk to the web service, mounted at `/var/data`.
6. Add these environment variables in Render:
   - `NODE_ENV` = `production`
   - `BASE_URL` = your Render service URL, beginning with `https://`
   - `SESSION_SECRET` = a long random secret
   - `ADMIN_EMAIL` = your private admin email
   - `ADMIN_PASSWORD` = a strong unique password
   - `DATABASE_URL` = your Render PostgreSQL internal connection string
   - `DATA_DIR` = `/var/data/data`
   - `UPLOAD_DIR` = `/var/data/uploads`
   - `DOWNLOAD_DIR` = `/var/data/private-downloads`
   - `STRIPE_SECRET_KEY` = your Stripe test secret key to begin with
   - `STRIPE_WEBHOOK_SECRET` = the webhook signing secret created in the next step
7. Deploy. Open your Render service URL and `/admin.html`.
8. In Stripe Dashboard, use test mode. Add a webhook endpoint pointing to `https://YOUR-SERVICE.onrender.com/api/stripe-webhook` and subscribe to `checkout.session.completed`. Copy the endpoint's signing secret (`whsec_...`) into Render's `STRIPE_WEBHOOK_SECRET`, then redeploy.
9. Sign in to `/admin.html`. Upload a real `.drx`, `.cube`, or `.zip` file. Set all five prices in minor units. For example, `1900` means CAD $19.00. These are sample numbers only. Add your own prices for each currency.
10. Test a purchase using Stripe's published test card `4242 4242 4242 4242`, a future expiry date, any 3-digit CVC, and a test email. Confirm the success page downloads the correct file and the order appears in the dashboard.
11. Only after successful testing, complete Stripe account verification and switch to live keys. Re-test with a low-priced real transaction and refund it if needed to verify the flow. Check Stripe's current fees and supported payout settings directly in your account.

**Persistent storage warning:** the Render disk is required because product files, profile photos, and JSON catalog/order data are stored on disk. Without it, those files can disappear on redeploy/restart. The PostgreSQL database stores admin sessions. Back up `/var/data` regularly. For a larger store, move product files to private object storage and catalog/orders to a database.

## Admin dashboard

- Profile photo, biography, and the before/after comparison stills can be updated at `/admin.html`. Use the same exact frame for both comparison images.
- Upload product files in the Add a digital product section.
- Prices are integer minor units: CAD/USD/AUD/GBP/EUR all use cents/pence (e.g. GBP 1200 = £12.00).
- Product previews use an HTTPS image URL. Do not put private download URLs here.
- Paid order records are added by the verified Stripe webhook.

## Before launch checklist

- Replace the illustrative before/after visual with matching original and graded footage.
- Add your actual profile photo, bio, product names, descriptions, previews and files.
- Add a real contact email and review the terms/privacy policy with appropriate advice.
- Confirm the no-refund policy complies with laws where you sell; mandatory consumer rights still apply.
- Confirm your Stripe business details, tax obligations, payout bank account, supported currencies, conversion costs and fees.
- Add automated email receipts/download support if required. Stripe sends its own receipts only when enabled in Stripe settings; this starter does not send custom emails.
- Configure backups, monitoring, file-size limits appropriate to your products, and a production session/database plan.

## Current limitations

- No custom customer accounts, subscriptions, discount codes, tax engine, automated custom email, or product bundle builder.
- Admin password is configured as an environment variable; change it through your hosting environment settings.
- Product catalog, profile and order records are JSON files on the persistent disk. This is suitable for a small starter store, not high-volume commerce.
- A customer with a paid Stripe Checkout session can retrieve the matching file while the product remains available. Add download limits/expiring signed links if you need tighter licensing control.
