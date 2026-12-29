import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../common/auth';
import { Paginated, RequestId } from '../common/http';
import { ConversationsService } from './conversations.service';
import {
  ConversationDto,
  ConversationsQueryDto,
  CreateConversationDto,
  MarkReadDto,
  MessageDto,
  MessageReadResponseDto,
  MessagesQueryDto,
  SendMessageDto,
} from './dto/conversations.dto';

interface StatusResponseLike {
  status(code: number): unknown;
}

@ApiTags('conversations')
@ApiBearerAuth('supabase-jwt')
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  @ApiOperation({ summary: "List the caller's conversations (most recent message first, cursor paginated)" })
  @ApiOkResponse({
    type: ConversationDto,
    isArray: true,
    description: 'Cursor-paginated conversations inside { data, meta }',
  })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ConversationsQueryDto,
  ): Promise<Paginated<ConversationDto>> {
    return this.conversations.list(user, query);
  }

  @Post()
  @ApiOperation({ summary: 'Find or create the conversation for a listing (201 created, 200 existing)' })
  @ApiCreatedResponse({ type: ConversationDto })
  @ApiOkResponse({ type: ConversationDto, description: 'Existing conversation returned' })
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateConversationDto,
    @Res({ passthrough: true }) response: StatusResponseLike,
    @RequestId() requestId?: string,
  ): Promise<ConversationDto> {
    const result = await this.conversations.createOrGet(user, dto, requestId);
    response.status(result.created ? 201 : 200);
    return result.conversation;
  }

  @Get(':id/messages')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Conversation history (newest first), or ascending resync after a message id',
  })
  @ApiOkResponse({ type: MessageDto, isArray: true, description: 'Cursor-paginated messages inside { data, meta }' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown conversation or caller is not a participant' })
  listMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: MessagesQueryDto,
  ): Promise<Paginated<MessageDto>> {
    return this.conversations.listMessages(user, id, query);
  }

  @Post(':id/messages')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Send a message (persists, updates last_message_at, notifies the counterpart)' })
  @ApiCreatedResponse({ type: MessageDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown conversation or caller is not a participant' })
  sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SendMessageDto,
  ): Promise<MessageDto> {
    return this.conversations.sendMessage(user, id, dto);
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: "Mark the counterpart's messages as read (optionally up to a message id)" })
  @ApiOkResponse({ type: MessageReadResponseDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown conversation or caller is not a participant' })
  markRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: MarkReadDto | undefined,
  ): Promise<MessageReadResponseDto> {
    return this.conversations.markRead(user, id, dto);
  }
}
