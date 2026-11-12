import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { NotificationTrigger } from '@prisma/client';

export class NotificationRecipientDto {
  @IsEnum(['role', 'email', 'department'])
  type: 'role' | 'email' | 'department';

  @IsString()
  @IsNotEmpty()
  @MaxLength(254)
  @ValidateIf((o: NotificationRecipientDto) => o.type === 'email')
  @IsEmail({}, { message: 'El destinatario de tipo email debe ser un correo válido' })
  value: string;
}

export class CreateFormNotificationDto {
  @IsString()
  @IsNotEmpty()
  template_id: string;

  @IsEnum(NotificationTrigger)
  trigger: NotificationTrigger;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => NotificationRecipientDto)
  recipients: NotificationRecipientDto[];

  @IsArray()
  @IsIn(['push', 'email'], { each: true })
  channels: string[];

  @IsString()
  @IsOptional()
  @MaxLength(200)
  subject?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  body?: string;

  @IsBoolean()
  @IsOptional()
  enabled?: boolean;
}
