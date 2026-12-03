import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Optional,
  Inject,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { randomInt, randomBytes, timingSafeEqual } from 'crypto';
import * as bcrypt from 'bcrypt';
import { User, UserRole } from './entities/user.entity';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { RequestChangePasswordDto } from './dto/request-change-password.dto';
import { ConfirmChangePasswordDto } from './dto/confirm-change-password.dto';
import { JwtPayload } from './strategies/jwt.strategy';
import { JwtRefreshPayload } from './strategies/jwt-refresh.strategy';
import { UserActivityService } from '../users/services/user-activity.service';
import { ActivityType } from '../users/entities/user-activity.entity';
import { LoginAttemptService } from '../security/services/login-attempt.service';
import { ActiveSessionService } from '../security/services/active-session.service';
import { LoginFailureReason } from '../security/entities/login-attempt.entity';

/**
 * Interfaz mínima que expone el EmailService opcional para AuthService.
 * El módulo de email es opcional — puede no existir en todos los entornos.
 */
interface IEmailService {
  isAvailable(): boolean;
  sendOtpEmail(opts: {
    to: string;
    firstName?: string;
    otpCode: string;
    expirationMinutes: number;
  }): Promise<{ success: boolean; messageId?: string; error?: string }>;
  sendPasswordResetEmail(opts: {
    to: string;
    firstName?: string;
    resetUrl: string;
  }): Promise<{ success: boolean; messageId?: string; error?: string }>;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    private jwtService: JwtService,
    private configService: ConfigService,
    private userActivityService: UserActivityService,
    private loginAttemptService: LoginAttemptService,
    private activeSessionService: ActiveSessionService,
    private dataSource: DataSource,
    @Optional() @Inject('EmailService') private emailService?: IEmailService,
  ) {
    if (this.emailService) {
      this.logger.log('✅ EmailService disponible en AuthService');
    } else {
      this.logger.warn(
        '⚠️  EmailService no disponible — OTPs solo se entregarán en modo desarrollo',
      );
    }
    this.logger.log(
      '✅ Security services (LoginAttempt, ActiveSession) integrados',
    );
  }

  /**
   * REGISTRO: Crear nuevo usuario con OTP
   */
  async register(registerDto: RegisterDto) {
    const { email, password, firstName, lastName, phone } = registerDto;

    // Verificar si el email ya existe (incluyendo usuarios soft-deleted)
    const existingUser = await this.userRepository.findOne({
      where: { email },
      withDeleted: true, // Incluir usuarios eliminados
    });

    if (existingUser) {
      // Si el usuario existe y NO está eliminado, rechazar
      if (!existingUser.deletedAt) {
        throw new ConflictException('El email ya está registrado');
      }

      // Si el usuario está soft-deleted, anonymize the old record to free the email
      // but preserve audit trail. Wrapped in a transaction for consistency.
      this.logger.log(
        `🔄 Anonymizing soft-deleted user with email ${email} to allow new registration`,
      );
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        await queryRunner.manager.update(User, existingUser.id, {
          email: `deleted_${existingUser.id}@anonymized.local`,
        });
        await queryRunner.commitTransaction();
      } catch (error) {
        await queryRunner.rollbackTransaction();
        throw error;
      } finally {
        await queryRunner.release();
      }
    }

    // Hash del password
    const hashedPassword = await this.hashPassword(password);

    // Generar OTP
    const otpCode = this.generateOtp();
    const otpExpiresAt = this.getOtpExpirationDate();

    // Crear usuario con rol USER por defecto
    const user = this.userRepository.create({
      email,
      password: hashedPassword,
      firstName,
      lastName,
      phone,
      roles: [UserRole.USER],
      otpCode,
      otpExpiresAt,
      otpAttempts: 0,
      emailVerified: false,
      phoneVerified: false,
      isActive: true,
    });

    await this.userRepository.save(user);

    // Enviar OTP por email (si EmailService está disponible)
    if (this.emailService && this.emailService.isAvailable()) {
      try {
        this.logger.log(`📧 Iniciando envío de OTP a ${email}...`);
        const emailResult = await this.emailService.sendOtpEmail({
          to: email,
          firstName,
          otpCode,
          expirationMinutes: parseInt(
            this.configService.get<string>('OTP_EXPIRATION_MINUTES', '10'),
            10,
          ),
        });
        if (emailResult.success) {
          this.logger.log(
            `✅ OTP enviado exitosamente a ${email} (messageId: ${emailResult.messageId})`,
          );
        } else {
          this.logger.warn(
            `⚠️ OTP no enviado a ${email}: ${emailResult.error}`,
          );
        }
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.error(`❌ Error enviando OTP por email a ${email}: ${msg}`);
        // No lanzamos error, el sistema sigue funcionando
      }
    } else {
      // Sin EmailService — en dev mostrar OTP en logs, en prod NUNCA
      if (process.env.NODE_ENV !== 'production') {
        this.logger.warn(
          `[DEV] OTP generado para ${email}: ${otpCode} — EmailService no disponible`,
        );
      } else {
        this.logger.error(
          `❌ EmailService no disponible en producción — OTP para ${email} NO puede ser entregado. Configure el servicio de email.`,
        );
      }
    }

    // Retornar usuario sin información sensible
    const {
      password: _password,
      otpCode: _otpCode,
      ...userWithoutSensitive
    } = user;

    return {
      user: userWithoutSensitive,
      message:
        'Usuario registrado exitosamente. Por favor verifica tu email con el código OTP enviado.',
    };
  }

  /**
   * VERIFICAR EMAIL: Validar OTP y activar cuenta
   */
  async verifyEmail(verifyEmailDto: VerifyEmailDto) {
    const { email, otpCode } = verifyEmailDto;

    const user = await this.userRepository.findOne({ where: { email } });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    if (user.emailVerified) {
      throw new BadRequestException('El email ya ha sido verificado');
    }

    // Verificar número máximo de intentos
    const maxAttempts = parseInt(
      this.configService.get<string>('OTP_MAX_ATTEMPTS', '3'),
      10,
    );
    if (user.hasReachedMaxOtpAttempts(maxAttempts)) {
      throw new BadRequestException(
        'Has excedido el número máximo de intentos. Solicita un nuevo código OTP.',
      );
    }

    // Verificar si el OTP ha expirado
    if (user.isOtpExpired()) {
      throw new BadRequestException(
        'El código OTP ha expirado. Solicita uno nuevo.',
      );
    }

    // Verificar el código OTP (timing-safe comparison to prevent timing attacks)
    const isOtpValid =
      user.otpCode != null &&
      otpCode != null &&
      Buffer.byteLength(String(user.otpCode)) ===
        Buffer.byteLength(String(otpCode)) &&
      timingSafeEqual(
        Buffer.from(String(user.otpCode)),
        Buffer.from(String(otpCode)),
      );

    if (!isOtpValid) {
      // Incrementar intentos fallidos
      user.otpAttempts += 1;
      await this.userRepository.save(user);

      const attemptsLeft = maxAttempts - user.otpAttempts;
      throw new BadRequestException(
        `Código OTP incorrecto. Te quedan ${attemptsLeft} intento(s).`,
      );
    }

    // Verificación exitosa
    user.emailVerified = true;
    user.otpCode = null;
    user.otpExpiresAt = null;
    user.otpAttempts = 0;
    await this.userRepository.save(user);

    // Registrar actividad de verificación de email
    await this.userActivityService.logActivity({
      userId: user.id,
      activityType: ActivityType.EMAIL_VERIFIED,
      description: `Email verificado exitosamente`,
    });

    this.logger.log(`✅ Email verificado para usuario: ${email}`);

    return {
      success: true,
      message: 'Email verificado exitosamente. Ya puedes iniciar sesión.',
    };
  }

  /**
   * REENVIAR OTP: Generar y enviar nuevo código
   */
  async resendOtp(resendOtpDto: ResendOtpDto) {
    const { email } = resendOtpDto;

    const user = await this.userRepository.findOne({ where: { email } });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    if (user.emailVerified) {
      throw new BadRequestException('El email ya ha sido verificado');
    }

    // Generar nuevo OTP
    const otpCode = this.generateOtp();
    const otpExpiresAt = this.getOtpExpirationDate();

    user.otpCode = otpCode;
    user.otpExpiresAt = otpExpiresAt;
    user.otpAttempts = 0; // Resetear intentos
    await this.userRepository.save(user);

    // Enviar OTP por email (si EmailService está disponible)
    if (this.emailService && this.emailService.isAvailable()) {
      try {
        this.logger.log(`📧 Iniciando reenvío de OTP a ${email}...`);
        const emailResult = await this.emailService.sendOtpEmail({
          to: email,
          firstName: user.firstName,
          otpCode,
          expirationMinutes: parseInt(
            this.configService.get<string>('OTP_EXPIRATION_MINUTES', '10'),
            10,
          ),
        });
        if (emailResult.success) {
          this.logger.log(
            `✅ OTP reenviado exitosamente a ${email} (messageId: ${emailResult.messageId})`,
          );
        } else {
          this.logger.warn(
            `⚠️ OTP no reenviado a ${email}: ${emailResult.error}`,
          );
        }
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `❌ Error reenviando OTP por email a ${email}: ${msg}`,
        );
      }
    } else {
      if (process.env.NODE_ENV !== 'production') {
        this.logger.warn(
          `[DEV] Nuevo OTP generado para ${email}: ${otpCode} — EmailService no disponible`,
        );
      } else {
        this.logger.error(
          `❌ EmailService no disponible en producción — OTP de reenvío para ${email} NO puede ser entregado.`,
        );
      }
    }

    return {
      message: 'Nuevo código OTP enviado a tu email.',
    };
  }

  /**
   * LOGIN: Autenticar usuario y generar tokens
   * Integrado con sistema de seguridad (rate limiting, bloqueo de IPs, tracking de intentos)
   */
  async login(loginDto: LoginDto, ipAddress?: string, userAgent?: string) {
    const { email, password } = loginDto;
    const ip = ipAddress || '0.0.0.0';
    const ua = userAgent || null;

    // Verificar si la IP puede intentar login (rate limiting y bloqueo)
    const canAttempt = await this.loginAttemptService.canAttemptLogin(ip);
    if (!canAttempt.allowed) {
      // Registrar intento bloqueado
      await this.loginAttemptService.recordFailure(
        email,
        ip,
        ua,
        canAttempt.waitSeconds
          ? LoginFailureReason.RATE_LIMITED
          : LoginFailureReason.IP_BLOCKED,
      );

      if (canAttempt.waitSeconds) {
        throw new ForbiddenException({
          message: `Demasiados intentos. Espera ${canAttempt.waitSeconds} segundos.`,
          code: 'RATE_LIMITED',
          waitSeconds: canAttempt.waitSeconds,
        });
      }
      throw new ForbiddenException({
        message:
          'Tu IP ha sido bloqueada temporalmente por actividad sospechosa.',
        code: 'IP_BLOCKED',
      });
    }

    // Buscar usuario
    const user = await this.userRepository.findOne({ where: { email } });

    if (!user) {
      // Registrar intento fallido - usuario no existe
      await this.loginAttemptService.recordFailure(
        email,
        ip,
        ua,
        LoginFailureReason.INVALID_EMAIL,
      );
      throw new UnauthorizedException('Credenciales inválidas');
    }

    // Verificar que el email esté verificado
    if (!user.emailVerified) {
      await this.loginAttemptService.recordFailure(
        email,
        ip,
        ua,
        LoginFailureReason.EMAIL_NOT_VERIFIED,
        user.id,
      );
      throw new UnauthorizedException(
        'Debes verificar tu email antes de iniciar sesión',
      );
    }

    // Verificar que el usuario esté activo
    if (!user.isActive) {
      await this.loginAttemptService.recordFailure(
        email,
        ip,
        ua,
        LoginFailureReason.ACCOUNT_INACTIVE,
        user.id,
      );
      throw new UnauthorizedException('Tu cuenta ha sido desactivada');
    }

    // Verificar password
    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      // Registrar intento fallido - password incorrecto
      const result = await this.loginAttemptService.recordFailure(
        email,
        ip,
        ua,
        LoginFailureReason.INVALID_PASSWORD,
        user.id,
      );

      // Advertir si está cerca del bloqueo
      if (result.shouldBlock) {
        throw new UnauthorizedException({
          message:
            'Credenciales inválidas. Tu IP ha sido bloqueada por múltiples intentos fallidos.',
          code: 'BLOCKED',
        });
      }

      throw new UnauthorizedException('Credenciales inválidas');
    }

    // Generar tokens
    const accessToken = await this.generateAccessToken(user);
    const refreshToken = await this.generateRefreshToken(user);

    // Guardar refresh token hasheado
    const hashedRefreshToken = await this.hashPassword(refreshToken);
    const refreshTokenExpiresAt = this.getRefreshTokenExpirationDate();

    user.refreshToken = hashedRefreshToken;
    user.refreshTokenExpiresAt = refreshTokenExpiresAt;
    user.lastLoginAt = new Date();
    await this.userRepository.save(user);

    // Registrar intento exitoso
    await this.loginAttemptService.recordSuccess(email, ip, ua, user.id);

    // Crear sesión activa
    await this.activeSessionService.createSession(
      user.id,
      refreshToken,
      ip,
      ua,
    );

    this.logger.log(`✅ Login exitoso para usuario: ${email}`);

    // Registrar actividad de login
    await this.userActivityService.logActivity({
      userId: user.id,
      activityType: ActivityType.LOGIN,
      description: `Inicio de sesión exitoso`,
      ipAddress,
      userAgent,
    });

    // Retornar tokens y usuario sin información sensible
    const {
      password: _password2,
      refreshToken: _refreshToken,
      otpCode: _otpCode2,
      resetPasswordToken: _resetPasswordToken,
      ...userWithoutSensitive
    } = user;

    return {
      accessToken,
      refreshToken,
      user: userWithoutSensitive,
    };
  }

  /**
   * REFRESH: Generar nuevos tokens (rotation)
   * Integrado con sistema de sesiones activas.
   * Uses SELECT FOR UPDATE to prevent TOCTOU race on concurrent refresh requests.
   */
  async refresh(
    refreshToken: string,
    userId: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Acquire pessimistic write lock on user row to serialize concurrent refreshes
      const user = await queryRunner.manager.findOne(User, {
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (!user || !user.isActive) {
        throw new UnauthorizedException('Usuario no válido');
      }

      // Verificar que el usuario tenga un refresh token
      if (!user.refreshToken) {
        throw new UnauthorizedException('Refresh token inválido');
      }

      // Verificar que el refresh token no haya expirado
      if (
        user.refreshTokenExpiresAt &&
        new Date() > user.refreshTokenExpiresAt
      ) {
        throw new UnauthorizedException('Refresh token expirado');
      }

      // Verificar el refresh token
      const isTokenValid = await bcrypt.compare(
        refreshToken,
        user.refreshToken,
      );
      if (!isTokenValid) {
        throw new UnauthorizedException('Refresh token inválido');
      }

      // Actualizar actividad de la sesión
      await this.activeSessionService.updateActivity(refreshToken);

      // Revocar sesión anterior (el token está siendo rotado)
      await this.activeSessionService.revokeSession(refreshToken);

      // Generar nuevos tokens (rotation)
      const newAccessToken = await this.generateAccessToken(user);
      const newRefreshToken = await this.generateRefreshToken(user);

      // Guardar nuevo refresh token within the same transaction
      const hashedRefreshToken = await this.hashPassword(newRefreshToken);
      const refreshTokenExpiresAt = this.getRefreshTokenExpirationDate();

      user.refreshToken = hashedRefreshToken;
      user.refreshTokenExpiresAt = refreshTokenExpiresAt;
      await queryRunner.manager.save(user);

      await queryRunner.commitTransaction();

      // Crear nueva sesión con el nuevo refresh token (outside transaction — non-critical)
      const ip = ipAddress || '0.0.0.0';
      const ua = userAgent || null;
      await this.activeSessionService.createSession(
        user.id,
        newRefreshToken,
        ip,
        ua,
      );

      this.logger.log(`🔄 Tokens renovados para usuario: ${user.email}`);

      return {
        accessToken: newAccessToken,
        refreshToken: newRefreshToken,
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * LOGOUT: Eliminar refresh token y revocar sesión
   * Integrado con sistema de sesiones activas
   */
  async logout(
    userId: string,
    refreshToken?: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    // Revocar sesión activa si se proporciona el refresh token
    if (refreshToken) {
      await this.activeSessionService.revokeSession(refreshToken);
    }

    // Eliminar refresh token del usuario
    user.refreshToken = null;
    user.refreshTokenExpiresAt = null;
    await this.userRepository.save(user);

    // Registrar actividad de logout
    await this.userActivityService.logActivity({
      userId: user.id,
      activityType: ActivityType.LOGOUT,
      description: `Cierre de sesión`,
      ipAddress,
      userAgent,
    });

    this.logger.log(`👋 Logout exitoso para usuario: ${user.email}`);

    return {
      message: 'Logout exitoso',
    };
  }

  /**
   * LOGOUT ALL: Cerrar todas las sesiones del usuario
   */
  async logoutAll(userId: string, ipAddress?: string, userAgent?: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    // Revocar todas las sesiones activas
    const revokedCount =
      await this.activeSessionService.revokeAllUserSessions(userId);

    // Eliminar refresh token del usuario
    user.refreshToken = null;
    user.refreshTokenExpiresAt = null;
    await this.userRepository.save(user);

    // Registrar actividad
    await this.userActivityService.logActivity({
      userId: user.id,
      activityType: ActivityType.LOGOUT,
      description: `Cierre de todas las sesiones (${revokedCount} sesiones revocadas)`,
      ipAddress,
      userAgent,
    });

    this.logger.log(
      `👋 Todas las sesiones cerradas para usuario: ${user.email}`,
    );

    return {
      message: `Logout exitoso. ${revokedCount} sesiones cerradas.`,
      sessionsRevoked: revokedCount,
    };
  }

  /**
   * GET SESSIONS: Obtener sesiones activas del usuario
   */
  async getUserSessions(userId: string) {
    return this.activeSessionService.getUserSessions(userId);
  }

  /**
   * REVOKE SESSION: Revocar una sesión específica por ID
   */
  async revokeSession(userId: string, sessionId: string) {
    const revoked = await this.activeSessionService.revokeSessionById(
      sessionId,
      userId,
    );
    if (!revoked) {
      throw new NotFoundException('Sesión no encontrada');
    }

    return {
      message: 'Sesión revocada exitosamente',
    };
  }

  /**
   * FORGOT PASSWORD: Generar token de reseteo
   */
  async forgotPassword(forgotPasswordDto: ForgotPasswordDto) {
    const { email } = forgotPasswordDto;

    const user = await this.userRepository.findOne({ where: { email } });

    if (!user) {
      // Por seguridad, no revelar si el email existe
      return {
        message:
          'Si el email existe, recibirás un enlace para resetear tu contraseña.',
      };
    }

    // Generar token de reseteo
    const resetToken = this.generateResetToken();
    const resetPasswordExpiresAt = new Date();
    resetPasswordExpiresAt.setHours(resetPasswordExpiresAt.getHours() + 1); // Expira en 1 hora

    user.resetPasswordToken = resetToken;
    user.resetPasswordExpiresAt = resetPasswordExpiresAt;
    await this.userRepository.save(user);

    // Construir URL de reseteo
    const frontendUrl =
      this.configService.get<string>('FRONTEND_URL') ||
      'https://dev.taskhub.com';
    const resetUrl = `${frontendUrl}/auth/reset-password?token=${resetToken}`;

    // Enviar email con link de reseteo
    if (this.emailService && this.emailService.isAvailable()) {
      try {
        const emailResult = await this.emailService.sendPasswordResetEmail({
          to: email,
          firstName: user.firstName,
          resetUrl,
        });
        if (emailResult.success) {
          this.logger.log(`📧 Email de reset password enviado a ${email}`);
        } else {
          this.logger.warn(
            `⚠️ Email de reset password no enviado a ${email}: ${emailResult.error || 'resultado fallido'}`,
          );
        }
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.error(`Error enviando email de reset password: ${msg}`);
        // No lanzamos error, el sistema sigue funcionando
      }
    } else {
      if (process.env.NODE_ENV !== 'production') {
        this.logger.warn(
          `[DEV] EmailService no disponible — email de reset password no enviado para ${email}`,
        );
      } else {
        this.logger.error(
          `❌ EmailService no disponible en producción — Reset password para ${email} NO puede ser entregado.`,
        );
      }
    }

    return {
      message:
        'Si el email existe, recibirás un enlace para resetear tu contraseña.',
    };
  }

  /**
   * RESET PASSWORD: Cambiar contraseña con token
   */
  async resetPassword(resetPasswordDto: ResetPasswordDto) {
    const { resetToken, newPassword } = resetPasswordDto;

    const user = await this.userRepository.findOne({
      where: { resetPasswordToken: resetToken },
    });

    if (!user) {
      throw new BadRequestException('Token de reseteo inválido');
    }

    // Verificar si el token ha expirado
    if (user.isResetTokenExpired()) {
      throw new BadRequestException(
        'El token de reseteo ha expirado. Solicita uno nuevo.',
      );
    }

    // Cambiar contraseña
    const hashedPassword = await this.hashPassword(newPassword);
    user.password = hashedPassword;
    user.resetPasswordToken = null;
    user.resetPasswordExpiresAt = null;

    // Invalidar refresh tokens por seguridad
    user.refreshToken = null;
    user.refreshTokenExpiresAt = null;

    await this.userRepository.save(user);

    // Registrar actividad de reset de contraseña
    await this.userActivityService.logActivity({
      userId: user.id,
      activityType: ActivityType.PASSWORD_RESET,
      description: `Contraseña restablecida mediante token de recuperación`,
    });

    this.logger.log(`🔒 Contraseña reseteada para usuario: ${user.email}`);

    return {
      message: 'Contraseña actualizada exitosamente. Ya puedes iniciar sesión.',
    };
  }

  /**
   * CHANGE PASSWORD (LEGACY): Cambiar contraseña estando autenticado - DEPRECATED
   * Mantener por compatibilidad, pero se recomienda usar el flujo de 2 pasos con OTP
   */
  async changePassword(userId: string, changePasswordDto: ChangePasswordDto) {
    const { oldPassword, newPassword } = changePasswordDto;

    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    // Verificar contraseña actual
    const isPasswordValid = await bcrypt.compare(oldPassword, user.password);
    if (!isPasswordValid) {
      throw new BadRequestException('La contraseña actual es incorrecta');
    }

    // Cambiar contraseña
    const hashedPassword = await this.hashPassword(newPassword);
    user.password = hashedPassword;

    // Invalidar todos los refresh tokens por seguridad
    user.refreshToken = null;
    user.refreshTokenExpiresAt = null;

    await this.userRepository.save(user);

    // Registrar actividad de cambio de contraseña
    await this.userActivityService.logActivity({
      userId: user.id,
      activityType: ActivityType.PASSWORD_CHANGED,
      description: `Contraseña cambiada exitosamente`,
    });

    this.logger.log(`🔒 Contraseña cambiada para usuario: ${user.email}`);

    return {
      message:
        'Contraseña cambiada exitosamente. Por seguridad, debes volver a iniciar sesión.',
    };
  }

  /**
   * REQUEST CHANGE PASSWORD: Solicitar cambio de contraseña con OTP
   * Paso 1: Valida la contraseña actual y envía OTP al email
   */
  async requestChangePassword(
    userId: string,
    requestDto: RequestChangePasswordDto,
  ) {
    const { oldPassword } = requestDto;

    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    // Verificar contraseña actual
    const isPasswordValid = await bcrypt.compare(oldPassword, user.password);
    if (!isPasswordValid) {
      throw new BadRequestException('La contraseña actual es incorrecta');
    }

    // Generar código OTP
    const otpCode = this.generateOtp();
    const otpExpiresAt = new Date();
    const otpExpirationMinutes = parseInt(
      this.configService.get<string>('OTP_EXPIRATION_MINUTES', '10'),
      10,
    );
    otpExpiresAt.setMinutes(otpExpiresAt.getMinutes() + otpExpirationMinutes);

    user.otpCode = otpCode;
    user.otpExpiresAt = otpExpiresAt;
    user.otpAttempts = 0;

    await this.userRepository.save(user);

    // Enviar OTP por email
    if (this.emailService && this.emailService.isAvailable()) {
      try {
        const emailResult = await this.emailService.sendOtpEmail({
          to: user.email,
          firstName: user.firstName,
          otpCode,
          expirationMinutes: otpExpirationMinutes,
        });
        if (emailResult.success) {
          this.logger.log(
            `📧 OTP para cambio de contraseña enviado a ${user.email}`,
          );
        } else {
          this.logger.warn(
            `⚠️ OTP para cambio de contraseña no enviado a ${user.email}: ${emailResult.error || 'resultado fallido'}`,
          );
        }
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `Error enviando OTP para cambio de contraseña: ${msg}`,
        );
      }
    } else {
      if (process.env.NODE_ENV !== 'production') {
        this.logger.warn(
          `[DEV] EmailService no disponible — OTP de cambio de contraseña no enviado para ${user.email}`,
        );
      } else {
        this.logger.error(
          `❌ EmailService no disponible en producción — OTP cambio de contraseña para ${user.email} NO puede ser entregado.`,
        );
      }
    }

    return {
      message:
        'Código de verificación enviado a tu email. Usa el código para confirmar el cambio de contraseña.',
    };
  }

  /**
   * CONFIRM CHANGE PASSWORD: Confirmar cambio de contraseña con OTP
   * Paso 2: Valida el OTP y cambia la contraseña
   */
  async confirmChangePassword(
    userId: string,
    confirmDto: ConfirmChangePasswordDto,
  ) {
    const { otpCode, newPassword } = confirmDto;

    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    // Verificar si hay un OTP
    if (!user.otpCode || !user.otpExpiresAt) {
      throw new BadRequestException(
        'No hay una solicitud de cambio de contraseña pendiente. Solicita un nuevo código.',
      );
    }

    // Verificar si el OTP ha expirado
    if (user.isOtpExpired()) {
      throw new BadRequestException(
        'El código OTP ha expirado. Solicita un nuevo código.',
      );
    }

    // Verificar intentos
    const maxAttempts = parseInt(
      this.configService.get<string>('OTP_MAX_ATTEMPTS', '3'),
      10,
    );
    if (user.otpAttempts >= maxAttempts) {
      throw new BadRequestException(
        'Has excedido el número máximo de intentos. Solicita un nuevo código.',
      );
    }

    // Verificar código OTP (timing-safe comparison to prevent timing attacks)
    const isOtpValid =
      user.otpCode != null &&
      otpCode != null &&
      Buffer.byteLength(String(user.otpCode)) ===
        Buffer.byteLength(String(otpCode)) &&
      timingSafeEqual(
        Buffer.from(String(user.otpCode)),
        Buffer.from(String(otpCode)),
      );

    if (!isOtpValid) {
      user.otpAttempts += 1;
      await this.userRepository.save(user);

      throw new BadRequestException(
        `Código OTP incorrecto. Te quedan ${maxAttempts - user.otpAttempts} intentos.`,
      );
    }

    // Cambiar contraseña
    const hashedPassword = await this.hashPassword(newPassword);
    user.password = hashedPassword;

    // Limpiar OTP
    user.otpCode = null;
    user.otpExpiresAt = null;
    user.otpAttempts = 0;

    // Invalidar todos los refresh tokens por seguridad
    user.refreshToken = null;
    user.refreshTokenExpiresAt = null;

    await this.userRepository.save(user);

    // Registrar actividad de cambio de contraseña
    await this.userActivityService.logActivity({
      userId: user.id,
      activityType: ActivityType.PASSWORD_CHANGED,
      description: `Contraseña cambiada exitosamente mediante verificación OTP`,
    });

    this.logger.log(
      `🔒 Contraseña cambiada con OTP para usuario: ${user.email}`,
    );

    return {
      message:
        'Contraseña cambiada exitosamente. Por seguridad, debes volver a iniciar sesión.',
    };
  }

  /**
   * GET ME: Obtener usuario autenticado
   */
  async getMe(userId: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    // Retornar usuario sin información sensible
    const {
      password: _password3,
      refreshToken: _refreshToken2,
      otpCode: _otpCode3,
      resetPasswordToken: _resetPasswordToken2,
      ...userWithoutSensitive
    } = user;

    return userWithoutSensitive;
  }

  /**
   * MCP SCOPES: Retorna los scopes permitidos para el usuario
   * Preparado para filtrado por plan de suscripción en el futuro
   */
  getMcpScopes(_user: User): { scopes: string[] } {
    const allScopes = [
      'tasks:read',
      'tasks:write',
      'projects:read',
      'projects:write',
      'organizations:read',
      'organizations:write',
      'comments:read',
      'comments:write',
      'notifications:read',
      'notifications:write',
      'activity:read',
      'invitations:read',
      'invitations:write',
      'modules:read',
      'modules:write',
      'statuses:read',
      'statuses:write',
      'search',
    ];

    // Futuro: filtrar por plan del usuario
    // const userPlan = await this.plansService.getUserPlan(user.id);
    // return { scopes: userPlan.allowedScopes };

    return { scopes: allScopes };
  }

  // ==================== MÉTODOS HELPERS PRIVADOS ====================

  /**
   * Generar hash de password
   */
  private async hashPassword(password: string): Promise<string> {
    const saltRounds = parseInt(
      this.configService.get<string>('BCRYPT_ROUNDS', '10'),
      10,
    );
    return bcrypt.hash(password, saltRounds);
  }

  /**
   * Generar código OTP aleatorio de 6 dígitos (CSPRNG)
   */
  private generateOtp(): string {
    const otpLength = parseInt(this.configService.get('OTP_LENGTH', '6'), 10);
    const min = Math.pow(10, otpLength - 1);
    const max = Math.pow(10, otpLength) - 1;
    return randomInt(min, max + 1).toString();
  }

  /**
   * Calcular fecha de expiración del OTP
   */
  private getOtpExpirationDate(): Date {
    const expirationMinutes = parseInt(
      this.configService.get<string>('OTP_EXPIRATION_MINUTES', '10'),
      10,
    );
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + expirationMinutes);
    return expiresAt;
  }

  /**
   * Access token for another sign-in flow (device login) with the same
   * payload, secret and lifetime as a password login.
   */
  issueAccessToken(user: User): Promise<string> {
    return this.generateAccessToken(user);
  }

  /**
   * Generar access token JWT
   */
  private async generateAccessToken(user: User): Promise<string> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role, // Mantenido para compatibilidad (rol principal)
      roles: user.roles, // Nuevo: array de roles
    };

    const secret = this.configService.get<string>('JWT_SECRET');
    if (!secret) {
      throw new Error(
        'JWT_SECRET no esta configurado. Configura la variable de entorno JWT_SECRET.',
      );
    }

    return this.jwtService.signAsync(payload, {
      secret,
      expiresIn: this.configService.get('JWT_EXPIRATION') || '15m',
    });
  }

  /**
   * Generar refresh token JWT
   */
  private async generateRefreshToken(user: User): Promise<string> {
    const payload: JwtRefreshPayload = {
      sub: user.id,
      email: user.email,
    };

    const refreshSecret = this.configService.get<string>('JWT_REFRESH_SECRET');
    if (!refreshSecret) {
      throw new Error(
        'JWT_REFRESH_SECRET no esta configurado. Configura la variable de entorno JWT_REFRESH_SECRET.',
      );
    }

    return this.jwtService.signAsync(payload, {
      secret: refreshSecret,
      expiresIn: this.configService.get('JWT_REFRESH_EXPIRATION') || '7d',
    });
  }

  /**
   * Calcular fecha de expiración del refresh token
   */
  private getRefreshTokenExpirationDate(): Date {
    const refreshExpiration = this.configService.get<string>(
      'JWT_REFRESH_EXPIRATION',
      '7d',
    );
    const match = refreshExpiration.match(/^(\d+)([dhms])$/);
    let ms: number;
    if (match) {
      const value = parseInt(match[1], 10);
      const unit = match[2];
      const multipliers: Record<string, number> = {
        d: 24 * 60 * 60 * 1000,
        h: 60 * 60 * 1000,
        m: 60 * 1000,
        s: 1000,
      };
      ms = value * (multipliers[unit] || 24 * 60 * 60 * 1000);
    } else {
      ms = 7 * 24 * 60 * 60 * 1000; // Fallback: 7 days
    }
    return new Date(Date.now() + ms);
  }

  /**
   * Generar token de reseteo de contraseña (CSPRNG)
   */
  private generateResetToken(): string {
    return randomBytes(32).toString('hex');
  }
}
