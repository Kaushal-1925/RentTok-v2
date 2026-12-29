import {
  Controller,
  Delete,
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
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../common/auth';
import { Paginated } from '../common/http';
import { FavoriteListingDto, FavoritesQueryDto } from './dto/favorites.dto';
import { FavoritesService } from './favorites.service';

interface StatusResponseLike {
  status(code: number): unknown;
}

@ApiTags('favorites')
@ApiBearerAuth('supabase-jwt')
@Controller('favorites')
export class FavoritesController {
  constructor(private readonly favorites: FavoritesService) {}

  @Get()
  @ApiOperation({ summary: 'List saved listings (newest first, cursor paginated)' })
  @ApiOkResponse({
    type: FavoriteListingDto,
    isArray: true,
    description: 'Cursor-paginated favorites (public listing DTO + favorited_at + is_available) inside { data, meta }',
  })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FavoritesQueryDto,
  ): Promise<Paginated<FavoriteListingDto>> {
    return this.favorites.list(user, query);
  }

  @Post(':listingId')
  @ApiParam({ name: 'listingId', format: 'uuid' })
  @ApiOperation({ summary: 'Save a listing (idempotent: 201 on first save, 200 if already saved)' })
  @ApiCreatedResponse({ type: FavoriteListingDto })
  @ApiOkResponse({ type: FavoriteListingDto, description: 'Already saved' })
  async add(
    @CurrentUser() user: AuthenticatedUser,
    @Param('listingId', new ParseUUIDPipe()) listingId: string,
    @Res({ passthrough: true }) response: StatusResponseLike,
  ): Promise<FavoriteListingDto> {
    const result = await this.favorites.add(user, listingId);
    response.status(result.created ? 201 : 200);
    return result.item;
  }

  @Delete(':listingId')
  @HttpCode(204)
  @ApiParam({ name: 'listingId', format: 'uuid' })
  @ApiOperation({ summary: 'Remove a saved listing (idempotent 204)' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('listingId', new ParseUUIDPipe()) listingId: string,
  ): Promise<void> {
    await this.favorites.remove(user, listingId);
  }
}
