import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ListingSummaryDto, UserCardDto } from '../../common/interactions';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateConversationDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  listing_id: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 4000, description: 'Optional first message from the tenant' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(1, 4000)
  message?: string;
}

export class ConversationsQueryDto extends PaginationQueryDto {}

export class MessagesQueryDto {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'Opaque cursor returned as `meta.next_cursor`' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Resync: return messages after this message id, oldest first' })
  @IsOptional()
  @IsUUID()
  after?: string;
}

export class SendMessageDto {
  @ApiProperty({ minLength: 1, maxLength: 4000 })
  @Transform(trimString)
  @IsString()
  @Length(1, 4000)
  body: string;
}

export class MarkReadDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Mark counterpart messages up to this message as read' })
  @IsOptional()
  @IsUUID()
  message_id?: string;
}

export class MessageDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  conversation_id: string;

  @ApiProperty({ format: 'uuid' })
  sender_id: string;

  @ApiProperty()
  body: string;

  @ApiProperty({ nullable: true, type: String, description: 'Attachments are deferred to a later phase' })
  attachment_path: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  read_at: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty()
  is_read: boolean;
}

export class ConversationLastMessageDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ description: 'Preview of the last message body (truncated to 160 characters)' })
  body: string;

  @ApiProperty({ format: 'uuid' })
  sender_id: string;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty()
  has_attachment: boolean;
}

export class ConversationDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  listing_id: string;

  @ApiProperty({ type: ListingSummaryDto })
  listing: ListingSummaryDto;

  @ApiProperty({ format: 'uuid' })
  tenant_id: string;

  @ApiProperty({ format: 'uuid' })
  landlord_id: string;

  @ApiProperty({ type: UserCardDto, description: 'The other participant relative to the caller' })
  counterpart: UserCardDto;

  @ApiProperty({ type: ConversationLastMessageDto, nullable: true })
  last_message: ConversationLastMessageDto | null;

  @ApiProperty({ description: 'Unread messages sent by the counterpart' })
  unread_count: number;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  last_message_at: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;
}

export class MessageReadResponseDto {
  @ApiProperty({ example: 0 })
  unread_count: number;
}
