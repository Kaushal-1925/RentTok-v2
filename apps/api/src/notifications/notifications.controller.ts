import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../common/auth';
import { Paginated } from '../common/http';
import {
  DeviceTokenDto,
  NotificationDto,
  NotificationsQueryDto,
  NotificationDeliveryPreferencesDto,
  ReadAllResponseDto,
  RegisterDeviceTokenDto,
  UnreadCountDto,
  UpdateNotificationPreferencesDto,
} from './dto/notifications.dto';
import { NotificationsService } from './notifications.service';

interface StatusResponseLike {
  status(code: number): unknown;
}

@ApiTags('notifications')
@ApiBearerAuth('supabase-jwt')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: "List the caller's notifications (newest first), or ascending resync after an id" })
  @ApiOkResponse({
    type: NotificationDto,
    isArray: true,
    description: 'Cursor-paginated notifications inside { data, meta }',
  })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: NotificationsQueryDto,
  ): Promise<Paginated<NotificationDto>> {
    return this.notifications.list(user, query);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Count the caller\'s unread notifications' })
  @ApiOkResponse({ type: UnreadCountDto })
  unreadCount(@CurrentUser() user: AuthenticatedUser): Promise<UnreadCountDto> {
    return this.notifications.unreadCount(user);
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: "Mark all of the caller's unread notifications as read" })
  @ApiOkResponse({ type: ReadAllResponseDto })
  markAllRead(@CurrentUser() user: AuthenticatedUser): Promise<ReadAllResponseDto> {
    return this.notifications.markAllRead(user);
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Get effective notification delivery preferences' })
  @ApiOkResponse({ type: NotificationDeliveryPreferencesDto })
  getPreferences(@CurrentUser() user: AuthenticatedUser): Promise<NotificationDeliveryPreferencesDto> {
    return this.notifications.getPreferences(user);
  }

  @Patch('preferences')
  @ApiOperation({ summary: 'Partially update per-type notification delivery preferences' })
  @ApiOkResponse({ type: NotificationDeliveryPreferencesDto })
  updatePreferences(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationDeliveryPreferencesDto> {
    return this.notifications.updatePreferences(user, dto);
  }

  @Post('device-tokens')
  @ApiOperation({ summary: 'Register or refresh an FCM device token (201 new, 200 existing)' })
  @ApiCreatedResponse({ type: DeviceTokenDto })
  @ApiOkResponse({ type: DeviceTokenDto, description: 'Existing token refreshed' })
  async registerDeviceToken(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RegisterDeviceTokenDto,
    @Res({ passthrough: true }) response: StatusResponseLike,
  ): Promise<DeviceTokenDto> {
    const result = await this.notifications.registerDeviceToken(user, dto);
    response.status(result.created ? 201 : 200);
    return result.token;
  }

  @Delete('device-tokens/:token')
  @HttpCode(204)
  @ApiOperation({ summary: 'Unregister a device token owned by the caller (idempotent)' })
  @ApiNoContentResponse({ description: 'Token unregistered' })
  async unregisterDeviceToken(
    @CurrentUser() user: AuthenticatedUser,
    @Param('token') token: string,
  ): Promise<void> {
    await this.notifications.unregisterDeviceToken(user, token);
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Mark a notification as read (idempotent)' })
  @ApiOkResponse({ type: NotificationDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown notification or not owned by the caller' })
  markRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<NotificationDto> {
    return this.notifications.markRead(user, id);
  }
}
