import { Type } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';

export class FirmaDto {
  @IsString() @IsNotEmpty() @MaxLength(150) nombre: string;

  /** Imagen de la firma trazada en pantalla (data URL PNG/JPEG). */
  @IsString()
  @MaxLength(700_000)
  @Matches(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/, {
    message: 'La firma debe ser una imagen PNG o JPEG',
  })
  url: string;
}

export class FirmarSesionDto {
  @IsOptional() @ValidateNested() @Type(() => FirmaDto) deposito?: FirmaDto;
  @IsOptional() @ValidateNested() @Type(() => FirmaDto) agencia?: FirmaDto;
}
