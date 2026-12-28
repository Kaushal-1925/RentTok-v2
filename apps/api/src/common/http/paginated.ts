/** A page of results with cursor pagination; the envelope interceptor maps it to `{ data, meta }`. */
export class Paginated<T> {
  constructor(
    readonly items: T[],
    readonly nextCursor: string | null,
    readonly extraMeta: Record<string, unknown> = {},
  ) {}

  get hasMore(): boolean {
    return this.nextCursor !== null;
  }
}
