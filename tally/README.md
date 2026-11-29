# Tally — MVP

One call a day. Write down what people say will happen. Check if it did.

Built from *Tally MVP Build Spec v2.0*: React + TypeScript + Vite + Tailwind on the front,
Hono + Postgres on the back, web push, phone sign-in, real end-of-day market data.

## Run it

```bash
npm install
npm run dev        # API in demo mode (embedded Postgres in ./data) + Vite on :5173
npm test           # domain + API tests (embedded Postgres)
TEST_DATABASE_URL=postgres://… npm test   # same suite against a real Postgres (it wipes that DB)
```

`npm run dev` starts a **demo server**: a simulated crew ("The Tape Readers", invite
`TAPE-7Q2K`) with 30 days of history, a movable clock (the *Demo lever* on TODAY), and
admin rights for everyone. Without Twilio, the SMS code is shown on screen.

## Production

```bash
cp .env.example .env    # fill in DATABASE_URL, OTP_SECRET, ADMIN_PHONES, Twilio, Polygon
npm run build && npm start          # or: docker build -t tally . && docker run --env-file .env -p 8787:8787 tally
```

One Node process serves the app and the API and runs the scheduler (every 5 s:
schedule → resolve → push). Put it behind HTTPS (cookies are `Secure`, and push and the
service worker need HTTPS). Set `TRUST_PROXY=1` behind a load balancer.

The server refuses to start in production without Twilio, `OTP_SECRET` and a Polygon key.
Run **one** instance: the ledger is already safe across instances (Postgres advisory lock),
but the OTP rate limiter and feed cache live in memory.

**Before the pilot:** set `ADMIN_PHONES`, sign in with that phone, and check the *Schedule*
in `#/admin`. The rotation pre-fills the next five market days; replace any question up
to 3:45 PM ET on its day. Update the NYSE holiday list in `src/domain/time.ts` each year.

## How it fits together

| Path | What |
|---|---|
| `src/domain/` | Framework-free rules, shared by client and server: ledger (lock rules, window, question freeze, resolution, corrections, appeals, audit), resolution engine, scoring and streaks, reveal projection, metrics, NYSE calendar |
| `server/schema.sql` | Tables plus **triggers that make entries, resolutions and the audit log append-only**, and freeze a question once anyone has locked against it |
| `server/repo.ts` | Loads the ledger; writes exactly what each domain operation appended |
| `server/engine.ts` | Serialised read → apply → persist (advisory lock); scheduler tick; idempotent pushes (3:45 drop, verdicts, corrections) |
| `server/vm.ts` | **What a viewer may see.** Picks are stripped server-side until you lock; readings until 4:00 PM |
| `server/app.ts` | HTTP API: auth, lock, nudge, appeals, crews, push, admin, demo |
| `server/auth.ts`, `sms.ts` | Phone + 6-digit SMS code (hashed, 10 min, 5 attempts, 5 sends/h per phone, per-IP cap) → 90-day httpOnly session |
| `server/feed.ts` | Polygon: daily bars for stocks and ETFs; the 4:00 PM ET minute for BTC and ETH. Mock feed for dev |
| `server/push.ts`, `public/sw.js` | Web push (VAPID). On iPhone, push works only after *Add to Home Screen* |
| `src/screens`, `src/ui` | TODAY, RECEIPTS, YOU, Admin, invite landing, verdict moment, share cards |

### Resolution rules

- **Stocks/ETFs:** `close>open` (green day) and `outperform` (daily return vs a benchmark, close vs previous close) use the official daily bar.
- **Crypto:** only `close>prevClose`: the 4:00 PM ET price vs 4:00 PM ET the previous calendar day.
- No bar within `RESOLVE_GRACE_MIN` of 4:00 PM → the day lands in the admin queue for a manual resolve with written evidence.
- Corrections keep every prior resolution, need a written reason, close open appeals, re-score everyone, and push "Corrected:" to the people affected.
- NYSE holidays **and early-close days** have no question (the close would be known before 3:45).
