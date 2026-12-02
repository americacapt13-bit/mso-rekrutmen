/**
 * Standard pagination parameters for repository query operations.
 */
export interface PaginationParams {
  readonly skip: number;
  readonly take: number;
}

/**
 * Standard paginated query result wrapper.
 */
export interface PaginatedResult<T> {
  readonly items: readonly T[];
  readonly totalCount: number;
}
