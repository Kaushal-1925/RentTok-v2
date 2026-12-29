import { ApiProperty } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { PublicListingDto } from '../../listings/dto/listing-responses.dto';

export class FavoritesQueryDto extends PaginationQueryDto {}

export class FavoriteListingDto extends PublicListingDto {
  @ApiProperty({ type: String, format: 'date-time' })
  favorited_at: string;

  @ApiProperty({ description: 'True when the listing is active and its landlord account is active' })
  is_available: boolean;
}
