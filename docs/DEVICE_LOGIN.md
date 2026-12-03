# Device login (RFC 8628)

Sign-in for terminal clients such as the herdr TaskBoard panel: the terminal shows a short code, the user approves it in the admin (`/device`) while already signed in. Design: `docs/panel-herdr-taskhub.md` §6.1 in the monorepo root. Swagger tag: **Device login**.

## Flow

1. Terminal: `POST /api/auth/device/code` with optional `{ "clientName": "TaskBoard herdr @ laptop" }` →
   `{ deviceCode, userCode: "WDJB-MJHT", verificationUrl, verificationUrlComplete, expiresIn: 600, interval: 5 }`.
   Show `userCode` and `verificationUrl`; keep `deviceCode` secret.
2. Browser (signed in): `GET /api/auth/device/requests/:userCode` shows the requesting device, then `POST /api/auth/device/approve` or `/deny` with `{ "userCode" }`. Codes are case-insensitive; spaces and dashes are ignored.
3. Terminal polls `POST /api/auth/device/token` with `{ "deviceCode" }` every `interval` seconds:

| Response | Meaning | Terminal does |
|---|---|---|
| 200 `{ accessToken, refreshToken, tokenType, user }` | Approved | Store tokens, stop polling |
| 400 `error.code = authorization_pending` | Not decided yet | Keep polling |
| 400 `slow_down`, `error.details.interval` | Polled too fast | Use the new interval |
| 400 `access_denied` | User denied | Stop |
| 400 `expired_token` | 10 minutes passed | Start again |
| 400 `invalid_grant` | Unknown or already used code | Start again |

4. `accessToken` is a normal JWT (`Authorization: Bearer`). Renew with `POST /api/auth/device/refresh` `{ "refreshToken" }` (rotation: the old refresh token stops working). Sign out with `POST /api/auth/device/logout`.

## Rules

- A device code lasts 10 minutes and yields tokens once; only its SHA-256 is stored.
- User codes: 8 letters from `BCDFGHJKLMNPQRSTVWXZ` (no vowels, no 0/O/1/I).
- A user gets 5 wrong user codes per 10 minutes (then 429). One IP may hold 20 pending requests and the whole system 1000; requests expired for over an hour are deleted.
- Device refresh tokens (`thd_…`) are opaque and stored hashed in `active_sessions`, labelled `TaskHub device: <clientName>`. They appear in `GET /api/auth/sessions` and are revoked with `DELETE /api/auth/sessions/:id`.
- Device sessions are independent of the browser login: signing in on a device does not sign the browser out, and `/api/auth/refresh` (browser) does not accept device tokens nor vice versa.
- The per-user session limit (`max_sessions_per_user`, default 5) counts device sessions too: the oldest sessions are revoked when exceeded.
- API keys keep working for the MCP and automations (D-04).

## Database

Migration `1766000000000-CreateDeviceAuthorizations` creates `device_authorizations`. It matches TypeORM `synchronize` output exactly (`schema:log` clean after `migration:run`).
