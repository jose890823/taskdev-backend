import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { AuthService } from '../auth/auth.service';
import { User } from '../auth/entities/user.entity';
import { ActiveSession } from '../security/entities/active-session.entity';
import { ActiveSessionService } from '../security/services/active-session.service';
import {
  DeviceAuthorization,
  DeviceAuthorizationStatus,
} from './entities/device-authorization.entity';
import {
  DEVICE_REFRESH_TOKEN_PREFIX,
  formatUserCode,
  generateDeviceCode,
  generateDeviceRefreshToken,
  generateUserCode,
  hashToken,
  normalizeUserCode,
} from './utils/device-code.util';

/** RF-H12: a device code lives 10 minutes. */
export const DEVICE_CODE_TTL_SECONDS = 600;
export const DEFAULT_POLL_INTERVAL_SECONDS = 5;
/** RFC 8628 §3.5: each slow_down adds 5 seconds to the interval. */
export const SLOW_DOWN_INCREMENT_SECONDS = 5;
/** RNF-H07: wrong user codes allowed per user and window. */
export const MAX_USER_CODE_FAILURES = 5;
export const USER_CODE_FAILURE_WINDOW_MS = 10 * 60 * 1000;
/** Pending requests one IP may hold at once. */
export const MAX_PENDING_CODES_PER_IP = 20;
/**
 * Pending requests overall. req.ip trusts one proxy hop, so a client that can
 * spoof X-Forwarded-For bypasses the per-IP cap; this one still bounds the table.
 */
export const MAX_PENDING_CODES_TOTAL = 1000;
/** Requests expired longer than this are deleted on the next code request. */
export const EXPIRED_RETENTION_MS = 60 * 60 * 1000;
export const DEVICE_SESSION_LABEL_PREFIX = 'TaskHub device: ';

export interface DeviceCodeResponse {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  verificationUrlComplete: string;
  expiresIn: number;
  interval: number;
}

export interface DeviceTokensResponse {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  user: Pick<User, 'id' | 'email' | 'firstName' | 'lastName'>;
}

export interface DeviceRequestView {
  userCode: string;
  clientName: string | null;
  requestIp: string | null;
  requestUserAgent: string | null;
  createdAt: Date;
  expiresAt: Date;
}

/** RFC 8628 §3.5 / RFC 6749 §5.2 error, inside the standard envelope. */
function oauthError(
  code:
    | 'authorization_pending'
    | 'slow_down'
    | 'access_denied'
    | 'expired_token'
    | 'invalid_grant',
  message: string,
  extra: Record<string, unknown> = {},
): BadRequestException {
  return new BadRequestException({ code, message, ...extra });
}

@Injectable()
export class DeviceAuthService {
  private readonly logger = new Logger(DeviceAuthService.name);
  /** userId -> timestamps of wrong user codes (single-instance window). */
  private readonly userCodeFailures = new Map<string, number[]>();

  constructor(
    @InjectRepository(DeviceAuthorization)
    private readonly deviceRepository: Repository<DeviceAuthorization>,
    @InjectRepository(ActiveSession)
    private readonly sessionRepository: Repository<ActiveSession>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly authService: AuthService,
    private readonly activeSessionService: ActiveSessionService,
    private readonly configService: ConfigService,
  ) {}

  // ─── Device side ─────────────────────────────────────────────────

  async requestCode(
    clientName: string | undefined,
    ip: string,
    userAgent: string | null,
  ): Promise<DeviceCodeResponse> {
    const now = new Date();
    // Expired requests are useless; keep the table small.
    await this.deviceRepository.delete({
      expiresAt: LessThan(new Date(now.getTime() - EXPIRED_RETENTION_MS)),
    });

    const { total, fromIp } = (await this.deviceRepository
      .createQueryBuilder('d')
      .select('COUNT(*)::int', 'total')
      .addSelect('(COUNT(*) FILTER (WHERE d.requestIp = :ip))::int', 'fromIp')
      .where('d.status = :status', {
        status: DeviceAuthorizationStatus.PENDING,
      })
      .andWhere('d.expiresAt > :now', { now })
      .setParameter('ip', ip)
      .getRawOne<{ total: number; fromIp: number }>()) ?? {
      total: 0,
      fromIp: 0,
    };
    if (
      fromIp >= MAX_PENDING_CODES_PER_IP ||
      total >= MAX_PENDING_CODES_TOTAL
    ) {
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          message:
            'Demasiadas solicitudes de acceso pendientes. Espera unos minutos.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const deviceCode = generateDeviceCode();
    const name = clientName?.trim() || null;
    const saved = await this.saveWithUniqueUserCode({
      deviceCodeHash: hashToken(deviceCode),
      clientName: name,
      requestIp: ip.slice(0, 45),
      requestUserAgent: userAgent ? userAgent.slice(0, 500) : null,
      status: DeviceAuthorizationStatus.PENDING,
      interval: DEFAULT_POLL_INTERVAL_SECONDS,
      expiresAt: new Date(now.getTime() + DEVICE_CODE_TTL_SECONDS * 1000),
    });

    const userCode = formatUserCode(saved.userCode);
    const verificationUrl = `${this.frontendUrl()}/device`;
    return {
      deviceCode,
      userCode,
      verificationUrl,
      verificationUrlComplete: `${verificationUrl}?code=${userCode}`,
      expiresIn: DEVICE_CODE_TTL_SECONDS,
      interval: DEFAULT_POLL_INTERVAL_SECONDS,
    };
  }

  async pollToken(
    deviceCode: string,
    ip: string,
  ): Promise<DeviceTokensResponse> {
    const request = await this.deviceRepository.findOne({
      where: { deviceCodeHash: hashToken(deviceCode) },
    });
    if (!request || request.status === DeviceAuthorizationStatus.CONSUMED) {
      throw oauthError('invalid_grant', 'Codigo de dispositivo no valido');
    }
    const now = new Date();
    if (now >= request.expiresAt) {
      throw oauthError('expired_token', 'El codigo vencio, pide uno nuevo');
    }
    if (request.status === DeviceAuthorizationStatus.DENIED) {
      throw oauthError('access_denied', 'El usuario rechazo el acceso');
    }

    const tooSoon =
      request.lastPolledAt !== null &&
      now.getTime() - request.lastPolledAt.getTime() < request.interval * 1000;
    if (tooSoon) {
      const interval = request.interval + SLOW_DOWN_INCREMENT_SECONDS;
      await this.deviceRepository.update(request.id, {
        interval,
        lastPolledAt: now,
      });
      throw oauthError(
        'slow_down',
        `Consulta cada ${interval} segundos como minimo`,
        { interval },
      );
    }
    await this.deviceRepository.update(request.id, { lastPolledAt: now });

    if (request.status === DeviceAuthorizationStatus.PENDING) {
      throw oauthError(
        'authorization_pending',
        'Esperando que el usuario apruebe el acceso',
      );
    }

    // APPROVED: consume atomically so two polls never both get tokens (RF-H12).
    const consumed = await this.deviceRepository.update(
      { id: request.id, status: DeviceAuthorizationStatus.APPROVED },
      { status: DeviceAuthorizationStatus.CONSUMED },
    );
    if (!consumed.affected) {
      throw oauthError('invalid_grant', 'Codigo de dispositivo no valido');
    }
    const user = await this.findActiveUser(request.userId);
    this.logger.log(`Device login approved for user ${user.id}`);
    return this.issueTokens(user, this.sessionLabel(request.clientName), ip);
  }

  async refresh(
    refreshToken: string,
    ip: string,
  ): Promise<DeviceTokensResponse> {
    if (!refreshToken.startsWith(DEVICE_REFRESH_TOKEN_PREFIX)) {
      throw oauthError('invalid_grant', 'Refresh token no valido');
    }
    // Rotation: deactivate the old session in the same statement that checks
    // it, so a token can be exchanged only once even under concurrency.
    const result: unknown = await this.sessionRepository
      .createQueryBuilder()
      .update(ActiveSession)
      .set({ isActive: false })
      .where('"refreshTokenHash" = :hash', { hash: hashToken(refreshToken) })
      .andWhere('"isActive" = true')
      .andWhere('"expiresAt" > :now', { now: new Date() })
      .returning(['userId', 'userAgent'])
      .execute();
    const rows = (result as { raw: { userId: string; userAgent: string }[] })
      .raw;
    if (rows.length === 0) {
      throw oauthError('invalid_grant', 'Refresh token no valido o revocado');
    }
    const user = await this.findActiveUser(rows[0].userId);
    return this.issueTokens(user, rows[0].userAgent, ip);
  }

  async logout(refreshToken: string): Promise<{ revoked: boolean }> {
    if (!refreshToken.startsWith(DEVICE_REFRESH_TOKEN_PREFIX)) {
      return { revoked: false };
    }
    const result = await this.sessionRepository.update(
      { refreshTokenHash: hashToken(refreshToken), isActive: true },
      { isActive: false },
    );
    return { revoked: (result.affected ?? 0) > 0 };
  }

  // ─── User side (admin /device) ───────────────────────────────────

  async lookup(userCode: string, user: User): Promise<DeviceRequestView> {
    const request = await this.findPendingForUser(userCode, user);
    return this.toView(request);
  }

  async approve(userCode: string, user: User): Promise<DeviceRequestView> {
    return this.decide(userCode, user, DeviceAuthorizationStatus.APPROVED);
  }

  async deny(userCode: string, user: User): Promise<DeviceRequestView> {
    return this.decide(userCode, user, DeviceAuthorizationStatus.DENIED);
  }

  // ─── Helpers ─────────────────────────────────────────────────────

  private async decide(
    userCode: string,
    user: User,
    status: DeviceAuthorizationStatus,
  ): Promise<DeviceRequestView> {
    const request = await this.findPendingForUser(userCode, user);
    const result = await this.deviceRepository.update(
      { id: request.id, status: DeviceAuthorizationStatus.PENDING },
      { status, userId: user.id, decidedAt: new Date() },
    );
    if (!result.affected) {
      // decided by someone else in between
      throw new NotFoundException('Codigo no valido o vencido');
    }
    this.logger.log(`Device request ${request.id} ${status} by ${user.id}`);
    return this.toView(request);
  }

  private async findPendingForUser(
    userCode: string,
    user: User,
  ): Promise<DeviceAuthorization> {
    this.assertUserCodeAttemptsLeft(user.id);
    const code = normalizeUserCode(userCode);
    const request = code
      ? await this.deviceRepository.findOne({
          where: { userCode: code, status: DeviceAuthorizationStatus.PENDING },
        })
      : null;
    if (!request || new Date() >= request.expiresAt) {
      this.recordUserCodeFailure(user.id);
      throw new NotFoundException('Codigo no valido o vencido');
    }
    this.userCodeFailures.delete(user.id);
    return request;
  }

  private assertUserCodeAttemptsLeft(userId: string): void {
    const recent = this.recentFailures(userId);
    if (recent.length >= MAX_USER_CODE_FAILURES) {
      const waitMs = recent[0] + USER_CODE_FAILURE_WINDOW_MS - Date.now();
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          message: 'Demasiados codigos incorrectos. Espera unos minutos.',
          waitSeconds: Math.ceil(waitMs / 1000),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private recordUserCodeFailure(userId: string): void {
    this.userCodeFailures.set(userId, [
      ...this.recentFailures(userId),
      Date.now(),
    ]);
  }

  /** Failures inside the window; drops stale entries so the map stays small. */
  private recentFailures(userId: string): number[] {
    const since = Date.now() - USER_CODE_FAILURE_WINDOW_MS;
    const recent = (this.userCodeFailures.get(userId) ?? []).filter(
      (t) => t > since,
    );
    if (recent.length === 0) this.userCodeFailures.delete(userId);
    return recent;
  }

  private async saveWithUniqueUserCode(
    data: Partial<DeviceAuthorization>,
  ): Promise<DeviceAuthorization> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.deviceRepository.save(
          this.deviceRepository.create({
            ...data,
            userCode: generateUserCode(),
          }),
        );
      } catch (error) {
        const isUniqueViolation = (error as { code?: string }).code === '23505';
        if (!isUniqueViolation || attempt >= 2) throw error;
      }
    }
  }

  private async issueTokens(
    user: User,
    sessionLabel: string,
    ip: string,
  ): Promise<DeviceTokensResponse> {
    const accessToken = await this.authService.issueAccessToken(user);
    const refreshToken = generateDeviceRefreshToken();
    await this.activeSessionService.createSession(
      user.id,
      refreshToken,
      ip.slice(0, 45),
      sessionLabel,
    );
    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
      },
    };
  }

  private async findActiveUser(userId: string | null): Promise<User> {
    const user = userId
      ? await this.userRepository.findOne({ where: { id: userId } })
      : null;
    if (!user || !user.isActive) {
      throw oauthError('invalid_grant', 'Usuario no valido');
    }
    return user;
  }

  private sessionLabel(clientName: string | null): string {
    return `${DEVICE_SESSION_LABEL_PREFIX}${clientName ?? 'dispositivo'}`;
  }

  private frontendUrl(): string {
    const url =
      this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:3000';
    return url.split(',')[0].trim().replace(/\/+$/, '');
  }

  private toView(request: DeviceAuthorization): DeviceRequestView {
    return {
      userCode: formatUserCode(request.userCode),
      clientName: request.clientName,
      requestIp: request.requestIp,
      requestUserAgent: request.requestUserAgent,
      createdAt: request.createdAt,
      expiresAt: request.expiresAt,
    };
  }
}
