import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class PinVerifyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  identification_number: string;

  @IsString()
  @IsNotEmpty()
  pin: string;
}
