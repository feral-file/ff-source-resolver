# @feralfile/source-resolver

Keyless FF tooling package for extracting artwork token coordinates from source inputs.

## Scope

`@feralfile/source-resolver` resolves user-supplied source identifiers into
token information:

- chain: `ethereum` or `tezos`
- contract address
- token id

`resolveTokenInfo` returns one token coordinate for token URLs or collection
pages where a representative token can be selected. `resolveTokenInfos` returns
an array of token coordinates for collection-like inputs when a keyless static
DOM, caller-provided rendered DOM, or public API path exposes multiple tokens.
Callers can pass `{ limit: number }` to bound collection resolution; token
results include `hasMore: true` when the source exposed additional usable token
coordinates beyond the returned limit.

Artwork playback URLs are available as an opt-in enrichment:

```ts
const token = await resolveTokenInfo(url, { includeArtworkSource: true });
if (token.kind === 'token') {
  console.log(token.source); // Marketplace identity, such as "artblocks".
  console.log(token.artworkSource); // Browser-loadable artwork URL, when found.
}

const collection = await resolveTokenInfos(url, { includeArtworkSource: true });
if (collection.kind === 'tokens') {
  console.log(collection.artworkSources); // Coordinate-paired artwork URLs.
}
```

`includeArtworkSource` is disabled by default because resolving original or
playable media may require inspecting page content or calling a keyless public
API, even when token coordinates can be parsed entirely from URL components.
Collection enrichment can also request substantially more marketplace data.
Failure to resolve an artwork URL does not discard valid token coordinates;
`artworkSource` or the corresponding collection finding is simply omitted.
Presentation fields on a finding (`title`, `description`, `artists`,
`creditLine`, `thumbnail`) are best-effort and absent when the source does not
expose them. An artist (`FindingArtist`) carries whatever profile the source
publishes alongside the artwork — `addresses` (wallets, verbatim), `slug`,
`bio`, `avatar` (an http(s) URL) and `links` (full URLs only) — and nothing is
fetched just to fill it: every profile rides on a request the adapter already
makes. Today that is Raster (wallets, slug, bio), fxhash (wallet, bio, avatar;
collaborators for a collab contract), Objkt (wallets, bio, avatar, links),
SuperRare (wallets, bio, avatar; API-resolved tokens only), Verse (slug, bio,
links; series-query path only) and Feral File (wallets, bio, avatar, from the
same DP-1 document request the adapter already makes for token identity --
today this is populated for a single-artwork page's token, since that is the
only Feral File DP-1 document that currently carries artist data; a series or
exhibition page's tokens resolve with no `artists` until Feral File's own
publishing pipeline adds the field at the series level too). Art Blocks,
OpenSea and NEORT publish no artist on the requests this package makes, so
their findings carry none.
Raw token coordinates do not identify a marketplace adapter and therefore
cannot be enriched automatically.

It intentionally keeps secrets, API keys, playlist construction, DP-1 signing,
and marketplace orchestration outside the package. A playlist a source already
publishes can be read as is (see [Declared DP-1 Playlists](#declared-dp-1-playlists)). Those belong in callers or
server wrappers.

## Supported Sources

The parser currently recognizes:

- Objkt
- Art Blocks
- fxhash
- Feral File
- OpenSea
- SuperRare
- Neort
- Verse
- Raster
- raw `ethereum:{contract}:{tokenId}` and `tezos:{contract}:{tokenId}` inputs
- Ethereum and Tezos wallet addresses for caller-side catalog lookup

Collection-array resolution is supported where the source exposes keyless token
data:

- Objkt collection pages through the public Objkt GraphQL API after resolving
  the collection slug, id, or KT1 contract.
- Art Blocks collection pages through the public Art Blocks GraphQL API after
  deriving the collection project id from the page.
- fxhash project pages through the public GraphQL API; direct FX1 tokens use
  keyless TzKT token metadata because fxhash internal object ids differ from
  on-chain token ids.
- Feral File artwork, series, and exhibition pages (any URL shape, old or
  new -- an old `/exhibitions/artwork|series|shows/...` URL 301-redirects to
  the current one) through the DP-1 document the live page itself declares
  as a `<link rel="alternate" title="DP-1 playlist">` (and, for an exhibition
  that bundles multiple series, a second `title="DP-1 channel">` link to the
  document that bundles each series' own playlist). No Feral File API is
  called and no URL path shape is parsed to decide what a page is. An item
  yields token coordinates only when its `provenance.contract.chainId` names
  Ethereum mainnet (`eip155:1`) or Tezos mainnet (`tezos:NetXdQprcVkpaWU`);
  one on another network, or stating none, is omitted.
- OpenSea collection pages through embedded item JSON or rendered item cards;
  the documented full collection API requires an API key, so it stays outside
  this keyless package.
- SuperRare collection pages through the public SuperRare GraphQL API.
- Verse series pages through the public Verse GraphQL API.
- Raster artwork collection pages through Raster's public keyless GraphQL API.
  This is the only enumeration path: raster.art answers non-browser fetchers
  with a bot-protection challenge, so the adapter never requests the page, and
  Raster's REST API is the same backend rather than a second source. A GraphQL
  outage therefore resolves as not-found. Rendered token cards still reach the
  DOM extractors through `renderer`, or through `html` when the caller already
  holds the markup. With `includeArtworkSource`, per-token kit REST requests
  fill in media only for tokens the GraphQL enumeration could describe with
  neither a content URL nor a usable preview.

Neort art pages expose off-chain art IDs rather than token coordinates, so they
remain outside `resolveTokenInfos`. Their keyless page state includes an
original `resourceFileUrl`, but `includeArtworkSource` intentionally returns
only coordinate-paired findings after token resolution and therefore cannot
attach that URL to a Neort art ID. Supporting it requires a separate off-chain
source-identity result shape rather than synthetic token coordinates.

## Raster Previews

`rasterThumbnailUrl({ previewHash, previewType, contentType })` returns the
still on `bits.raster.art` for a Raster token's media, or `null`. It follows the
preview profiles Raster publishes and guesses no file name for any other, so
`svg/1` needs a `contentType` of `svg` (or one that was never read, left
`undefined`). `gif/2` gets the still `700.avif`, which Raster does not list.

`rasterDisplayPreviewUrl({ previewHash, previewType, contentType, dimensions })`
returns the full-resolution rendition on `bits.raster.art` to display when
Raster's `Media.displayPreference` is `PREVIEW`, or `null` for unlisted
profiles and `noop/1`. For width-tiered image profiles (`image/1`, `image/2*`,
`image-pixelart/1*`), it selects the smallest listed rendition covering
`dimensions` (defaulting to a 3600px target when dimensions are omitted, and
keeping `image-pixelart/1*` at or above 2400px). `svg/1` follows the same
`contentType` guard as `rasterThumbnailUrl`, and `gif/4+gif` takes `original`
only when `contentType` is `gif` or omitted (falling back to `1500-anim.gif`
otherwise).

## Declared DP-1 Playlists

Some sources publish their own DP-1 playlist for a page. `resolveDeclaredPlaylist`
returns it without going through token coordinates, so items on other chains or
with no token at all are kept:

```ts
const declared = await resolveDeclaredPlaylist('https://feralfile.com/series/source-1');
if (declared) {
  declared.body; // the document as served, signatures intact
  declared.playlist.items;
}
```

Today only Feral File does this. A page's `<link rel="alternate" title="DP-1
playlist">` is read, so an exhibition answers with its own playlist (one item
per series), not every edition. The result is `null` when there is nothing
declared (another source, a 404, no link) and the call throws when a page or its
document cannot be read. The document is not schema-validated and its
signatures are not verified.

## Validation Utilities

The package exports helpers for callers that need to preflight source identity
before resolving:

- `isValidChain`
- `isValidContractAddress`
- `isValidTokenId`
- `isValidTokenCoords`
- `isValidWalletAddress`
- `normalizeContractAddress`
- `normalizeTokenCoords`

Validation is chain-specific. Ethereum contracts use 20-byte EVM address
construction and enforce EIP-55 checksum casing when mixed-case input is
provided. Tezos contracts must be valid KT1 Base58Check addresses. Ethereum
token ids must fit `uint256`; Tezos token ids are validated as decimal nats.

## Resolver Order

`resolveTokenInfo` follows the required fallback order:

1. URL/input parsing.
2. Static DOM lookup using `fetch`.
3. Optional caller-provided headless browser rendering.
4. Narrow public marketplace API lookup where site adapters expose one.

The browser path is an interface only. This package has no runtime browser
dependency and does not own credentials or hosted infrastructure.

## Development

```bash
npm ci
npm run verify
```

Run known real-world URL fixtures:

```bash
npm run test:live
```

The live fixture suite uses URLs confirmed in the in-app browser, follows
redirects where marketplaces expose them over HTTP, checks for disappearing
pages, and verifies resolver behavior. It does not require marketplace API keys.

Run the headless-browser resolver fixtures:

```bash
npx playwright install chromium
npm run test:headless
```

The headless suite hooks Playwright into the `HeadlessPageRenderer` interface
and verifies pages whose token links appear only after client-side rendering.
CI runs both live suites nightly on schedule and on manual dispatch (not on
pull requests, so external marketplace rate limits or blocks do not block
unrelated PRs), while `Verify` runs on every push and pull request.

## Releasing

Releases publish to npm as [`@feralfile/source-resolver`](https://www.npmjs.com/package/@feralfile/source-resolver) via GitHub Actions OIDC trusted publishing (`.github/workflows/release.yml`).

1. Set `package.json` `version` to the release version on `main`.
2. Create a GitHub release whose tag is exactly that version (bare, no `v` prefix — e.g. `1.0.1`), matching the ff-cli tag convention.
3. The Release workflow runs CI, verifies the tag matches `package.json`, publishes with provenance, and verifies the registry version.

Bootstrap note: npm cannot configure a trusted publisher for a package that does not exist yet (npm/cli#8544), so the very first publish authenticates with an `NPM_TOKEN` repo secret (granular automation token with publish rights on the `@feralfile` scope). After the package exists, wire the trusted publisher on npmjs.com (org `feral-file`, repo `ff-source-resolver`, workflow `release.yml`) and delete the secret — the same token-era → OIDC-era arc ff-cli followed.
