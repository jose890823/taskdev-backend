import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class DeviceTokenDto {
  @ApiProperty({
    example: 'q0Xh3l2...base64url',
    description: 'deviceCode recibido en POST /auth/device/code',
  })
  @IsNotEmpty({ message: 'deviceCode es obligatorio' })
  @IsString({ message: 'deviceCode debe ser texto' })
  @MaxLength(200, { message: 'deviceCode no es valido' })
  deviceCode: string;
}

export class DeviceRefreshDto {
  @ApiProperty({
    example: 'thd_Jk3...base64url',
    description: 'Refresh token de dispositivo (prefijo thd_)',
  })
  @IsNotEmpty({ message: 'refreshToken es obligatorio' })
  @IsString({ message: 'refreshToken debe ser texto' })
  @MaxLength(2000, { message: 'refreshToken no es valido' })
  refreshToken: string;
}
