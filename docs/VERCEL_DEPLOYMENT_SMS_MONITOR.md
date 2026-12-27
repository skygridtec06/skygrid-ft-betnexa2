# Vercel pause SMS monitor

The GitHub Actions workflow checks both production Vercel projects every five minutes. It sends one TextSMS alert when it detects an explicit payment-required response, a Vercel billing/suspension message, or an explicit paused project state. It does not treat an ordinary outage or an unrelated authorization error as a billing pause.

The monitor runs in GitHub Actions rather than Vercel, so it remains independent if a Vercel project is paused. The SMS is sent directly through TextSMS.

## Required GitHub Actions secrets

Add these repository secrets under **Settings → Secrets and variables → Actions → New repository secret**:

- `VERCEL_API_TOKEN` — a Vercel API token with read access to both production projects.
- `TEXTSMS_API_KEY` — the existing TextSMS API key.
- `TEXTSMS_PARTNER_ID` — the existing TextSMS partner ID.
- `TEXTSMS_SHORTCODE` — the configured TextSMS sender ID.
- `ADMIN_SMS_PHONE` — the existing admin alert phone number.

Do not commit these values or place them in workflow files. The repository Actions token stores the alert state automatically, so repeated checks during one pause do not send repeated messages. After the projects return to active, the state resets and a later pause will trigger a new alert.

After adding the secrets, run the workflow once from **Actions → Vercel billing pause SMS monitor → Run workflow** to verify configuration.

## Limits

The Vercel API does not expose a documented universal billing-pause webhook. The monitor therefore alerts only when Vercel’s API or production response explicitly indicates a payment or pause condition. If Vercel starts returning a generic error without a billing/pause signal, the workflow reports a failed check but does not mislabel it as a billing pause or send an SMS.