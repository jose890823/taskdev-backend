import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RequestDeviceCodeDto {
  @ApiPropertyOptional({
    example: 'TaskBoard herdr @ IPHONE',
    description:
      'Nombre del dispositivo que pide acceso; se muestra al usuario antes de aprobar',
    maxLength: 100,
  })
  @IsOptional()
  @IsString({ message: 'clientName debe ser texto' })
  @MaxLength(100, { message: 'clientName no puede superar 100 caracteres' })
  clientName?: string;
}
