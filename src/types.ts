export type IndexerChain = 'ethereum' | 'tezos';

export interface TokenCoords {
  chain: IndexerChain;
  contract: string;
  tokenId: string;
}

/**
 * FindingArtistLink is one external profile link the source publishes for an
 * artist. `url` is always a full http(s) URL -- a bare handle the source holds
 * (a Twitter username, say) is dropped rather than turned into a URL, because
 * building one means knowing each network's URL scheme, which is the caller's
 * business to keep current. `type` is the source's own label for the link
 * (`website`, `twitter`, `instagram`, ...) when it has one, verbatim.
 */
export interface FindingArtistLink {
  url: string;
  type?: string;
}

/**
 * FindingArtist is one creator credited by the source. Only `name` is
 * required; every other field is the source's profile of that artist and is
 * present only when the source publishes it. All of it is verbatim apart from
 * trimming, de-duplication and dropping what could never be valid, because
 * the library extracts source identity and does not build display documents.
 *
 * `addresses` are the wallets the source attributes to that artist. EVM
 * addresses arrive in whatever case the source uses and Tezos addresses are
 * case-sensitive, so this package normalises neither. Which of those wallets a
 * caller may treat as an identity -- DP-1, for one, refuses contract
 * addresses -- is the caller's rule, not this package's.
 */
export interface FindingArtist {
  name: string;
  addresses?: readonly string[];
  /**
   * The source's own URL slug for the artist, when it has one. Producer-scoped:
   * a label for building links back to the source, never an identity.
   */
  slug?: string;
  /**
   * The source's published biography as plain text, paragraphs separated by
   * blank lines, trimmed at the ends only. Markup is not stripped: a source
   * that publishes markdown hands it over as markdown.
   */
  bio?: string;
  /** A browser-loadable http(s) URL of the artist's portrait or profile image. */
  avatar?: string;
  links?: ReadonlyArray<FindingArtistLink>;
}

/**
 * ArtworkSourceFinding pairs token identity with a browser-loadable artwork
 * URL returned by a marketplace page or keyless public API.
 *
 * The optional presentation fields let adapters surface everything a caller
 * needs to build a display document without a downstream indexer: they are
 * best-effort, absent whenever the marketplace does not expose them, and every
 * adapter that only knows a source URL keeps returning the two-field shape.
 */
export interface ArtworkSourceFinding {
  coords: TokenCoords;
  artworkSource: string;
  title?: string;
  description?: string;
  artists?: ReadonlyArray<FindingArtist>;
  creditLine?: string;
  /** Browser-loadable still image for thumbnails, not the artwork itself. */
  thumbnail?: string;
  /** The token's metadata document URL (tokenURI), when the source exposes it. */
  metadataUri?: string;
  standard?: 'erc721' | 'erc1155' | 'fa2';
}

export type MarketplaceSource =
  | 'objkt'
  | 'artblocks'
  | 'fxhash'
  | 'feralfile'
  | 'opensea'
  | 'superrare'
  | 'neort'
  | 'verse'
  | 'raster';

export type ParsedFindInput =
  | { kind: 'token'; coords: TokenCoords; source: 'raw' | MarketplaceSource }
  | { kind: 'address'; chain: IndexerChain; address: string }
  /**
   * A feralfile.com URL of any shape. `identifier` is the page's path, kept
   * only as a display fallback -- resolution reads the page's own declared
   * DP-1 document (see src/sites/feralfile/dp1.ts), never the path shape.
   */
  | { kind: 'ff-url'; identifier: string }
  | { kind: 'objkt-collection'; slug: string }
  | { kind: 'objkt-alias'; alias: string; tokenId: string }
  | { kind: 'ab-collection'; slug: string }
  | { kind: 'os-collection'; slug: string }
  | { kind: 'fxhash-iteration'; slug: string }
  | { kind: 'fxhash-project'; slug: string }
  | { kind: 'neort-art'; id: string }
  | { kind: 'verse-series'; slug: string }
  | { kind: 'raster-artwork'; slug: string }
  | { kind: 'unsupported'; reason: string };

/**
 * SourcePlaylist is a DP-1 playlist a source page itself declares, handed back
 * unmodified. This package neither builds nor signs it, and does not verify
 * its signatures: that is the consumer's job.
 */
export interface SourcePlaylist {
  source: MarketplaceSource;
  /** Where the document was read from. */
  url: string;
  /**
   * The document text as served. Pass this on when the document must stay as
   * its publisher signed it, rather than re-serializing `playlist`.
   */
  body: string;
  /**
   * The parsed document. Only its envelope is checked (an object with a
   * non-empty `items` array); it is not validated against the DP-1 schema.
   */
  playlist: Readonly<Record<string, unknown>> & { readonly items: readonly unknown[] };
}

export interface ResolveDeclaredPlaylistOptions {
  fetch?: typeof fetch;
  /** The already-fetched page body; skips the page request. */
  html?: string | null;
}

export interface SourceSiteAdapter {
  readonly source: MarketplaceSource;
  readonly hosts: readonly string[];
  parseUrl(url: URL): ParsedFindInput;
  extractFromHtml?(url: URL, html: string): ParsedFindInput | null;
  extractTokensFromHtml?(url: URL, html: string): readonly ParsedFindInput[];
  extractTitleFromHtml?(url: URL, html: string, parsed: ParsedFindInput | null): string | null;
  resolveFromApi?(
    url: URL,
    parsed: ParsedFindInput | null,
    fetchImpl: typeof fetch
  ): Promise<SingleTokenFindingsResult>;
  resolveTokensFromApi?(
    url: URL,
    parsed: ParsedFindInput | null,
    fetchImpl: typeof fetch,
    context?: ResolveTokensFromApiContext
  ): Promise<TokenFindingsResult>;
  resolveArtworkSources?(
    url: URL,
    coords: readonly TokenCoords[],
    fetchImpl: typeof fetch,
    context?: ResolveArtworkSourcesContext
  ): Promise<readonly ArtworkSourceFinding[]>;
  resolveDeclaredPlaylist?(
    url: URL,
    fetchImpl: typeof fetch,
    html?: string | null
  ): Promise<SourcePlaylist | null>;
  /**
   * skipStaticFetch declares that this site is resolved from its API rather
   * than its pages, so the generic pipeline should not fetch the page first.
   * Set it where the page request is known to fail -- raster.art answers
   * non-browser fetchers with a bot-protection challenge -- so the resolver
   * does not spend a request on a guaranteed miss. Caller-supplied HTML and
   * rendered output still reach extractFromHtml as usual.
   */
  skipStaticFetch?: boolean;
}

export interface ResolveTokensFromApiContext {
  /**
   * html carries the already-fetched page body into API resolvers that need
   * page state such as an internal project id before querying a public API.
   */
  html?: string | null;
  /**
   * limit is the maximum number of usable token findings the caller needs.
   * Adapters should use it to stop pagination early when the source API allows
   * bounded reads, while returning hasMore when additional source tokens exist.
   */
  limit?: number;
}

export interface ResolveArtworkSourcesContext {
  html?: string | null;
  /**
   * enrichmentContext carries an adapter-defined payload from
   * resolveTokensFromApi into resolveArtworkSources so a source that already
   * enumerated its tokens once is not asked to enumerate them again.
   */
  enrichmentContext?: unknown;
}

export type TokenFindingsResult =
  | readonly ParsedFindInput[]
  | {
      findings: readonly ParsedFindInput[];
      title?: string;
      hasMore?: boolean;
      /**
       * enrichmentContext is an opaque adapter payload replayed into the same
       * adapter's resolveArtworkSources call for this resolution.
       */
      enrichmentContext?: unknown;
    };

export type SingleTokenFindingsResult =
  | ParsedFindInput
  | null
  | {
      finding: ParsedFindInput | null;
      title?: string;
    };

/**
 * HeadlessPageRenderer is the vendor-neutral browser hook used after URL
 * parsing and static DOM lookup miss. Implementations return rendered HTML;
 * callers choose and operate the browser infrastructure outside this package.
 */
export interface HeadlessPageRenderer {
  render(url: string): Promise<string | null>;
}

export interface ResolveTokenInfoOptions {
  fetch?: typeof fetch;
  renderer?: HeadlessPageRenderer;
  /**
   * html is page markup the caller already holds for this URL -- a cache, or
   * output from a browser it drives itself. It is used in place of the
   * resolver's own page request, and is the way to reach the DOM extractors
   * for a site whose adapter sets skipStaticFetch because its pages refuse
   * ordinary fetchers.
   */
  html?: string;
  /**
   * Resolves browser-loadable artwork URLs in addition to token coordinates.
   * This may inspect page content or call a keyless marketplace API.
   */
  includeArtworkSource?: boolean;
}

/**
 * ResolveTokenInfosOptions configures collection-style token resolution.
 * limit bounds the number of token coordinates returned while preserving the
 * source fallback order and hasMore reporting.
 */
export interface ResolveTokenInfosOptions extends ResolveTokenInfoOptions {
  limit?: number;
}

export type TokenInfoResolutionMethod = 'url' | 'dom' | 'headless' | 'api';

export type TokenInfoResolution =
  | {
      kind: 'token';
      method: TokenInfoResolutionMethod;
      source: 'raw' | MarketplaceSource;
      coords: TokenCoords;
      artworkSource?: string;
    }
  | { kind: 'not-found'; reason: string };

export type TokenInfosResolution =
  | {
      kind: 'tokens';
      method: TokenInfoResolutionMethod;
      source: 'raw' | MarketplaceSource;
      coords: TokenCoords[];
      title?: string;
      hasMore?: boolean;
      artworkSources?: ArtworkSourceFinding[];
    }
  | { kind: 'not-found'; reason: string };
