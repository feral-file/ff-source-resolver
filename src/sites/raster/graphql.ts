import { cleanFindingArtist } from '../../helpers';
import type { FindingArtist, TokenCoords } from '../../types';
import type { RasterPreviewDimensions } from './preview';

const RASTER_GRAPHQL_ENDPOINT = 'https://api.raster.art/graphql';
const RASTER_CHAIN_IDS: Readonly<Record<TokenCoords['chain'], string>> = {
  ethereum: 'eip155:1',
  tezos: 'tezos:NetXdQprcVkpaWU',
};
/**
 * Raster caps the tokens connection at 250 rows and silently truncates a
 * larger `first` rather than erroring, so 250 is both the maximum and the
 * cheapest page: a 999-token series takes 4 requests instead of 10, measured
 * at 1.3s against 3.2s.
 */
const RASTER_GRAPHQL_PAGE_SIZE = 250;
const RASTER_GRAPHQL_MAX_PAGES = 20;

/**
 * RasterGraphqlToken is one row of the artwork's token connection, kept in
 * Raster's own vocabulary (CAIP-2 chainId, upper-case TokenStandard enum) so
 * callers decide how to map chains and standards.
 */
export interface RasterGraphqlToken {
  chainId: string | null;
  contractAddress: string | null;
  tokenId: string;
  tokenStandard: string | null;
  name: string | null;
  contentUrl: string | null;
  /**
   * The same content, already carried as a raw `ipfs://` reference rather
   * than whatever HTTPS gateway host Raster's own indexing attached to
   * `contentUrl` -- which has been observed dead or non-resolving (a retired
   * Infura mirror, a DNS-dead onchfs host). Prefer this over `contentUrl`
   * whenever present.
   */
  normalizedContentUrl: string | null;
  previewHash: string | null;
  previewType: string | null;
  contentType: string | null;
  displayPreference: string | null;
  dimensions: RasterPreviewDimensions | null;
}

/**
 * RasterArtworkWithTokens is everything one paginated artworkBySlug query
 * exposes: artwork-level presentation metadata plus the token inventory.
 */
export interface RasterArtworkWithTokens {
  id: string;
  title?: string;
  description?: string;
  artists: ReadonlyArray<FindingArtist>;
  platformName?: string;
  tokens: readonly RasterGraphqlToken[];
  hasMore: boolean;
}

interface RasterGraphqlTokenRow {
  chainId?: string | null;
  contractAddress?: string | null;
  tokenId?: string | number | null;
  tokenStandard?: string | null;
  name?: string | null;
  media?: {
    contentUrl?: string | null;
    normalizedContentUrl?: string | null;
    previewHash?: string | null;
    previewType?: string | null;
    contentType?: string | null;
    displayPreference?: string | null;
    dimensions?: {
      width?: number | null;
      height?: number | null;
    } | null;
  } | null;
}

interface RasterTokenByRefResponse {
  errors?: unknown[];
  data?: {
    tokenByRef?: RasterGraphqlTokenRow | null;
  };
}

interface RasterArtworkWithTokensResponse {
  errors?: unknown[];
  data?: {
    artworkBySlug?: {
      id?: string | number;
      title?: string | null;
      description?: string | null;
      artists?: Array<{
        name?: string | null;
        slug?: string | null;
        bio?: string | null;
        addresses?: Array<string | null> | null;
      } | null> | null;
      platform?: { name?: string | null } | null;
      tokens?: {
        totalCount?: number;
        pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } | null;
        nodes?: Array<RasterGraphqlTokenRow | null> | null;
      } | null;
    } | null;
  };
}

type RasterArtworkWithTokensNode = NonNullable<
  NonNullable<RasterArtworkWithTokensResponse['data']>['artworkBySlug']
>;
type RasterTokenConnection = NonNullable<RasterArtworkWithTokensNode['tokens']>;
type RasterPageInfo = NonNullable<RasterTokenConnection['pageInfo']>;

const RASTER_TOKEN_FIELDS =
  'chainId contractAddress tokenId tokenStandard name ' +
  'media { contentUrl normalizedContentUrl previewHash previewType contentType displayPreference dimensions { width height } }';

const RASTER_TOKEN_BY_REF_QUERY =
  `query TokenByRef($ref: TokenRefInput!) { tokenByRef(ref: $ref) { ${RASTER_TOKEN_FIELDS} } }`;

const RASTER_ARTWORK_WITH_TOKENS_QUERY =
  'query ArtworkWithTokens($slug: String!, $first: Int!, $after: String) {' +
  ' artworkBySlug(slug: $slug) {' +
  ' id title description artists { name slug bio addresses } platform { name }' +
  ' tokens(first: $first, after: $after) {' +
  ' totalCount pageInfo { hasNextPage endCursor }' +
  ` nodes { ${RASTER_TOKEN_FIELDS} } } } }`;

/**
 * resolveRasterTokenByRef reads one token's GraphQL record (including
 * `media.displayPreference` and `dimensions`) by on-chain coordinates. Returns
 * null when GraphQL is unavailable or does not cover the token so direct token
 * URLs can fall back to the keyless kit detail endpoint.
 */
export async function resolveRasterTokenByRef(
  coords: TokenCoords,
  fetchImpl: typeof fetch
): Promise<RasterGraphqlToken | null> {
  const body = await postRasterGraphql<RasterTokenByRefResponse>(
    fetchImpl,
    RASTER_TOKEN_BY_REF_QUERY,
    {
      ref: {
        chainId: RASTER_CHAIN_IDS[coords.chain],
        contractAddress: coords.contract,
        tokenId: coords.tokenId,
      },
    }
  );
  if (Array.isArray(body?.errors) && body.errors.length > 0) {
    return null;
  }
  const row = body?.data?.tokenByRef;
  return row ? graphqlTokenFromRow(row) : null;
}

/**
 * resolveRasterArtworkWithTokens resolves an artwork slug to its metadata and
 * full token inventory through the paginated artworkBySlug tokens connection.
 *
 * One query shape covers nearly everything this package needs from Raster:
 * coordinates, token standard, per-token name, the original content URL for
 * non-webapp media, and preview hashes for thumbnails. Only webapp content
 * URLs are missing (empty in GraphQL) and require the kit REST detail call.
 *
 * limit bounds how many token rows the caller needs; pagination stops as soon
 * as that many rows are collected, with hasMore reporting the remainder.
 */
export async function resolveRasterArtworkWithTokens(
  slug: string,
  fetchImpl: typeof fetch,
  limit?: number,
  countsTowardLimit: (token: RasterGraphqlToken) => boolean = () => true
): Promise<RasterArtworkWithTokens | null> {
  let after: string | null = null;
  let artwork: RasterArtworkWithTokens | null = null;
  const tokens: RasterGraphqlToken[] = [];
  let usable = 0;
  let hasMore = false;

  for (let page = 0; page < RASTER_GRAPHQL_MAX_PAGES; page += 1) {
    // Always ask for a full page. A limit counts tokens the caller can use,
    // and rows this package drops -- an artwork also minted on a chain it does
    // not resolve -- are not knowable before they arrive, so sizing the
    // request by the limit would stop paging on rows that count for nothing.
    const first = RASTER_GRAPHQL_PAGE_SIZE;
    const body: RasterArtworkWithTokensResponse | null =
      await postRasterGraphql<RasterArtworkWithTokensResponse>(
        fetchImpl,
        RASTER_ARTWORK_WITH_TOKENS_QUERY,
        { slug, first, ...(after ? { after } : {}) }
      );
    // Every page must be provably whole before its rows join the inventory.
    // A caller cannot tell a 100-token series from one whose second page came
    // back damaged, so anything less than a complete page fails the whole
    // enumeration rather than shortening it silently. GraphQL reports
    // field-level failures as `errors` beside a 200 body, so a present `data`
    // is not on its own evidence of a good read.
    if (Array.isArray(body?.errors) && body.errors.length > 0) {
      return null;
    }
    const node: RasterArtworkWithTokensNode | null | undefined = body?.data?.artworkBySlug;
    if (node?.id == null) {
      return null;
    }
    const connection: RasterTokenConnection | null | undefined = node.tokens;
    if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) {
      return null;
    }
    const pageInfo: RasterPageInfo = connection.pageInfo;
    // `hasNextPage` is the connection's own answer to "am I done", and the
    // schema declares it non-null. Reading an absent one as "no more pages"
    // would end the walk early and call the result complete, so a missing or
    // mistyped one is a damaged page.
    if (typeof pageInfo.hasNextPage !== 'boolean') {
      return null;
    }
    if (pageInfo.hasNextPage && !pageInfo.endCursor) {
      // More pages exist and there is no way to ask for them.
      return null;
    }
    if (!artwork) {
      artwork = {
        id: String(node.id),
        ...(node.title ? { title: node.title } : {}),
        ...(node.description ? { description: node.description } : {}),
        artists: (node.artists ?? []).flatMap((artist): FindingArtist[] => {
          const cleaned = artist ? graphqlArtist(artist) : null;
          return cleaned ? [cleaned] : [];
        }),
        ...(node.platform?.name ? { platformName: node.platform.name } : {}),
        tokens,
        hasMore: false,
      };
    }
    // Every node keeps its place, including one Raster describes in a way this
    // package cannot use. Rows are judged where they are consumed -- coordinate
    // mapping drops them, and the caller's limit does not count them -- so the
    // array stays the shape of the connection and a token's position in it is
    // the mint index the connection ordered it by. A missing id becomes an
    // empty string rather than passing through String(), which would fabricate
    // the literal "null" and read as a real id downstream.
    for (const row of connection.nodes) {
      const token = graphqlTokenFromRow(row);
      tokens.push(token);
      if (countsTowardLimit(token)) {
        usable += 1;
      }
    }
    const nextPage = pageInfo.hasNextPage === true;
    if (limit != null && usable >= limit) {
      hasMore = nextPage || usable > limit;
      break;
    }
    if (!nextPage) {
      break;
    }
    after = pageInfo.endCursor ?? null;
    // Running out of pages with more pending is the same incompleteness as a
    // failed page, and callers cannot see the difference either.
    if (page === RASTER_GRAPHQL_MAX_PAGES - 1) {
      return null;
    }
  }

  if (!artwork) {
    return null;
  }
  return { ...artwork, tokens, hasMore };
}

async function postRasterGraphql<T>(
  fetchImpl: typeof fetch,
  query: string,
  variables: Record<string, unknown>
): Promise<T | null> {
  let response: Response;
  try {
    response = await fetchImpl(RASTER_GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    return null;
  }
  if (!response.ok) {
    return null;
  }
  return (await response.json().catch(() => null)) as T | null;
}

/**
 * RasterEnrichmentContext is the payload resolveTokensFromApi hands to
 * resolveArtworkSources through the library's opaque enrichmentContext slot,
 * so one paginated GraphQL enumeration serves both passes.
 */
export interface RasterEnrichmentContext {
  artwork: RasterArtworkWithTokens;
}

/**
 * rasterEnrichmentArtwork recovers the shared enumeration from the opaque
 * context slot. The structural check keeps a foreign payload (another
 * adapter's, or a stale shape) from being misread as Raster data.
 */
export function rasterEnrichmentArtwork(context: unknown): RasterArtworkWithTokens | null {
  if (!context || typeof context !== 'object') return null;
  const artwork = (context as { artwork?: unknown }).artwork;
  if (!artwork || typeof artwork !== 'object') return null;
  const candidate = artwork as RasterArtworkWithTokens;
  if (typeof candidate.id !== 'string' || !Array.isArray(candidate.tokens)) return null;
  return candidate;
}

/**
 * graphqlArtist shapes one Raster artist for a finding. Everything here comes
 * from the same artwork query, so the profile costs no extra request. Raster
 * publishes no avatar and no links on its GraphQL `Artist`, so those stay
 * absent. The response is treated as untrusted even where Raster's schema
 * says non-null -- see `cleanFindingArtist` for the rules.
 */
function graphqlTokenFromRow(row: RasterGraphqlTokenRow | null | undefined): RasterGraphqlToken {
  return {
    chainId: row?.chainId ?? null,
    contractAddress: row?.contractAddress ?? null,
    tokenId: row?.tokenId == null ? '' : String(row.tokenId),
    tokenStandard: row?.tokenStandard ?? null,
    name: row?.name ?? null,
    contentUrl: row?.media?.contentUrl ?? null,
    normalizedContentUrl: row?.media?.normalizedContentUrl ?? null,
    previewHash: row?.media?.previewHash ?? null,
    previewType: row?.media?.previewType ?? null,
    contentType: row?.media?.contentType ?? null,
    displayPreference: row?.media?.displayPreference ?? null,
    dimensions: graphqlDimensions(row?.media?.dimensions),
  };
}

function graphqlDimensions(
  dimensions: { width?: number | null; height?: number | null } | null | undefined
): RasterPreviewDimensions | null {
  const width =
    typeof dimensions?.width === 'number' && Number.isFinite(dimensions.width) && dimensions.width > 0
      ? dimensions.width
      : null;
  const height =
    typeof dimensions?.height === 'number' &&
    Number.isFinite(dimensions.height) &&
    dimensions.height > 0
      ? dimensions.height
      : null;
  if (width === null && height === null) {
    return null;
  }
  return {
    ...(width !== null ? { width } : {}),
    ...(height !== null ? { height } : {}),
  };
}

function graphqlArtist(artist: {
  name?: string | null;
  slug?: string | null;
  bio?: string | null;
  addresses?: Array<string | null> | null;
}): FindingArtist | null {
  return cleanFindingArtist(artist);
}
