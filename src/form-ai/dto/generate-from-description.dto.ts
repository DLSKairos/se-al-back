import { IsBoolean, IsIn, IsString, MaxLength, MinLength } from 'class-validator';

export class GenerateFromDescriptionDto {
  @IsString()
  @MinLength(10)
  @MaxLength(4000)
  description: string;

  @IsIn([1, 2, 3])
  columns: 1 | 2 | 3;

  @IsBoolean()
  observationsPerSection: boolean;
}
