import { IsNotEmpty, IsObject, IsString, MaxLength } from 'class-validator';

/** Cuerpos de los endpoints públicos de WebAuthn (antes llegaban sin validar). */
export class WebAuthnIdentificationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  identification_number: string;
}

export class WebAuthnRegisterInitBeginDto extends WebAuthnIdentificationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  activation_code: string;
}

export class WebAuthnRegisterInitFinishDto extends WebAuthnRegisterInitBeginDto {
  @IsObject()
  attestationResponse: Record<string, unknown>;
}

export class WebAuthnLoginFinishDto extends WebAuthnIdentificationDto {
  @IsObject()
  assertionResponse: Record<string, unknown>;
}

export class WebAuthnRegisterFinishDto {
  @IsObject()
  attestationResponse: Record<string, unknown>;
}
