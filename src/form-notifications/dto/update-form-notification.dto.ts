import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { NotificationRecipientDto } from './create-form-notification.dto';

export class UpdateFormNotificationDto {
  @IsArray()
  @IsOptional()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => NotificationRecipientDto)
  recipients?: NotificationRecipientDto[];

  @IsArray()
  @IsIn(['push', 'email'], { each: true })
  @IsOptional()
  channels?: string[];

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
