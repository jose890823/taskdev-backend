import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
} from 'class-validator';

export class CreateNoteDto {
  @ApiProperty({
    example: 'Revisar con el cliente el formato del XML.\nPendiente: firma.',
    description: 'Contenido de la nota, sin limite de longitud',
  })
  @IsNotEmpty({ message: 'El contenido es obligatorio' })
  @IsString({ message: 'El contenido debe ser texto' })
  @Matches(/\S/, { message: 'El contenido no puede estar vacio' })
  content: string;

  @ApiPropertyOptional({
    description:
      'Proyecto ligado a la API key (solo para autenticacion por API key)',
    example: '68744547-3147-4d43-b498-d7e767893b10',
  })
  @IsOptional()
  @IsUUID('4', { message: 'El projectId debe ser un UUID valido' })
  projectId?: string;
}

export class UpdateNoteDto extends CreateNoteDto {}
