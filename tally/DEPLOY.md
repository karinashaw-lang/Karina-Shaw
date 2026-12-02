# Deploying Tally for the pilot

About 30 minutes. You need four accounts; everything else is in this repo.

## 1. Database — Supabase (free plan is enough)

1. supabase.com → **New project** → name `tally`, region **East US (N. Virginia)**, save the database password.
2. **Connect** (top bar) → **Session pooler** → copy the URI. It looks like
   `postgresql://postgres.<ref>:<password>@aws-0-us-east-1.pooler.supabase.com:5432/postgres`
3. Append `?sslmode=require`. That's your `DATABASE_URL`.

Use the *session* pooler (port 5432): it works over IPv4. The server creates its tables
on first boot. Don't edit them through Supabase's table editor, because the ledger triggers
will reject it by design. Supabase pauses free projects after a week with no
activity; a running pilot keeps it awake.

## 2. Texts — Twilio

1. twilio.com → buy a phone number with SMS (US 10DLC registration is required to text
   US numbers; a toll-free number with verification is the quicker path for a pilot).
2. From the console: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and the number as `TWILIO_FROM` (E.164, e.g. `+15551234567`).

## 3. Market data — Polygon (Massive)

polygon.io → sign up → copy the API key into `POLYGON_API_KEY`. The free tier covers
end-of-day stock bars and crypto minute bars. The server checks the key at startup and
refuses to start with a bad one.

## 4. Host — Render (or any always-on Node host with HTTPS)

1. render.com → **New → Blueprint** → connect this GitHub repo. It reads `tally/render.yaml`.
2. Fill in the secret values it asks for:
   - `DATABASE_URL` (step 1)
   - `ADMIN_PHONES`: your number, E.164
   - Twilio (step 2) and Polygon (step 3)
   - `VAPID_SUBJECT`: `mailto:you@yourdomain.com`
3. Deploy. `OTP_SECRET` is generated for you; push keys are generated and stored in the database.

The Blueprint uses the **Starter** plan (paid, always on). The free plan sleeps when idle and
would miss the 3:45 push and the 4:00 resolution.

Fly.io, Railway or a VM work too: `docker build -t tally . && docker run --env-file .env -p 8787:8787 tally`.
Run exactly one instance.

## 5. First real day (before inviting anyone)

1. Open the site on your phone → **YOU** → sign in with the number in `ADMIN_PHONES` (a real text should arrive).
2. iPhone: Share → **Add to Home Screen**, open Tally from there, then **YOU → 3:45 alerts → Turn on**.
3. `#/admin` → check the next five questions in **Schedule**; replace any you don't like.
4. YOU → start your crew, copy the invite link.
5. At 3:45 PM ET: the push should arrive. Lock a call.
6. After 4:00 PM: your verdict should arrive. In `#/admin`, check the resolution's evidence
   line against the real close. If the feed is late, the day appears in the resolution queue
   after 45 minutes; resolve it there with a link to the official close.

If all six work, send invite links to your commissioners.
