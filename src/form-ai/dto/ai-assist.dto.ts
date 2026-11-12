import { ArrayMaxSize, IsArray, IsString, MaxLength, MinLength } from 'class-validator';

export class AiAssistDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  message: string;

  @IsArray()
  @ArrayMaxSize(100)
  currentSections: any[];
}
