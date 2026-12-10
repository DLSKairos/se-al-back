import { IsArray, IsString, IsNotEmpty, ValidateNested, IsIn, ArrayMaxSize, MaxLength, IsOptional } from 'class-validator';
import { Type } from 'class-transformer';

export class ChatMessageDto {
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @IsString()
  @MaxLength(8000)
  content: string;
}

export class AdminChatDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  message: string;

  /**
   * Obsoleto: el historial ahora se guarda en el servidor y se ignora lo que
   * envíe el cliente. Se acepta para no romper versiones de la app en caché.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  history?: ChatMessageDto[];
}
