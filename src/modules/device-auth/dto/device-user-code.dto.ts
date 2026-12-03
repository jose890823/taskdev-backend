import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class DeviceUserCodeDto {
  @ApiProperty({
    example: 'WDJB-MJHT',
    description: 'Codigo que muestra el dispositivo (mayusculas o minusculas)',
  })
  @IsNotEmpty({ message: 'userCode es obligatorio' })
  @IsString({ message: 'userCode debe ser texto' })
  @MaxLength(20, { message: 'userCode no es valido' })
  userCode: string;
}
