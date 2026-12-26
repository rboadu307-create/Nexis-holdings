# Nexis Holdings payments

This app uses Paystack-hosted checkout for Ghana mobile-money deposits. Customers choose MTN Mobile Money or Telecel Cash on Paystack's checkout page. The server stores payments and credits an account only after a successful Paystack verification or signed `charge.success` webhook. The browser never receives the Paystack secret key.

## Demo market

The Market uses sample listings as demo catalog entries. Each listing has duration, daily income, expected revenue, and earning time fields; these remain unset until configured. They are placeholders only—no earnings are generated or paid. A demo purchase checks the account balance and sample stock, debits the balance, and records an order atomically. Signed-in customers can review quantities and totals in **My purchases**. Orders are only test records: they do not place trades, transfer assets, or deliver physical products. Purchases are enabled only when the server uses a `sk_test_` Paystack key, and are disabled with live keys. Keep test mode enabled while trying this feature.

## Run locally

1. Install Node.js 20.18 or newer.
2. From this directory, run `npm install`.
3. Copy `.env.example` to `.env`.
4. Set `SESSION_SECRET` to a random value of at least 32 characters (for example, generate one with `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`) and set `PAYSTACK_SECRET_KEY` to your Paystack **test** secret key.
5. Run `npm start` and open `http://localhost:3000`.

The SQLite database is created at `../nexis-data.sqlite` by default, outside the directory served to browsers. Keep that file on persistent storage and back it up securely.

## Paystack setup

- Enable Ghana mobile money for the Paystack account and confirm MTN and Telecel are available for the account.
- Use a public HTTPS deployment for live payments. Set `APP_ORIGIN` to its exact origin (scheme and hostname, without a path), and set `NODE_ENV=production`.
- In the Paystack dashboard, set the webhook URL to `https://YOUR_HOST/api/paystack/webhook`.
- Keep the Paystack secret key and `SESSION_SECRET` in the hosting provider's secret/environment-variable settings. Never place secret keys in `app.js`, `data.js`, or HTML.
- Test checkout, cancellation, failed payments, duplicate webhooks, and the return flow with Paystack test credentials before switching to live credentials.

## Before accepting live deposits

This starter includes basic email/password accounts but not email verification, password recovery, account administration, or withdrawal payouts. Add and review those operational controls before production. Use HTTPS, persistent SQLite storage (or migrate to a managed database for multi-instance hosting), backups, monitoring, and an appropriate account recovery process. Confirm all legal, licensing, consumer-protection, and Paystack requirements for accepting investment-related deposits in your jurisdiction.

Withdrawals are intentionally unavailable; this integration handles deposits only.
