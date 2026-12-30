import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../common/auth';
import { RequestId } from '../common/http';
import { MAX_DOCUMENT_BYTES } from '../common/upload/document-validation';
import { SubmitVerificationDto } from './dto/verification.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { MyProfileDto, PublicProfileDto } from './dto/profiles-responses.dto';
import { ProfilesService } from './profiles.service';

interface UploadedFileLike {
  buffer?: Buffer;
}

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

  @Post('me/verification')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('document', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['document_type', 'document'],
      properties: {
        document_type: {
          type: 'string',
          enum: ['aadhaar', 'pan', 'passport', 'driving_license'],
        },
        document_number: {
          type: 'string',
          description: 'Optional; only the last 4 alphanumeric characters are retained',
        },
        document: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiOperation({
    summary: 'Submit or resubmit an identity document for admin verification (PDF/JPG/PNG, max 15 MB)',
  })
  @ApiOkResponse({ type: MyProfileDto })
  submitVerification(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SubmitVerificationDto,
    @UploadedFile() file: UploadedFileLike | undefined,
    @RequestId() requestId?: string,
  ): Promise<MyProfileDto> {
    return this.profiles.submitVerification(user.userId, dto, file, requestId);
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
