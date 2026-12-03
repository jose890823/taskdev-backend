/**
 * Device login (OAuth 2.0 Device Authorization Grant, RFC 8628) — E2E suite.
 *
 * docs/panel-herdr-taskhub.md §6.1, RF-H12..H14, RNF-H06..H07, D-04.
 * Time-dependent states (expiry, polling interval) are reached by moving the
 * stored timestamps instead of waiting.
 */
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  AuthenticatedUser,
  authDelete,
  authGet,
  authPost,
  cleanupTestData,
  closeE2EApp,
  createE2EApp,
  createTestUser,
  getDataSource,
  getServer,
} from './helpers/e2e-setup';

interface CodeResponse {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  verificationUrlComplete: string;
  expiresIn: number;
  interval: number;
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  user: { id: string; email: string };
}

describe('Device login (e2e)', () => {
  let app: INestApplication;
  let alice: AuthenticatedUser;
  let bob: AuthenticatedUser;

  const server = () => getServer(app);
  const db = () => getDataSource();
  const token = (u: AuthenticatedUser) => u.tokens.accessToken;

  async function requestCode(
    body: Record<string, unknown> = { clientName: 'TaskBoard herdr @ test' },
  ): Promise<CodeResponse> {
    const res = await request(server())
      .post('/api/auth/device/code')
      .set('User-Agent', 'taskboard-tui/1.0')
      .send(body)
      .expect(200);
    return res.body.data as CodeResponse;
  }

  /** Lets the next poll through the interval check. */
  async function allowPoll(deviceCode: CodeResponse) {
    await db().query(
      `UPDATE device_authorizations SET "lastPolledAt" = now() - interval '1 hour'
        WHERE "userCode" = $1`,
      [deviceCode.userCode.replace('-', '')],
    );
  }

  function poll(code: CodeResponse) {
    return request(server())
      .post('/api/auth/device/token')
      .send({ deviceCode: code.deviceCode });
  }

  async function pollFresh(code: CodeResponse) {
    await allowPoll(code);
    return poll(code);
  }

  async function pollFreshExpect(code: CodeResponse, status: number) {
    await allowPoll(code);
    return poll(code).expect(status);
  }

  function approve(code: string, as: AuthenticatedUser = alice) {
    return authPost(app, '/api/auth/device/approve', token(as)).send({
      userCode: code,
    });
  }

  /** Full happy path: returns issued tokens. */
  async function signInDevice(
    as: AuthenticatedUser = alice,
    clientName = 'Panel',
  ): Promise<Tokens> {
    const code = await requestCode({ clientName });
    await approve(code.userCode, as).expect(200);
    const res = await pollFresh(code);
    expect(res.status).toBe(200);
    return res.body.data as Tokens;
  }

  beforeAll(async () => {
    app = await createE2EApp();
    alice = await createTestUser(app);
    bob = await createTestUser(app);
  }, 60000);

  afterAll(async () => {
    if (app) {
      await cleanupTestData();
      await closeE2EApp();
    }
  });

  // ─── Requesting a code ───────────────────────────────────────────

  describe('POST /auth/device/code', () => {
    it('returns a readable user code, a secret device code and the verification URL', async () => {
      const code = await requestCode();

      expect(code.userCode).toMatch(
        /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/,
      );
      expect(code.deviceCode.length).toBeGreaterThanOrEqual(43);
      expect(code.verificationUrl).toMatch(/\/device$/);
      expect(code.verificationUrlComplete).toBe(
        `${code.verificationUrl}?code=${code.userCode}`,
      );
      expect(code.expiresIn).toBe(600);
      expect(code.interval).toBe(5);
    });

    it('stores only the hash of the device code, and expires in 10 minutes', async () => {
      const code = await requestCode();
      const [row] = await db().query(
        `SELECT "deviceCodeHash", "expiresAt" - "createdAt" AS ttl, "clientName", "requestUserAgent"
           FROM device_authorizations WHERE "userCode" = $1`,
        [code.userCode.replace('-', '')],
      );
      expect(row.deviceCodeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.deviceCodeHash).not.toContain(code.deviceCode);
      const dump = JSON.stringify(
        await db().query('SELECT * FROM device_authorizations'),
      );
      expect(dump).not.toContain(code.deviceCode);
      expect(row.ttl.minutes ?? 0).toBeGreaterThanOrEqual(9);
      expect(row.clientName).toBe('TaskBoard herdr @ test');
      expect(row.requestUserAgent).toBe('taskboard-tui/1.0');
    });

    it('works without a client name and rejects bad bodies', async () => {
      await request(server())
        .post('/api/auth/device/code')
        .send({})
        .expect(200);
      await request(server())
        .post('/api/auth/device/code')
        .send({ clientName: 'x'.repeat(101) })
        .expect(400);
      await request(server())
        .post('/api/auth/device/code')
        .send({ other: 1 })
        .expect(400);
    });
  });

  // ─── Polling ─────────────────────────────────────────────────────

  describe('POST /auth/device/token', () => {
    it('answers authorization_pending until the user decides', async () => {
      const code = await requestCode();
      const res = await poll(code).expect(400);
      expect(res.body.error.code).toBe('authorization_pending');
    });

    it('answers slow_down when polled faster than the interval, and raises it by 5 s', async () => {
      const code = await requestCode();
      await poll(code).expect(400);
      const fast = await poll(code).expect(400);
      expect(fast.body.error.code).toBe('slow_down');
      expect(fast.body.error.details).toEqual({ interval: 10 });

      const again = await poll(code).expect(400);
      expect(again.body.error.details).toEqual({ interval: 15 });
    });

    it('answers invalid_grant for an unknown device code', async () => {
      const res = await request(server())
        .post('/api/auth/device/token')
        .send({ deviceCode: 'nope' })
        .expect(400);
      expect(res.body.error.code).toBe('invalid_grant');
      await request(server())
        .post('/api/auth/device/token')
        .send({})
        .expect(400);
    });

    it('answers expired_token after 10 minutes, even if approved', async () => {
      const code = await requestCode();
      await approve(code.userCode).expect(200);
      await db().query(
        `UPDATE device_authorizations SET "expiresAt" = now() - interval '1 second'
          WHERE "userCode" = $1`,
        [code.userCode.replace('-', '')],
      );
      const res = await pollFreshExpect(code, 400);
      expect(res.body.error.code).toBe('expired_token');
    });

    it('answers access_denied when the user denies', async () => {
      const code = await requestCode();
      await authPost(app, '/api/auth/device/deny', token(alice))
        .send({ userCode: code.userCode })
        .expect(200);
      const res = await pollFreshExpect(code, 400);
      expect(res.body.error.code).toBe('access_denied');
      // a decided code cannot be approved afterwards
      await approve(code.userCode).expect(404);
    });
  });

  // ─── Approval (admin /device) ────────────────────────────────────

  describe('approval', () => {
    it('shows which device asks for access before approving (RF-H13)', async () => {
      const code = await requestCode({ clientName: 'TaskBoard @ laptop' });
      const typed = code.userCode.toLowerCase().replace('-', ' ');
      const res = await authGet(
        app,
        `/api/auth/device/requests/${encodeURIComponent(typed)}`,
        token(alice),
      ).expect(200);
      expect(res.body.data).toMatchObject({
        userCode: code.userCode,
        clientName: 'TaskBoard @ laptop',
        requestUserAgent: 'taskboard-tui/1.0',
      });
      expect(res.body.data.requestIp).toBeTruthy();
      expect(res.body.data).not.toHaveProperty('deviceCodeHash');
    });

    it('requires a signed-in user', async () => {
      const code = await requestCode();
      await request(server())
        .post('/api/auth/device/approve')
        .send({ userCode: code.userCode })
        .expect(401);
      await request(server())
        .get(`/api/auth/device/requests/${code.userCode}`)
        .expect(401);
      // the device code itself is not a credential
      await request(server())
        .post('/api/auth/device/approve')
        .set('Authorization', `Bearer ${code.deviceCode}`)
        .send({ userCode: code.userCode })
        .expect(401);
    });

    it('returns 404 for unknown, malformed and expired codes', async () => {
      await approve('BCDF-GHJK', bob).expect(404);
      await approve('AAAA-1111', bob).expect(404);
      const code = await requestCode();
      await db().query(
        `UPDATE device_authorizations SET "expiresAt" = now() - interval '1 second'
          WHERE "userCode" = $1`,
        [code.userCode.replace('-', '')],
      );
      await approve(code.userCode, bob).expect(404);
    });

    it('limits wrong codes to 5 per user per 10 minutes (RNF-H07)', async () => {
      const victim = await createTestUser(app);
      const code = await requestCode();
      for (let i = 0; i < 5; i++) {
        await approve('ZZZZ-ZZZZ', victim).expect(404);
      }
      // even the right code is refused now
      const blocked = await approve(code.userCode, victim).expect(429);
      expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
      await authGet(
        app,
        `/api/auth/device/requests/${code.userCode}`,
        token(victim),
      ).expect(429);
      // other users are not affected
      await approve(code.userCode, alice).expect(200);
    });

    it('only one person decides a code', async () => {
      const code = await requestCode();
      await approve(code.userCode, alice).expect(200);
      await approve(code.userCode, bob).expect(404);
    });
  });

  // ─── Tokens ──────────────────────────────────────────────────────

  describe('issued tokens', () => {
    it('gives working tokens for the approving user, once (RF-H12)', async () => {
      const code = await requestCode();
      await approve(code.userCode, bob).expect(200);

      const res = await pollFreshExpect(code, 200);
      const tokens = res.body.data as Tokens;
      expect(tokens.tokenType).toBe('Bearer');
      expect(tokens.refreshToken.startsWith('thd_')).toBe(true);
      expect(tokens.user).toMatchObject({
        id: bob.user.id,
        email: bob.user.email,
      });

      const me = await authGet(app, '/api/auth/me', tokens.accessToken).expect(
        200,
      );
      expect(me.body.data.id).toBe(bob.user.id);

      const second = await pollFreshExpect(code, 400);
      expect(second.body.error.code).toBe('invalid_grant');
    });

    it('issues tokens to exactly one of two concurrent polls', async () => {
      const code = await requestCode();
      await approve(code.userCode).expect(200);
      await allowPoll(code);
      const results = await Promise.all([poll(code), poll(code)]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 400]);
    });

    it('does not sign the browser out (D-04): both sessions keep working', async () => {
      const device = await signInDevice(alice);

      // the browser refresh token from the password login still rotates
      const browser = await authPost(
        app,
        '/api/auth/refresh',
        alice.tokens.accessToken,
      )
        .send({ refreshToken: alice.tokens.refreshToken })
        .expect(200);
      alice.tokens = browser.body.data;

      // and the device refresh still works after the browser rotated
      await request(server())
        .post('/api/auth/device/refresh')
        .send({ refreshToken: device.refreshToken })
        .expect(200);
    });

    it('rejects a deactivated user even after approval', async () => {
      const carol = await createTestUser(app);
      const code = await requestCode();
      await approve(code.userCode, carol).expect(200);
      await db().query(`UPDATE users SET "isActive" = false WHERE id = $1`, [
        carol.user.id,
      ]);
      const res = await pollFreshExpect(code, 400);
      expect(res.body.error.code).toBe('invalid_grant');
    });
  });

  // ─── Refresh, sessions, logout ───────────────────────────────────

  describe('device sessions', () => {
    const refresh = (refreshToken: string) =>
      request(server()).post('/api/auth/device/refresh').send({ refreshToken });

    it('rotates the refresh token; the old one stops working', async () => {
      const first = await signInDevice();
      const res = await refresh(first.refreshToken).expect(200);
      const second = res.body.data as Tokens;
      expect(second.refreshToken).not.toBe(first.refreshToken);
      await authGet(app, '/api/auth/me', second.accessToken).expect(200);

      const reused = await refresh(first.refreshToken).expect(400);
      expect(reused.body.error.code).toBe('invalid_grant');
      await refresh(second.refreshToken).expect(200);
    });

    it('lets a refresh token be exchanged only once under concurrency', async () => {
      const tokens = await signInDevice();
      const results = await Promise.all([
        refresh(tokens.refreshToken),
        refresh(tokens.refreshToken),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    });

    it('rejects browser refresh tokens and garbage', async () => {
      for (const value of [alice.tokens.refreshToken, 'thd_nope', 'nope']) {
        const res = await refresh(value).expect(400);
        expect(res.body.error.code).toBe('invalid_grant');
      }
    });

    it('shows the panel session and lets the user revoke it (RF-H14)', async () => {
      const dave = await createTestUser(app);
      const tokens = await signInDevice(dave, 'TaskBoard @ revocable');

      const sessions = await authGet(
        app,
        '/api/auth/sessions',
        token(dave),
      ).expect(200);
      const list = sessions.body.data as { id: string; userAgent: string }[];
      const panel = list.find(
        (s) => s.userAgent === 'TaskHub device: TaskBoard @ revocable',
      );
      expect(panel).toBeDefined();

      await authDelete(
        app,
        `/api/auth/sessions/${panel!.id}`,
        token(dave),
      ).expect(200);
      const res = await refresh(tokens.refreshToken).expect(400);
      expect(res.body.error.code).toBe('invalid_grant');
    });

    it('rejects an expired device session', async () => {
      const tokens = await signInDevice();
      await db().query(
        `UPDATE active_sessions SET "expiresAt" = now() - interval '1 second'
          WHERE "userAgent" LIKE 'TaskHub device:%' AND "isActive" = true`,
      );
      await refresh(tokens.refreshToken).expect(400);
    });

    it('logs out the device', async () => {
      const tokens = await signInDevice();
      const res = await request(server())
        .post('/api/auth/device/logout')
        .send({ refreshToken: tokens.refreshToken })
        .expect(200);
      expect(res.body.data).toEqual({ revoked: true });
      await refresh(tokens.refreshToken).expect(400);

      const again = await request(server())
        .post('/api/auth/device/logout')
        .send({ refreshToken: tokens.refreshToken })
        .expect(200);
      expect(again.body.data).toEqual({ revoked: false });
    });
  });

  // ─── Abuse limits ────────────────────────────────────────────────

  describe('limits', () => {
    it('caps pending codes globally (spoofed IPs cannot fill the table)', async () => {
      await db().query(`DELETE FROM device_authorizations`);
      await db().query(
        `INSERT INTO device_authorizations ("deviceCodeHash", "userCode", "requestIp", "expiresAt")
         SELECT md5(i::text) || md5((i + 1)::text), lpad(i::text, 8, 'B'), '10.9.' || (i % 250) || '.' || (i / 250), now() + interval '10 minutes'
           FROM generate_series(1, 1000) AS i`,
      );
      const res = await request(server())
        .post('/api/auth/device/code')
        .send({})
        .expect(429);
      expect(res.body.error.code).toBe('TOO_MANY_REQUESTS');
    });

    it('removes requests that expired more than an hour ago', async () => {
      await db().query(`DELETE FROM device_authorizations`);
      await db().query(
        `INSERT INTO device_authorizations ("deviceCodeHash", "userCode", "expiresAt")
         VALUES (md5('old') || md5('old2'), 'BBBBBBBB', now() - interval '2 hours'),
                (md5('recent') || md5('recent2'), 'CCCCCCCC', now() - interval '10 minutes')`,
      );
      await request(server())
        .post('/api/auth/device/code')
        .send({})
        .expect(200);
      const rows: { userCode: string }[] = await db().query(
        `SELECT "userCode" FROM device_authorizations WHERE "userCode" IN ('BBBBBBBB', 'CCCCCCCC')`,
      );
      expect(rows.map((r) => r.userCode)).toEqual(['CCCCCCCC']);
    });

    it('rejects API keys and oversized codes on approval', async () => {
      await authPost(app, '/api/auth/device/approve', 'thk_not_a_jwt')
        .send({ userCode: 'BCDF-GHJK' })
        .expect(401);
      await approve('B'.repeat(21), bob).expect(400);
      await request(server())
        .post('/api/auth/device/token')
        .send({ deviceCode: 'x'.repeat(201) })
        .expect(400);
    });

    it('caps pending codes per IP at 20', async () => {
      await db().query(`DELETE FROM device_authorizations`);
      for (let i = 0; i < 20; i++) {
        await request(server())
          .post('/api/auth/device/code')
          .send({})
          .expect(200);
      }
      const res = await request(server())
        .post('/api/auth/device/code')
        .send({})
        .expect(429);
      expect(res.body.error.code).toBe('TOO_MANY_REQUESTS');
    });
  });
});
