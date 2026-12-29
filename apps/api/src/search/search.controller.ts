import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/auth';
import { Paginated } from '../common/http';
import { PublicListingDto } from '../listings/dto/listing-responses.dto';
import { SearchListingsQueryDto } from './search-query.dto';
import { SearchService } from './search.service';

@ApiTags('search')
@Public()
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get('listings')
  @ApiOperation({
    summary: 'Search active listings (full-text, filters, geospatial radius, cursor pagination)',
  })
  @ApiOkResponse({
    type: PublicListingDto,
    isArray: true,
    description: 'Cursor-paginated public listing DTOs (plus distance_km when coordinates were supplied) inside { data, meta }',
  })
  searchListings(@Query() query: SearchListingsQueryDto): Promise<Paginated<PublicListingDto>> {
    return this.search.search(query);
  }
}
