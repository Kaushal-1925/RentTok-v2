import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import type { NotificationTypePreference } from '../notification-prefs';

export const DEVICE_TOKEN_PLATFORMS = ['android', 'ios', 'web', 'windows', 'macos', 'linux'] as const;

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

const toBoolean = ({ value }: TransformFnParams): unknown => {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'false' || normalized === '0') {
      return false;
    }
  }
  return value;
};

export class NotificationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Only return unread notifications' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  unread?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Resync: return notifications created after this notification id, oldest first',
  })
  @IsOptional()
  @IsUUID()
  after?: string;
}

export class NotificationDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'message_new' })
  type: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  body: string;

  @ApiProperty({ type: Object, nullable: true, description: 'Structured payload safe for display' })
  payload: Record<string, unknown> | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  read_at: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;
}

export class NotificationPreferenceDto {
  @ApiProperty()
  in_app: boolean;

  @ApiProperty()
  push: boolean;
}

export class NotificationDeliveryPreferencesDto {
  @ApiProperty({ type: NotificationPreferenceDto })
  defaults: NotificationTypePreference;

  @ApiProperty({
    type: Object,
    description: 'Effective per-type preferences for every known notification type',
  })
  types: Record<string, NotificationTypePreference>;
}

export class UpdateNotificationPreferencesDto {
  @ApiProperty({
    type: Object,
    description: 'Partial map of notification type to delivery-channel flags to update',
    example: { message_new: { push: false } },
  })
  @IsObject()
  types: Record<string, unknown>;
}

export class UnreadCountDto {
  @ApiProperty({ example: 3 })
  count: number;
}

export class ReadAllResponseDto {
  @ApiProperty({ example: 3, description: 'Number of notifications marked as read' })
  updated: number;
}

export class RegisterDeviceTokenDto {
  @ApiProperty({ minLength: 1, maxLength: 4096, description: 'FCM registration token' })
  @Transform(trimString)
  @IsString()
  @Length(1, 4096)
  token: string;

  @ApiProperty({ enum: [...DEVICE_TOKEN_PLATFORMS] })
  @IsIn(DEVICE_TOKEN_PLATFORMS)
  platform: string;
}

export class DeviceTokenDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  token: string;

  @ApiProperty({ enum: [...DEVICE_TOKEN_PLATFORMS] })
  platform: string;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;
}
