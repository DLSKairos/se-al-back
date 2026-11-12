import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class PinStatusDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  identification_number: string;
}
