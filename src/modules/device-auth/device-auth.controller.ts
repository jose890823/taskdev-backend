import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import * as express from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { User } from '../auth/entities/user.entity';
import { DeviceAuthService } from './device-auth.service';
import {
  DeviceRefreshDto,
  DeviceTokenDto,
  DeviceUserCodeDto,
  RequestDeviceCodeDto,
} from './dto';

/**
 * OAuth 2.0 Device Authorization Grant (RFC 8628) for terminal clients such
 * as the herdr TaskBoard panel. Token errors use the RFC codes in
 * `error.code`: authorization_pending, slow_down, access_denied,
 * expired_token, invalid_grant.
 */
@ApiTags('Device login')
@Controller('auth/device')
export class DeviceAuthController {
  constructor(private readonly deviceAuthService: DeviceAuthService) {}

  @Post('code')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Pedir un codigo de dispositivo (lo llama la terminal)',
  })
  @ApiResponse({
    status: 200,
    description:
      'deviceCode (secreto), userCode para mostrar, verificationUrl, expiresIn (600) e interval (5)',
  })
  @ApiResponse({
    status: 429,
    description: 'Demasiadas solicitudes pendientes',
  })
  requestCode(
    @Body() dto: RequestDeviceCodeDto,
    @Req() req: express.Request,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.deviceAuthService.requestCode(
      dto.clientName,
      clientIp(req),
      userAgent ?? null,
    );
  }

  @Post('token')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Consultar si el usuario aprobo (polling cada interval segundos)',
  })
  @ApiResponse({ status: 200, description: 'accessToken y refreshToken' })
  @ApiResponse({
    status: 400,
    description:
      'authorization_pending | slow_down | access_denied | expired_token | invalid_grant',
  })
  pollToken(@Body() dto: DeviceTokenDto, @Req() req: express.Request) {
    return this.deviceAuthService.pollToken(dto.deviceCode, clientIp(req));
  }

  @Post('refresh')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Renovar tokens del dispositivo (rotacion)' })
  @ApiResponse({ status: 200, description: 'Nuevo accessToken y refreshToken' })
  @ApiResponse({ status: 400, description: 'invalid_grant' })
  refresh(@Body() dto: DeviceRefreshDto, @Req() req: express.Request) {
    return this.deviceAuthService.refresh(dto.refreshToken, clientIp(req));
  }

  @Post('logout')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cerrar la sesion del dispositivo' })
  @ApiResponse({ status: 200, description: '{ revoked }' })
  logout(@Body() dto: DeviceRefreshDto) {
    return this.deviceAuthService.logout(dto.refreshToken);
  }

  @Get('requests/:userCode')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Ver que dispositivo pide acceso antes de aprobar (admin /device)',
  })
  @ApiParam({ name: 'userCode', example: 'WDJB-MJHT' })
  @ApiResponse({ status: 200, description: 'Datos del dispositivo' })
  @ApiResponse({ status: 404, description: 'Codigo no valido o vencido' })
  @ApiResponse({ status: 429, description: 'Demasiados codigos incorrectos' })
  lookup(@Param('userCode') userCode: string, @CurrentUser() user: User) {
    return this.deviceAuthService.lookup(userCode, user);
  }

  @Post('approve')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Aprobar el acceso del dispositivo' })
  @ApiResponse({ status: 200, description: 'Aprobado' })
  @ApiResponse({ status: 404, description: 'Codigo no valido o vencido' })
  approve(@Body() dto: DeviceUserCodeDto, @CurrentUser() user: User) {
    return this.deviceAuthService.approve(dto.userCode, user);
  }

  @Post('deny')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rechazar el acceso del dispositivo' })
  @ApiResponse({ status: 200, description: 'Rechazado' })
  @ApiResponse({ status: 404, description: 'Codigo no valido o vencido' })
  deny(@Body() dto: DeviceUserCodeDto, @CurrentUser() user: User) {
    return this.deviceAuthService.deny(dto.userCode, user);
  }
}

function clientIp(req: express.Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}
