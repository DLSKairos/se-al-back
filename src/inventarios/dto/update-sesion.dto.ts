import { IsOptional, IsIn } from 'class-validator';
import { CreateSesionDto } from './create-sesion.dto';

export class UpdateSesionDto extends CreateSesionDto {
  // 'firmado' y los datos de firma solo se establecen con PATCH .../firmar
  @IsOptional() @IsIn(['borrador', 'completado', 'cerrado']) estado?: string;
}
