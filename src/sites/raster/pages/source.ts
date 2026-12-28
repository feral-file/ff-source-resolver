import type {
  ArtworkSourceFinding,
  ResolveArtworkSourcesContext,
  TokenCoords,
} from '../../../types';
import { rasterSupportedChain } from '../chain';
import type { RasterArtworkWithTokens, RasterGraphqlToken } from '../graphql';
import {
  rasterEnrichmentArtwork,
  resolveRasterArtworkWithTokens,
  resolveRasterTokenByRef,
} from '../graphql';
import {
  rasterDisplayPreviewUrl,
  rasterPlaybackUrl,
  rasterThumbnailUrl,
  type RasterPreviewMedia,
} from '../preview';
import { parseRasterArtwork } from './artwork';
import { parseRasterToken } from './token';

const RASTER_KIT_ORIGIN = 'https://kit.raster.art';
/**
 * Filebase is this package's own choice of IPFS gateway for Raster content,
 * not a gateway Raster itself operates or returns. Every Raster IPFS
 * reference -- a raw `ipfs://` URI or a plain HTTPS gateway URL -- resolves
 * through it, never through whatever gateway host Raster's own indexing
 * happened to attach. Raster's own gateway choices have gone dead or
 * non-resolving in the wild (retired Infura mirrors, a DNS-dead
 * `onchfs.fxhash2.xyz`), and `ipfs.io` is known to throttle non-browser
 * fetches org-wide, so this resolver never serves either (feral-file#3583,
 * owner decision 2026-11-06).
 */
const FILEBASE_IPFS_GATEWAY = 'https://ipfs.filebase.io/ipfs/';
/**
 * Kit token-detail lookups run 50 at a time: parallel enough that a large
 * webapp series finishes in a handful of rounds, bounded enough not to dogpile
 * the API or a Worker's connection pool.
 */
const DETAIL_FETCH_BATCH_SIZE = 50;

/**
 * The kit REST detail's media metadata. Unlike the GraphQL `Media` type,
 * the kit `TokenMetadataModel` carries no separate normalized/raw reference
 * (verified against https://kit.raster.art/openapi.json, 2026-11-06) --
 * `content_url` is already a raw `ipfs://` URI when Raster's REST data has
 * resolved to one, so `browserContentUrl` handles both forms this field can
 * take without a second field to prefer.
 */
interface RasterMediaMetadata {
  content_type?: string | null;
  content_url?: string | null;
  metadata_source_url?: string | null;
  media_hash?: string | null;
  media_type?: string | null;
  preview_hash?: string | null;
  preview_type?: string | null;
}

interface RasterTokenDetail {
  title?: string | null;
  description?: string | null;
  metadata?: RasterMediaMetadata | null;
}

/**
 * ArtworkLevelMeta is the series-wide presentation data every finding shares.
 */
interface ArtworkLevelMeta {
  description?: string;
  artists?: ArtworkSourceFinding['artists'];
  creditLine?: string;
}

/**
 * resolveRasterArtworkSources resolves playable media plus presentation
 * metadata for Raster tokens, without touching raster.art pages (they sit
 * behind a bot-protection checkpoint).
 *
 * Direct token pages use the kit REST detail. Artwork pages reuse the GraphQL
 * enumeration handed over via enrichmentContext (or run it themselves), then
 * fetch kit REST details only for tokens whose GraphQL contentUrl is empty —
 * in practice the `webapp` artworks whose live renderer URL exists nowhere
 * else.
 */
export async function resolveRasterArtworkSources(
  url: URL,
  coords: readonly TokenCoords[],
  fetchImpl: typeof fetch,
  context?: ResolveArtworkSourcesContext
): Promise<readonly ArtworkSourceFinding[]> {
  const parsedToken = parseRasterToken(url);
  if (parsedToken?.kind === 'token') {
    const coordsByKey = requestedCoords(coords);
    const requested = coordsByKey.get(coordsKey(parsedToken.coords));
    if (!requested) {
      return [];
    }
    // Check GraphQL `tokenByRef` alongside the keyless kit detail endpoint so
    // direct token links honor `media.displayPreference` (which the kit REST
    // schema does not carry) while still falling back cleanly to kit detail
    // when GraphQL is unavailable or omits webapp content URLs.
    const [graphqlToken, detail] = await Promise.all([
      resolveRasterTokenByRef(requested, fetchImpl),
      fetchRasterToken(requested, fetchImpl),
    ]);
    const artworkSource =
      (graphqlToken ? graphqlDisplaySource(graphqlToken) : null) ??
      (detail ? mediaSource(detail.metadata) : null) ??
      (graphqlToken ? rasterPlaybackUrl(graphqlToken) : null);
    if (!artworkSource) {
      return [];
    }
    return [
      {
        coords: requested,
        artworkSource,
        ...optionalText('title', graphqlToken?.name, detail?.title),
        ...optionalText('description', detail?.description),
        ...optionalUrl(
          'thumbnail',
          (graphqlToken ? rasterThumbnailUrl(graphqlToken) : null) ??
            metadataThumbnail(detail?.metadata)
        ),
        ...optionalMetadataUri(detail?.metadata),
        ...optionalStandard(graphqlToken?.tokenStandard ?? null),
      },
    ];
  }

  const parsedArtwork = parseRasterArtwork(url);
  if (parsedArtwork?.kind !== 'raster-artwork') {
    return [];
  }

  const artwork =
    rasterEnrichmentArtwork(context?.enrichmentContext) ??
    (await resolveRasterArtworkWithTokens(parsedArtwork.slug, fetchImpl));
  return artwork ? graphqlArtworkSources(artwork, coords, fetchImpl) : [];
}

/**
 * graphqlArtworkSources builds findings from the shared GraphQL enumeration,
 * fetching kit details only where GraphQL's contentUrl is empty.
 */
async function graphqlArtworkSources(
  artwork: RasterArtworkWithTokens,
  coords: readonly TokenCoords[],
  fetchImpl: typeof fetch
): Promise<ArtworkSourceFinding[]> {
  const remaining = requestedCoords(coords);
  const matches: Array<{ requested: TokenCoords; token: RasterGraphqlToken; mintIndex: number }> =
    [];
  for (const [mintIndex, token] of artwork.tokens.entries()) {
    // The enumeration keeps the connection's shape, so a token's position is
    // the mint index Raster ordered it by. Raster exposes the index itself
    // only over REST, and measured across six series with no per-token name
    // (600 tokens) the two agree exactly; the series whose index is 1-based
    // all carry names, so the derivation below never runs for them.
    const key = graphqlTokenKey(token);
    const requested = key ? remaining.get(key) : undefined;
    if (key && requested) {
      remaining.delete(key);
      matches.push({ requested, token, mintIndex });
    }
  }

  // A kit detail lookup costs one request per token, so it is the last resort:
  // it runs only for tokens the GraphQL enumeration could describe with neither
  // an original content URL (or preferred display preview) nor a usable CDN preview.
  const needDetail = matches.filter(
    ({ token }) => !graphqlDisplaySource(token) && !rasterPlaybackUrl(token)
  );
  const details = new Map<string, RasterTokenDetail | null>();
  await forEachBatch(needDetail, async ({ requested, token }) => {
    const detail = await fetchRasterTokenByChainId(
      token.chainId,
      token.contractAddress,
      token.tokenId,
      fetchImpl
    );
    details.set(coordsKey(requested), detail);
  });

  const meta = artworkMeta(artwork);
  const results = new Map<string, ArtworkSourceFinding>();
  for (const { requested, token, mintIndex } of matches) {
    const key = coordsKey(requested);
    const detail = details.get(key) ?? null;
    const artworkSource =
      graphqlDisplaySource(token) ??
      rasterPlaybackUrl(token) ??
      (detail ? mediaSource(detail.metadata) : null);
    if (!artworkSource) {
      continue;
    }
    results.set(key, {
      coords: requested,
      artworkSource,
      ...optionalText('title', token.name, detail?.title, seriesTitle(artwork.title, mintIndex)),
      ...optionalText('description', detail?.description, meta.description),
      ...(meta.artists ? { artists: meta.artists } : {}),
      ...(meta.creditLine ? { creditLine: meta.creditLine } : {}),
      ...optionalUrl(
        'thumbnail',
        rasterThumbnailUrl(token) ?? metadataThumbnail(detail?.metadata)
      ),
      ...optionalMetadataUri(detail?.metadata),
      ...optionalStandard(token.tokenStandard),
    });
  }

  return coords.flatMap((value) => {
    const finding = results.get(coordsKey(value));
    return finding ? [finding] : [];
  });
}

/**
 * seriesTitle names an edition the way Raster names it when the token carries
 * no metadata name of its own: the artwork title followed by the mint index.
 * Reproducing that convention keeps generative series -- where every name is
 * empty -- from arriving as a wall of untitled items.
 */
function seriesTitle(artworkTitle: string | undefined, mintIndex: number): string | undefined {
  const title = artworkTitle?.trim();
  return title ? `${title} #${String(mintIndex)}` : undefined;
}

function artworkMeta(artwork: RasterArtworkWithTokens): ArtworkLevelMeta {
  return {
    ...(artwork.description ? { description: artwork.description } : {}),
    ...(artwork.artists.length > 0 ? { artists: artwork.artists } : {}),
    ...(artwork.platformName ? { creditLine: artwork.platformName } : {}),
  };
}

async function forEachBatch<T>(
  items: readonly T[],
  handler: (item: T) => Promise<void>
): Promise<void> {
  for (let start = 0; start < items.length; start += DETAIL_FETCH_BATCH_SIZE) {
    await Promise.all(items.slice(start, start + DETAIL_FETCH_BATCH_SIZE).map(handler));
  }
}

async function fetchRasterToken(
  coords: TokenCoords,
  fetchImpl: typeof fetch
): Promise<RasterTokenDetail | null> {
  const endpoint =
    `/token/${encodeURIComponent(coords.chain)}/` +
    `${encodeURIComponent(coords.contract)}/${encodeURIComponent(coords.tokenId)}`;
  return fetchRasterJson<RasterTokenDetail>(endpoint, fetchImpl);
}

/**
 * fetchRasterTokenByChainId addresses the kit detail endpoint with the raw
 * source chain id (`eip155:1`, `tezos:…`) exactly as Raster reported it,
 * which the kit API accepts alongside the chain-name form.
 */
async function fetchRasterTokenByChainId(
  chainId: string | null,
  contract: string | null,
  tokenId: string | null,
  fetchImpl: typeof fetch
): Promise<RasterTokenDetail | null> {
  if (!chainId || !contract || !tokenId) {
    return null;
  }
  const endpoint =
    `/token/${encodeURIComponent(chainId)}/` +
    `${encodeURIComponent(contract)}/${encodeURIComponent(tokenId)}`;
  return fetchRasterJson<RasterTokenDetail>(endpoint, fetchImpl);
}

async function fetchRasterJson<T>(path: string, fetchImpl: typeof fetch): Promise<T | null> {
  return fetchRasterUrlJson(new URL(path, RASTER_KIT_ORIGIN), fetchImpl);
}

async function fetchRasterUrlJson<T>(url: URL, fetchImpl: typeof fetch): Promise<T | null> {
  try {
    const response = await fetchImpl(url.toString(), { headers: { Accept: 'application/json' } });
    return response.ok ? ((await response.json().catch(() => null)) as T | null) : null;
  } catch {
    return null;
  }
}

/**
 * optionalText takes the first non-blank candidate. Raster reports absent
 * strings inconsistently -- GraphQL returns `""` for an Art Blocks token name
 * where the kit detail has the real one -- so `??` would stop at the empty
 * string and drop a value that exists one source over.
 */
function optionalText(
  key: 'title' | 'description',
  ...values: Array<string | null | undefined>
): Partial<ArtworkSourceFinding> {
  for (const value of values) {
    const text = value?.replace(/\s+/g, ' ').trim();
    if (text) {
      return { [key]: text };
    }
  }
  return {};
}

function optionalUrl(
  key: 'thumbnail' | 'metadataUri',
  value: string | null | undefined
): Partial<ArtworkSourceFinding> {
  const url = value ? browserContentUrl(value) : null;
  return url ? { [key]: url } : {};
}

function metadataThumbnail(metadata: RasterMediaMetadata | null | undefined): string | null {
  return (
    rasterThumbnailUrl(metadataPreview(metadata)) ?? rasterThumbnailUrl(metadataMedia(metadata))
  );
}

/** The kit detail's two hash/type pairs, never mixed with each other. */
function metadataPreview(
  metadata: RasterMediaMetadata | null | undefined
): RasterPreviewMedia {
  return {
    previewHash: metadata?.preview_hash,
    previewType: metadata?.preview_type,
    contentType: metadata?.content_type,
  };
}

function metadataMedia(metadata: RasterMediaMetadata | null | undefined): RasterPreviewMedia {
  return {
    previewHash: metadata?.media_hash,
    previewType: metadata?.media_type,
    contentType: metadata?.content_type,
  };
}

function optionalMetadataUri(
  metadata: RasterMediaMetadata | null | undefined
): Partial<ArtworkSourceFinding> {
  return optionalUrl('metadataUri', metadata?.metadata_source_url);
}

function optionalStandard(tokenStandard: string | null): Partial<ArtworkSourceFinding> {
  const standard = tokenStandard?.toLowerCase();
  return standard === 'erc721' || standard === 'erc1155' || standard === 'fa2'
    ? { standard }
    : {};
}

/**
 * graphqlDisplaySource honors Raster's `Media.displayPreference` when it asks
 * for `PREVIEW` (e.g. static generative works whose live renderer is not
 * preferred over the ingested full-resolution render), falling back to the
 * original content URL otherwise or when no full-resolution preview rendition
 * is listed for the profile.
 */
function graphqlDisplaySource(token: RasterGraphqlToken): string | null {
  if (token.displayPreference?.trim().toUpperCase() === 'PREVIEW') {
    const preview = rasterDisplayPreviewUrl(token);
    if (preview) {
      return preview;
    }
  }
  return graphqlContentUrl(token);
}

/**
 * graphqlContentUrl prefers the GraphQL media's normalized `ipfs://`
 * reference over `contentUrl`: Raster's own `contentUrl` carries whatever
 * HTTPS gateway host its indexing attached, which has been observed dead or
 * non-resolving, while `normalizedContentUrl` carries the same content as a
 * gateway-independent reference this package resolves through Filebase
 * itself (feral-file#3583).
 */
function graphqlContentUrl(token: RasterGraphqlToken): string | null {
  return browserContentUrl(token.normalizedContentUrl) ?? browserContentUrl(token.contentUrl);
}

function mediaSource(metadata: RasterMediaMetadata | null | undefined): string | null {
  const original = browserContentUrl(metadata?.content_url);
  if (original) {
    return original;
  }
  return (
    rasterPlaybackUrl(metadataMedia(metadata)) ?? rasterPlaybackUrl(metadataPreview(metadata))
  );
}

function browserContentUrl(value: string | null | undefined): string | null {
  const candidate = value?.trim();
  if (!candidate) {
    return null;
  }
  if (candidate.startsWith('ipfs://')) {
    const path = candidate.slice('ipfs://'.length).replace(/^ipfs\//, '');
    return path ? `${FILEBASE_IPFS_GATEWAY}${path}` : null;
  }
  if (candidate.startsWith('ar://')) {
    const path = candidate.slice('ar://'.length);
    return path ? `https://arweave.net/${path}` : null;
  }
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return null;
    }
    const ipfsPath = ipfsGatewayPath(url.pathname);
    return ipfsPath ? `${FILEBASE_IPFS_GATEWAY}${ipfsPath}${url.search}${url.hash}` : url.toString();
  } catch {
    return null;
  }
}

/**
 * ipfsGatewayPath recognizes a `/ipfs/<cid>` path on any host. The CID is
 * the contract, not the hostname serving it -- the same rule ff-app's
 * `ipfsMediaCandidates` and ff-player's `isContentAddressed` apply when
 * recognizing a plain gateway URL as IPFS content regardless of which host
 * served it. A real CID is at least 46 characters (CIDv0's `Qm...` base58
 * form); anything shorter is treated as an ordinary path segment rather than
 * risking a false match on an unrelated URL that merely contains `/ipfs/`.
 */
function ipfsGatewayPath(pathname: string): string | null {
  const match = /^\/ipfs\/([A-Za-z0-9]+)((?:\/[^?#]*)?)$/.exec(pathname);
  return match && match[1].length >= 46 ? `${match[1]}${match[2]}` : null;
}

function graphqlTokenKey(token: RasterGraphqlToken): string | null {
  const chain = rasterSupportedChain(token.chainId);
  if (!chain || !token.contractAddress || !token.tokenId) {
    return null;
  }
  return coordsKey({
    chain,
    contract: token.contractAddress,
    tokenId: token.tokenId,
  });
}

function requestedCoords(coords: readonly TokenCoords[]): Map<string, TokenCoords> {
  return new Map(coords.map((value) => [coordsKey(value), value]));
}

function coordsKey(coords: TokenCoords): string {
  // Ethereum hex addresses are case-insensitive after validation, while Tezos
  // Base58 contracts must retain their exact casing.
  const contract = coords.chain === 'ethereum' ? coords.contract.toLowerCase() : coords.contract;
  return `${coords.chain}:${contract}:${coords.tokenId}`;
}
