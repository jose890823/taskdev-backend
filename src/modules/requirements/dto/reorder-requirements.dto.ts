import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsUUID,
} from 'class-validator';

export class ReorderRequirementsDto {
  @ApiProperty({
    example: [
      '0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
      '1c2d3e4f-5061-4b7c-8d9e-0f1a2b3c4d5e',
    ],
    description: 'IDs en el nuevo orden; la posicion es el indice en la lista',
    type: [String],
  })
  @IsArray({ message: 'ids debe ser una lista' })
  @ArrayNotEmpty({ message: 'Se requiere al menos un ID para reordenar' })
  @ArrayMaxSize(2000, {
    message: 'No se pueden reordenar mas de 2000 a la vez',
  })
  @ArrayUnique({ message: 'ids no puede tener repetidos' })
  @IsUUID('4', { each: true, message: 'Cada id debe ser un UUID valido' })
  ids: string[];
}
