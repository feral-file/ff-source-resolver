import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { resolveRasterArtworkSources } from '../src/sites/raster/pages/source';
import type { TokenCoords } from '../src/types';

const CONTRACT = '0xf5705202462f066ac55c293f5798ae027b2f27b5';
const TEZOS_CONTRACT = 'KT19etLCjCCzTLFFAxsxLFsVYMRPetr2bTD5';
const GRAPHQL_URL = 'https://api.raster.art/graphql';
const ARTWORK_URL = 'https://raster.art/artwork/split-logic-by-ricky-retouch';

describe('Raster token URL source enrichment', () => {
  test('prefers original token content from the keyless detail endpoint', async () => {
    const coords = ethereumCoords('95');
    const requests: string[] = [];
    const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
      requests.push(input.toString());
      return Response.json({
        title: 'Split Logic #95',
        description: 'A study in halves.',
        metadata: {
          content_url: 'https://ipfs.verse.works/ipfs/original-video',
          metadata_source_url: 'https://kit.raster.art/meta/95.json',
          media_hash: 'be1857f37e4eb4a5',
          media_type: 'video/2',
        },
      });
    };

    const findings = await resolveRasterArtworkSources(
      new URL(`https://www.raster.art/token/ethereum/${CONTRACT}/95`),
      [coords],
      fetchImpl as typeof fetch
    );

    assert.deepEqual(findings, [
      {
        coords,
        artworkSource: 'https://ipfs.verse.works/ipfs/original-video',
        title: 'Split Logic #95',
        description: 'A study in halves.',
        thumbnail: 'https://bits.raster.art/be18/be1857f37e4eb4a5/700.avif',
        metadataUri: 'https://kit.raster.art/meta/95.json',
      },
    ]);
    assert.deepEqual(requests, [
      GRAPHQL_URL,
      `https://kit.raster.art/token/ethereum/${CONTRACT}/95`,
    ]);
  });

  test('honors GraphQL displayPreference PREVIEW on direct token links over kit content_url', async () => {
    const coords = ethereumCoords('95');
    const requests: string[] = [];
    const fetchImpl = graphqlAwareFetch(requests, {
      graphql: {
        data: {
          tokenByRef: graphqlToken('95', {
            name: 'Static Work #95',
            contentUrl: 'https://generator.example.com/1/95',
            contentType: 'webapp',
            previewHash: 'c4674caded2e8341',
            previewType: 'image/2.1',
            displayPreference: 'PREVIEW',
            dimensions: { width: 2400, height: 2400 },
          }),
        },
      },
      rest: {
        [`https://kit.raster.art/token/ethereum/${CONTRACT}/95`]: {
          title: 'Static Work #95',
          description: 'Rendered as a full-resolution preview.',
          metadata: {
            content_url: 'https://generator.example.com/1/95',
            content_type: 'webapp',
            media_hash: 'c4674caded2e8341',
            media_type: 'image/2.1',
          },
        },
      },
    });

    const findings = await resolveRasterArtworkSources(
      new URL(`https://www.raster.art/token/ethereum/${CONTRACT}/95`),
      [coords],
      fetchImpl
    );

    assert.deepEqual(findings, [
      {
        coords,
        artworkSource: 'https://bits.raster.art/c467/c4674caded2e8341/2400.avif',
        title: 'Static Work #95',
        description: 'Rendered as a full-resolution preview.',
        thumbnail: 'https://bits.raster.art/c467/c4674caded2e8341/700.avif',
        standard: 'erc721',
      },
    ]);
  });

  test('falls back to kit content_url on direct token links when GraphQL displayPreference is CONTENT and contentUrl is empty', async () => {
    const coords = ethereumCoords('95');
    const fetchImpl = graphqlAwareFetch([], {
      graphql: {
        data: {
          tokenByRef: graphqlToken('95', {
            contentUrl: '',
            contentType: 'webapp',
            previewHash: 'c4674caded2e8341',
            previewType: 'image/2.1',
            displayPreference: 'CONTENT',
          }),
        },
      },
      rest: {
        [`https://kit.raster.art/token/ethereum/${CONTRACT}/95`]: {
          title: 'Interactive Work #95',
          metadata: {
            content_url: 'https://generator.example.com/1/95',
            content_type: 'webapp',
          },
        },
      },
    });

    const findings = await resolveRasterArtworkSources(
      new URL(`https://www.raster.art/token/ethereum/${CONTRACT}/95`),
      [coords],
      fetchImpl
    );

    assert.equal(findings[0]?.artworkSource, 'https://generator.example.com/1/95');
  });

  test('converts an original IPFS URI to a browser-loadable gateway URL', async () => {
    const coords = ethereumCoords('95');
    const fetchImpl = rasterFetch({
      [`https://kit.raster.art/token/ethereum/${CONTRACT}/95`]: {
        metadata: { content_url: 'ipfs://ipfs/bafy-original/artwork.html' },
      },
    });

    const findings = await resolveRasterArtworkSources(
      new URL(`https://raster.art/token/ethereum/${CONTRACT}/95`),
      [coords],
      fetchImpl
    );

    assert.equal(
      findings[0]?.artworkSource,
      'https://ipfs.filebase.io/ipfs/bafy-original/artwork.html'
    );
  });

  test('rewrites a dead third-party IPFS gateway host to Filebase, keeping the CID path', async () => {
    // Raster's own indexing has attached dead or non-resolving HTTPS gateway
    // hosts to content_url in the wild (0prod.infura-ipfs.io, 1p.infura-ipfs.io).
    // The CID is the contract, not the hostname serving it.
    const cid = 'QmcGgeqDCDq8Pm9BB4eEzhBMd7rPSbot5Bk5fzpQgivKcS';
    const coords = ethereumCoords('95');
    const fetchImpl = rasterFetch({
      [`https://kit.raster.art/token/ethereum/${CONTRACT}/95`]: {
        metadata: { content_url: `https://0prod.infura-ipfs.io/ipfs/${cid}/index.html?x=1` },
      },
    });

    const findings = await resolveRasterArtworkSources(
      new URL(`https://raster.art/token/ethereum/${CONTRACT}/95`),
      [coords],
      fetchImpl
    );

    assert.equal(
      findings[0]?.artworkSource,
      `https://ipfs.filebase.io/ipfs/${cid}/index.html?x=1`
    );
  });

  test('leaves a plain HTTPS URL alone when its path is not a real CID', async () => {
    const coords = ethereumCoords('95');
    const fetchImpl = rasterFetch({
      [`https://kit.raster.art/token/ethereum/${CONTRACT}/95`]: {
        metadata: { content_url: 'https://ipfs.verse.works/ipfs/original-video' },
      },
    });

    const findings = await resolveRasterArtworkSources(
      new URL(`https://raster.art/token/ethereum/${CONTRACT}/95`),
      [coords],
      fetchImpl
    );

    assert.equal(findings[0]?.artworkSource, 'https://ipfs.verse.works/ipfs/original-video');
  });

  test('never mixes hashes and types from different Raster media pairs', async () => {
    const coords = ethereumCoords('95');
    const fetchImpl = rasterFetch({
      [`https://kit.raster.art/token/ethereum/${CONTRACT}/95`]: {
        metadata: {
          media_hash: 'aaaaaaaaaaaaaaaa',
          preview_type: 'video/2',
        },
      },
    });

    const findings = await resolveRasterArtworkSources(
      new URL(`https://raster.art/token/ethereum/${CONTRACT}/95`),
      [coords],
      fetchImpl
    );

    assert.deepEqual(findings, []);
  });

  test('uses a complete preview pair when the media pair is incomplete', async () => {
    const coords = ethereumCoords('95');
    const fetchImpl = rasterFetch({
      [`https://kit.raster.art/token/ethereum/${CONTRACT}/95`]: {
        metadata: {
          media_hash: 'aaaaaaaaaaaaaaaa',
          preview_hash: 'bbbbbbbbbbbbbbbb',
          preview_type: 'image/2',
        },
      },
    });

    const findings = await resolveRasterArtworkSources(
      new URL(`https://raster.art/token/ethereum/${CONTRACT}/95`),
      [coords],
      fetchImpl
    );

    assert.equal(
      findings[0]?.artworkSource,
      'https://bits.raster.art/bbbb/bbbbbbbbbbbbbbbb/700.avif'
    );
  });
});

describe('Raster artwork source enrichment (GraphQL first)', () => {
  test('carries each artist\'s wallets, slug and bio from GraphQL, cleaned but otherwise verbatim', async () => {
    // Raster returns addresses as it holds them: EVM lower-cased, Tezos as-is,
    // mixed in one list. The library passes them through -- it extracts source
    // identity and does not decide which wallets a DP-1 consumer may keep --
    // but it does drop what could never be an address (blank, null, repeated)
    // so callers see one clean list per artist and no `addresses` at all when
    // Raster reported none. `slug` and `bio` follow the same rule: trimmed,
    // absent when blank or null, and a bio keeps the blank lines Raster uses
    // to separate paragraphs.
    const coords = [ethereumCoords('95')];
    const graphql = graphqlArtwork({
      tokens: [graphqlToken('95', { contentUrl: 'ar://original-95' })],
    }) as { data: { artworkBySlug: { artists: unknown } } };
    graphql.data.artworkBySlug.artists = [
      {
        name: 'Ricky Retouch',
        slug: ' ricky-retouch ',
        bio: `  ${RICKY_BIO}\n`,
        addresses: [
          ' 0x4dcd6e38ba2f812a580b9786e89b313d19e8e999 ',
          '',
          null,
          'tz2JyW132finpXHFNCSrHtcBEHRmwp5ffYks',
          '0x4dcd6e38ba2f812a580b9786e89b313d19e8e999',
        ],
      },
      { name: 'Anonymous', addresses: [], slug: '', bio: null },
      { name: 'Legacy' },
      { name: '', addresses: ['0x50af54edabe7fe57ae74f6d9c438aa5a80846513'] },
    ];
    const fetchImpl = graphqlAwareFetch([], { graphql });

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), coords, fetchImpl);

    assert.deepEqual(findings[0]?.artists, [
      { name: 'Ricky Retouch', addresses: RICKY_ADDRESSES, ...RICKY_PROFILE },
      { name: 'Anonymous' },
      { name: 'Legacy' },
    ]);
  });

  test('serves findings from one GraphQL enumeration without touching raster.art', async () => {
    const coords = [ethereumCoords('95'), ethereumCoords('96')];
    const requests: string[] = [];
    const fetchImpl = graphqlAwareFetch(requests, {
      graphql: graphqlArtwork({
        tokens: [
          graphqlToken('95', {
            name: 'Split Logic #95',
            contentUrl: 'ar://original-95',
            previewHash: 'be1857f37e4eb4a5',
            previewType: 'video/2',
          }),
          graphqlToken('96', {
            contentUrl: 'https://example.com/original-96.svg',
            previewHash: '0123456789abcdef',
            previewType: 'svg/1',
            contentType: 'svg',
          }),
        ],
      }),
    });

    const findings = await resolveRasterArtworkSources(
      new URL(ARTWORK_URL),
      coords,
      fetchImpl
    );

    assert.deepEqual(findings, [
      {
        coords: coords[0],
        artworkSource: 'https://arweave.net/original-95',
        title: 'Split Logic #95',
        description: 'A study in halves.',
        artists: [{ name: 'Ricky Retouch', addresses: RICKY_ADDRESSES, ...RICKY_PROFILE }],
        creditLine: 'Raster Editions',
        thumbnail: 'https://bits.raster.art/be18/be1857f37e4eb4a5/700.avif',
        standard: 'erc721',
      },
      {
        coords: coords[1],
        artworkSource: 'https://example.com/original-96.svg',
        // No per-token name, so the edition is titled the way Raster titles it.
        title: 'Split Logic #1',
        description: 'A study in halves.',
        artists: [{ name: 'Ricky Retouch', addresses: RICKY_ADDRESSES, ...RICKY_PROFILE }],
        creditLine: 'Raster Editions',
        thumbnail: 'https://bits.raster.art/0123/0123456789abcdef/original',
        standard: 'erc721',
      },
    ]);
    assert.ok(requests.every((value) => !value.startsWith('https://raster.art/')));
    assert.deepEqual(requests, [GRAPHQL_URL]);
  });

  test('prefers the CDN preview over a kit detail lookup when contentUrl is empty', async () => {
    const coords = [ethereumCoords('95'), ethereumCoords('96')];
    const requests: string[] = [];
    const fetchImpl = graphqlAwareFetch(requests, {
      graphql: graphqlArtwork({
        tokens: [
          graphqlToken('95', { contentUrl: 'https://example.com/original-95.svg' }),
          graphqlToken('96', {
            contentUrl: '',
            previewHash: 'fedcba9876543210',
            previewType: 'image/2',
          }),
        ],
      }),
    });

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), coords, fetchImpl);

    assert.equal(findings.length, 2);
    assert.equal(findings[0]?.artworkSource, 'https://example.com/original-95.svg');
    assert.equal(
      findings[1]?.artworkSource,
      'https://bits.raster.art/fedc/fedcba9876543210/700.avif'
    );
    // The whole point: a usable preview means no per-token request at all.
    assert.deepEqual(
      requests.filter((value) => value.includes('/token/')),
      []
    );
  });

  test('plays a gif/2 animation but shows its still as the thumbnail', async () => {
    const coords = [ethereumCoords('96')];
    const fetchImpl = graphqlAwareFetch([], {
      graphql: graphqlArtwork({
        tokens: [
          graphqlToken('96', {
            contentUrl: '',
            previewHash: 'fedcba9876543210',
            previewType: 'gif/2',
            contentType: 'gif',
          }),
        ],
      }),
    });

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), coords, fetchImpl);

    assert.equal(
      findings[0]?.artworkSource,
      'https://bits.raster.art/fedc/fedcba9876543210/700-anim.avif'
    );
    assert.equal(findings[0]?.thumbnail, 'https://bits.raster.art/fedc/fedcba9876543210/700.avif');
  });

  test('honors displayPreference PREVIEW with full-resolution preview over contentUrl', async () => {
    const coords = [ethereumCoords('95'), ethereumCoords('96')];
    const requests: string[] = [];
    let graphqlQuery = '';
    const baseFetch = graphqlAwareFetch(requests, {
      graphql: graphqlArtwork({
        tokens: [
          graphqlToken('95', {
            contentUrl: 'https://generator.example.com/1/95',
            contentType: 'webapp',
            previewHash: 'c4674caded2e8341',
            previewType: 'image/2.1',
            displayPreference: 'PREVIEW',
            dimensions: { width: 2400, height: 2400 },
          }),
          graphqlToken('96', {
            contentUrl: 'https://generator.example.com/1/96',
            contentType: 'webapp',
            previewHash: 'b792e86a1de84925',
            previewType: 'image/2.1',
            displayPreference: 'CONTENT',
            dimensions: { width: 1350, height: 2400 },
          }),
        ],
      }),
    });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (input.toString() === GRAPHQL_URL && typeof init?.body === 'string') {
        graphqlQuery = (JSON.parse(init.body) as { query?: string }).query ?? '';
      }
      return baseFetch(input, init);
    }) as typeof fetch;

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), coords, fetchImpl);

    assert.match(graphqlQuery, /\bdisplayPreference\b/);
    assert.match(graphqlQuery, /\bdimensions\s*\{\s*width\s+height\s*\}/);
    assert.equal(
      (graphqlQuery.match(/\{/g) ?? []).length,
      (graphqlQuery.match(/\}/g) ?? []).length
    );
    assert.equal(
      findings[0]?.artworkSource,
      'https://bits.raster.art/c467/c4674caded2e8341/2400.avif'
    );
    assert.equal(findings[0]?.thumbnail, 'https://bits.raster.art/c467/c4674caded2e8341/700.avif');
    assert.equal(findings[1]?.artworkSource, 'https://generator.example.com/1/96');
    assert.deepEqual(requests, [GRAPHQL_URL]);
  });

  test('falls back to contentUrl when displayPreference is PREVIEW but profile is unlisted', async () => {
    const coords = [ethereumCoords('95')];
    const fetchImpl = graphqlAwareFetch([], {
      graphql: graphqlArtwork({
        tokens: [
          graphqlToken('95', {
            contentUrl: 'https://generator.example.com/1/95',
            contentType: 'webapp',
            previewHash: 'c4674caded2e8341',
            previewType: 'noop/1',
            displayPreference: 'PREVIEW',
          }),
        ],
      }),
    });

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), coords, fetchImpl);

    assert.equal(findings[0]?.artworkSource, 'https://generator.example.com/1/95');
  });

  test('prefers the GraphQL normalized ipfs:// reference over a dead contentUrl gateway host', async () => {
    // feral-file#3583: for the affected series, contentUrl carries a dead
    // Infura mirror while normalizedContentUrl carries the same CID raw.
    const cid = 'bafy-normalized-original';
    const coords = [ethereumCoords('95')];
    const fetchImpl = graphqlAwareFetch([], {
      graphql: graphqlArtwork({
        tokens: [
          graphqlToken('95', {
            contentUrl: 'https://0prod.infura-ipfs.io/ipfs/QmcGgeqDCDq8Pm9BB4eEzhBMd7rPSbot5Bk5fzpQgivKcS',
            normalizedContentUrl: `ipfs://${cid}`,
          }),
        ],
      }),
    });

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), coords, fetchImpl);

    assert.equal(findings[0]?.artworkSource, `https://ipfs.filebase.io/ipfs/${cid}`);
  });

  test('falls back to a kit detail only when neither contentUrl nor preview is usable', async () => {
    // An unmapped handler key has no rendition this package can name, so the
    // detail lookup earns its request there and nowhere else.
    const coords = [ethereumCoords('96')];
    const requests: string[] = [];
    const fetchImpl = graphqlAwareFetch(requests, {
      graphql: graphqlArtwork({
        tokens: [
          graphqlToken('96', {
            contentUrl: '',
            previewHash: '0123456789abcdef',
            previewType: 'hologram/9',
          }),
        ],
      }),
      rest: {
        [`https://kit.raster.art/token/eip155%3A1/${CONTRACT}/96`]: {
          title: 'Split Logic #96',
          description: 'Token-level story.',
          metadata: {
            content_url: 'https://generator.example/96',
            metadata_source_url: 'https://api.example/token/96',
          },
        },
      },
    });

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), coords, fetchImpl);

    assert.equal(findings[0]?.artworkSource, 'https://generator.example/96');
    assert.equal(findings[0]?.title, 'Split Logic #96');
    assert.equal(findings[0]?.metadataUri, 'https://api.example/token/96');
    assert.deepEqual(
      requests.filter((value) => value.includes('/token/')),
      [`https://kit.raster.art/token/eip155%3A1/${CONTRACT}/96`]
    );
  });

  test('names a nameless edition by its mint index, and never overrides a real name', async () => {
    const coords = [ethereumCoords('95'), ethereumCoords('96'), ethereumCoords('97')];
    const fetchImpl = graphqlAwareFetch([], {
      graphql: graphqlArtwork({
        tokens: [
          graphqlToken('95', { name: 'A Real Name', contentUrl: 'https://example.com/a' }),
          graphqlToken('96', { name: '', contentUrl: 'https://example.com/b' }),
          graphqlToken('97', { name: '', contentUrl: 'https://example.com/c' }),
        ],
      }),
    });

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), coords, fetchImpl);

    assert.equal(findings[0]?.title, 'A Real Name');
    assert.equal(findings[1]?.title, 'Split Logic #1');
    assert.equal(findings[2]?.title, 'Split Logic #2');
  });

  test('keeps connection ordinals when an earlier row is unreadable', async () => {
    // A row Raster describes without a token id is skipped, but it still holds
    // its place: the nameless token after it is the connection's second, and
    // must be titled #1 rather than inheriting the skipped row's #0.
    const fetchImpl = graphqlAwareFetch([], {
      graphql: graphqlArtwork({
        tokens: [
          { ...graphqlToken('missing', {}), tokenId: null },
          graphqlToken('96', { name: '', contentUrl: 'https://example.com/original-96' }),
        ],
      }),
    });

    const findings = await resolveRasterArtworkSources(
      new URL(ARTWORK_URL),
      [ethereumCoords('96')],
      fetchImpl
    );

    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.title, 'Split Logic #1');
  });

  test('reuses an enrichmentContext enumeration instead of querying again', async () => {
    const coords = [ethereumCoords('95')];
    const requests: string[] = [];
    const fetchImpl = graphqlAwareFetch(requests, {});

    const findings = await resolveRasterArtworkSources(
      new URL(ARTWORK_URL),
      coords,
      fetchImpl,
      {
        enrichmentContext: {
          artwork: {
            id: '2886465',
            title: 'Split Logic',
            artists: [{ name: 'Ricky Retouch', addresses: RICKY_ADDRESSES, ...RICKY_PROFILE }],
            tokens: [
              {
                chainId: 'eip155:1',
                contractAddress: CONTRACT,
                tokenId: '95',
                tokenStandard: 'ERC721',
                name: null,
                contentUrl: 'https://example.com/original-95.svg',
                previewHash: null,
                previewType: null,
              },
            ],
            hasMore: false,
          },
        },
      }
    );

    assert.equal(findings[0]?.artworkSource, 'https://example.com/original-95.svg');
    assert.deepEqual(requests, []);
  });

  test('treats an empty GraphQL name as absent and takes the kit detail title', async () => {
    // Raster reports an Art Blocks token's GraphQL name as "" while the kit
    // detail carries the real one; `??` would keep the empty string.
    const coords = [ethereumCoords('95')];
    const requests: string[] = [];
    const fetchImpl = graphqlAwareFetch(requests, {
      graphql: graphqlArtwork({
        tokens: [graphqlToken('95', { name: '', contentUrl: '' })],
      }),
      rest: {
        [`https://kit.raster.art/token/eip155%3A1/${CONTRACT}/95`]: {
          title: 'Saturazione #95',
          description: '',
          metadata: { content_url: 'https://generator.example/95' },
        },
      },
    });

    const findings = await resolveRasterArtworkSources(
      new URL(ARTWORK_URL),
      coords,
      fetchImpl
    );

    assert.equal(findings[0]?.title, 'Saturazione #95');
    // An empty detail description must not shadow the artwork-level one.
    assert.equal(findings[0]?.description, 'A study in halves.');
  });

  test('falls back to preview when a needed kit detail is unavailable', async () => {
    const coords = [ethereumCoords('96')];
    const requests: string[] = [];
    const fetchImpl = graphqlAwareFetch(requests, {
      graphql: graphqlArtwork({
        tokens: [
          graphqlToken('96', {
            contentUrl: null,
            previewHash: 'fedcba9876543210',
            previewType: 'image/2',
          }),
        ],
      }),
    });

    const findings = await resolveRasterArtworkSources(
      new URL(ARTWORK_URL),
      coords,
      fetchImpl
    );

    assert.equal(
      findings[0]?.artworkSource,
      'https://bits.raster.art/fedc/fedcba9876543210/700.avif'
    );
  });

  test('batches kit detail lookups 50 at a time', async () => {
    const count = 120;
    const coords = Array.from({ length: count }, (_, index) => ethereumCoords(String(index)));
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input.toString();
      if (url === GRAPHQL_URL) {
        return Response.json(
          graphqlArtwork({
            tokens: coords.map(({ tokenId }) => graphqlToken(tokenId, { contentUrl: '' })),
          })
        );
      }
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      void init;
      return Response.json({
        metadata: { content_url: `https://generator.example/${url.split('/').pop()}` },
      });
    }) as typeof fetch;

    const findings = await resolveRasterArtworkSources(
      new URL(ARTWORK_URL),
      coords,
      fetchImpl
    );

    assert.equal(findings.length, count);
    assert.ok(maxInFlight <= 50, `max in-flight was ${maxInFlight}`);
  });

  test('rejects a page that is not provably whole', async () => {
    // Each shape is a 200 response whose second page cannot be trusted. All of
    // them must fail the enumeration rather than return page one as complete.
    const firstPage = {
      id: '1',
      title: 'Split Logic',
      description: '',
      artists: [],
      platform: null,
      tokens: {
        totalCount: 2,
        pageInfo: { hasNextPage: true, endCursor: 'CURSOR' },
        nodes: [
          {
            chainId: 'eip155:1',
            contractAddress: CONTRACT,
            tokenId: '95',
            tokenStandard: 'ERC721',
            name: '',
            media: { contentUrl: 'https://example.com/a', previewHash: null, previewType: null },
          },
        ],
      },
    };
    const withTokens = (tokens: object): object => ({
      data: { artworkBySlug: { ...firstPage, tokens } },
    });
    const row = (tokenId: string): object => ({
      chainId: 'eip155:1',
      contractAddress: CONTRACT,
      tokenId,
      tokenStandard: 'ERC721',
      name: '',
      media: { contentUrl: 'https://example.com/b', previewHash: null, previewType: null },
    });
    const damagedSecondPages: Array<[string, object]> = [
      ['field-level errors beside data', { errors: [{ message: 'boom' }], data: { artworkBySlug: firstPage } }],
      ['null token connection', { data: { artworkBySlug: { ...firstPage, tokens: null } } }],
      ['missing pageInfo', withTokens({ totalCount: 4, nodes: [] })],
      [
        'hasNextPage with no cursor',
        withTokens({ totalCount: 4, pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] }),
      ],
      [
        'missing hasNextPage',
        withTokens({ totalCount: 2, pageInfo: { endCursor: null }, nodes: [row('96')] }),
      ],
    ];

    for (const [label, secondPage] of damagedSecondPages) {
      let call = 0;
      const fetchImpl = (async (): Promise<Response> => {
        call += 1;
        return Response.json(call === 1 ? { data: { artworkBySlug: firstPage } } : secondPage);
      }) as typeof fetch;

      const findings = await resolveRasterArtworkSources(
        new URL(ARTWORK_URL),
        [ethereumCoords('95')],
        fetchImpl
      );

      assert.deepEqual(findings, [], `expected no findings for: ${label}`);
    }
  });

  test('takes Raster at its word on hasNextPage rather than auditing its counts', async () => {
    // totalCount disagreeing with the rows, or a row Raster describes without
    // a token id, is Raster's data to get right. The walk reads what it can
    // and stops where the connection says it ends -- reconciling counts across
    // a multi-page walk would turn an ordinary mint or burn mid-pagination
    // into a failed resolve.
    const fetchImpl = graphqlAwareFetch([], {
      graphql: {
        data: {
          artworkBySlug: {
            id: '2886465',
            title: 'Split Logic',
            description: '',
            artists: [],
            platform: null,
            tokens: {
              totalCount: 99,
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  chainId: 'eip155:1',
                  contractAddress: CONTRACT,
                  tokenId: '95',
                  tokenStandard: 'ERC721',
                  name: '',
                  media: {
                    contentUrl: 'https://example.com/original-95',
                    previewHash: null,
                    previewType: null,
                  },
                },
                { chainId: 'eip155:1', contractAddress: CONTRACT, tokenId: null, media: null },
              ],
            },
          },
        },
      },
    });

    const findings = await resolveRasterArtworkSources(
      new URL(ARTWORK_URL),
      [ethereumCoords('95')],
      fetchImpl
    );

    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.artworkSource, 'https://example.com/original-95');
  });

  test('returns nothing when GraphQL is unavailable', async () => {
    // Raster's REST and GraphQL APIs are one backend, so a GraphQL outage is a
    // Raster outage: there is no second source to fall back to.
    const coords = [ethereumCoords('95')];
    const requests: string[] = [];
    const fetchImpl = (async (input: string | URL | Request): Promise<Response> => {
      requests.push(input.toString());
      return new Response(null, { status: 503 });
    }) as typeof fetch;

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), coords, fetchImpl);

    assert.deepEqual(findings, []);
    assert.deepEqual(requests, [GRAPHQL_URL]);
  });

  test('does not pair differently cased Tezos contracts', async () => {
    const coords: TokenCoords = {
      chain: 'tezos',
      contract: TEZOS_CONTRACT,
      tokenId: '22931',
    };
    const requests: string[] = [];
    const fetchImpl = graphqlAwareFetch(requests, {
      graphql: graphqlArtwork({
        tokens: [
          {
            chainId: 'tezos:NetXdQprcVkpaWU',
            contractAddress: TEZOS_CONTRACT.toLowerCase(),
            tokenId: coords.tokenId,
            tokenStandard: 'FA2',
            name: null,
            media: {
              contentUrl: 'https://example.com/tezos-original',
              previewHash: 'bbbbbbbbbbbbbbbb',
              previewType: 'image/2',
            },
          },
        ],
      }),
    });

    const findings = await resolveRasterArtworkSources(new URL(ARTWORK_URL), [coords], fetchImpl);

    assert.deepEqual(findings, []);
  });
});

function ethereumCoords(tokenId: string): TokenCoords {
  return { chain: 'ethereum', contract: CONTRACT, tokenId };
}

interface GraphqlTokenNode {
  chainId: string;
  contractAddress: string;
  tokenId: string;
  tokenStandard: string | null;
  name: string | null;
  media: {
    contentUrl: string | null;
    normalizedContentUrl: string | null;
    previewHash: string | null;
    previewType: string | null;
    contentType: string | null;
    displayPreference: string | null;
    dimensions: { width: number | null; height: number | null } | null;
  };
}

function graphqlToken(
  tokenId: string,
  overrides: Partial<{
    name: string | null;
    contentUrl: string | null;
    normalizedContentUrl: string | null;
    previewHash: string | null;
    previewType: string | null;
    contentType: string | null;
    displayPreference: string | null;
    dimensions: { width: number | null; height: number | null } | null;
  }> = {}
): GraphqlTokenNode {
  return {
    chainId: 'eip155:1',
    contractAddress: CONTRACT,
    tokenId,
    tokenStandard: 'ERC721',
    name: overrides.name ?? null,
    media: {
      contentUrl: overrides.contentUrl ?? null,
      normalizedContentUrl: overrides.normalizedContentUrl ?? null,
      previewHash: overrides.previewHash ?? null,
      previewType: overrides.previewType ?? null,
      contentType: overrides.contentType ?? null,
      displayPreference: overrides.displayPreference ?? null,
      dimensions: overrides.dimensions ?? null,
    },
  };
}

/** The profile `graphqlArtwork` reports for its one artist, as findings must carry it. */
const RICKY_BIO = 'Ricky Retouch works in halves.\n\nEach half is a study.';
const RICKY_PROFILE = {
  slug: 'ricky-retouch',
  bio: RICKY_BIO,
} as const;
const RICKY_ADDRESSES = [
  '0x4dcd6e38ba2f812a580b9786e89b313d19e8e999',
  'tz2JyW132finpXHFNCSrHtcBEHRmwp5ffYks',
];

function graphqlArtwork(overrides: { tokens: object[] }): object {
  return {
    data: {
      artworkBySlug: {
        id: 2886465,
        title: 'Split Logic',
        description: 'A study in halves.',
        artists: [
          {
            name: 'Ricky Retouch',
            slug: 'ricky-retouch',
            bio: RICKY_BIO,
            addresses: [
              '0x4dcd6e38ba2f812a580b9786e89b313d19e8e999',
              'tz2JyW132finpXHFNCSrHtcBEHRmwp5ffYks',
            ],
          },
        ],
        platform: { name: 'Raster Editions' },
        tokens: {
          totalCount: overrides.tokens.length,
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: overrides.tokens,
        },
      },
    },
  };
}

function graphqlAwareFetch(
  requests: string[],
  responses: { graphql?: object; rest?: Record<string, unknown> }
): typeof fetch {
  return (async (input: string | URL | Request): Promise<Response> => {
    const url = input.toString();
    requests.push(url);
    if (url === GRAPHQL_URL) {
      return responses.graphql ? Response.json(responses.graphql) : new Response(null, { status: 503 });
    }
    const value = responses.rest?.[url];
    if (value === undefined) {
      return new Response(null, { status: 404 });
    }
    return Response.json(value);
  }) as typeof fetch;
}

function rasterFetch(responses: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL | Request): Promise<Response> => {
    const value = responses[input.toString()];
    if (value === undefined) {
      return new Response(null, { status: 404 });
    }
    return typeof value === 'string'
      ? new Response(value, { headers: { 'Content-Type': 'text/html' } })
      : Response.json(value);
  }) as typeof fetch;
}
