import { Body, Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../common/auth';
import { RequestId } from '../common/http';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { MyProfileDto, PublicProfileDto } from './dto/profiles-responses.dto';
import { ProfilesService } from './profiles.service';

@ApiTags('profiles')
@ApiBearerAuth('supabase-jwt')
@Controller('profiles')
export class ProfilesController {
  constructor(private readonly profiles: ProfilesService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get the authenticated user profile, account fields and notification preferences' })
  @ApiOkResponse({ type: MyProfileDto })
  getMe(@CurrentUser() user: AuthenticatedUser): Promise<MyProfileDto> {
    return this.profiles.getMe(user.userId);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update own profile (full name, bio, avatar URL) and self-service role transition' })
  @ApiOkResponse({ type: MyProfileDto })
  updateMe(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
    @RequestId() requestId?: string,
  ): Promise<MyProfileDto> {
    return this.profiles.updateMe(user.userId, dto, requestId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Public profile card (no email, phone or exact address)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: PublicProfileDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — profile does not exist or is not active' })
  getPublicProfile(@Param('id', new ParseUUIDPipe()) id: string): Promise<PublicProfileDto> {
    return this.profiles.getPublicProfile(id);
  }
}
