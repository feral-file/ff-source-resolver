import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { dp1ItemsToArtworkSourceFindings, dp1ItemToTokenFinding, resolveFeralFileDp1Data } from '../src/sites/feralfile/dp1';
import { resolveDeclaredPlaylist } from '../src/resolve';
import type { TokenCoords } from '../src/types';

const ETH_COORDS: TokenCoords = {
  chain: 'ethereum',
  contract: '0xabcdefabcdef1234567890abcdef1234567890ab',
  tokenId: '101',
};
const TEZOS_COORDS: TokenCoords = {
  chain: 'tezos',
  contract: 'KT19etLCjCCzTLFFAxsxLFsVYMRPetr2bTD5',
  tokenId: '22931',
};

const ARTWORK_PAGE_HTML =
  '<html><head>' +
  '<link rel="alternate" type="application/json" href="https://feralfile.com/artworks/artworkid/playlist.json" title="DP-1 playlist">' +
  '</head><body></body></html>';

const SERIES_PAGE_HTML =
  '<html><head>' +
  '<link rel="alternate" type="application/json" href="https://feralfile.com/series/video-series/playlist.json" title="DP-1 playlist">' +
  '</head><body></body></html>';

const EXHIBITION_PAGE_HTML =
  '<html><head>' +
  '<link rel="alternate" type="application/json" href="https://feralfile.com/exhibitions/ex-nihilo-a3c/playlist.json" title="DP-1 playlist">' +
  '<link rel="alternate" type="application/json" href="https://feralfile.com/exhibitions/ex-nihilo-a3c/channel.json" title="DP-1 channel">' +
  '</head><body></body></html>';

describe('Feral File DP-1 document resolution', () => {
  test('reads a single artwork from the page\'s declared DP-1 playlist', async () => {
    const requested: string[] = [];
    const fetchImpl = trackingFetch(requested, {
      'https://feralfile.com/artworks/artworkid': ARTWORK_PAGE_HTML,
      'https://feralfile.com/artworks/artworkid/playlist.json': JSON.stringify({
        title: 'Artwork Title',
        items: [
          {
            source: 'https://cdn.artworks.feralfile.io/previews/one.mp4',
            provenance: {
              contract: {
                chain: 'evm', chainId: 'eip155:1',
                address: ETH_COORDS.contract,
                tokenId: ETH_COORDS.tokenId,
                standard: 'erc721',
                uri: 'https://metadata.example/token.json',
              },
            },
          },
        ],
      }),
    });

    const data = await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/artworks/artworkid'),
      fetchImpl,
      null
    );

    assert.equal(data.title, 'Artwork Title');
    assert.equal(data.items.length, 1);
    assert.deepEqual(requested, [
      'https://feralfile.com/artworks/artworkid',
      'https://feralfile.com/artworks/artworkid/playlist.json',
    ]);

    const findings = dp1ItemsToArtworkSourceFindings(data.items, [ETH_COORDS]);
    assert.deepEqual(findings, [
      {
        coords: ETH_COORDS,
        artworkSource: 'https://cdn.artworks.feralfile.io/previews/one.mp4',
        metadataUri: 'https://metadata.example/token.json',
        standard: 'erc721',
      },
    ]);
  });

  test('converts an ipfs:// metadata URI to a public gateway URL', () => {
    const item = {
      source: 'https://cdn.artworks.feralfile.io/previews/one.mp4',
      provenance: {
        contract: {
          chain: 'evm', chainId: 'eip155:1',
          address: ETH_COORDS.contract,
          tokenId: ETH_COORDS.tokenId,
          standard: 'erc721',
          uri: 'ipfs://Qme4tWAgSomeRealCidFromProduction/101',
        },
      },
    };

    const findings = dp1ItemsToArtworkSourceFindings([item], [ETH_COORDS]);

    assert.deepEqual(findings, [
      {
        coords: ETH_COORDS,
        artworkSource: 'https://cdn.artworks.feralfile.io/previews/one.mp4',
        metadataUri: 'https://ipfs.io/ipfs/Qme4tWAgSomeRealCidFromProduction/101',
        standard: 'erc721',
      },
    ]);
  });

  test('reuses already-fetched page HTML instead of requesting the page twice', async () => {
    const requested: string[] = [];
    const fetchImpl = trackingFetch(requested, {
      'https://feralfile.com/series/video-series/playlist.json': JSON.stringify({
        title: 'Video Series',
        items: [],
      }),
    });

    await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/series/video-series'),
      fetchImpl,
      SERIES_PAGE_HTML
    );

    assert.deepEqual(requested, ['https://feralfile.com/series/video-series/playlist.json']);
  });

  test('credits the artist from the item\'s inline manifest', async () => {
    const fetchImpl = trackingFetch([], {
      'https://feralfile.com/series/video-series/playlist.json': JSON.stringify({
        title: 'Video Series',
        items: [
          {
            source: 'https://stream.example/video/master.m3u8',
            provenance: {
              contract: { chain: 'evm', chainId: 'eip155:1', address: ETH_COORDS.contract, tokenId: ETH_COORDS.tokenId },
            },
            inlineManifest: {
              metadata: {
                artists: [
                  {
                    name: 'Jonas Lund',
                    addresses: ['0x67e01477c7B463397313bB64a111D0baB40Ea3Da', 'tz1JonasLund'],
                    avatar: { uri: 'https://imagedelivery.net/iCRs13uicXIPOWrnuHbaKA/f894b291/public' },
                    biographies: [{ text: 'Artist bio.' }],
                  },
                ],
              },
            },
          },
        ],
      }),
    });

    const data = await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/series/video-series'),
      fetchImpl,
      SERIES_PAGE_HTML
    );
    const findings = dp1ItemsToArtworkSourceFindings(data.items, [ETH_COORDS]);

    assert.deepEqual(findings[0]?.artists, [
      {
        name: 'Jonas Lund',
        addresses: ['0x67e01477c7B463397313bB64a111D0baB40Ea3Da', 'tz1JonasLund'],
        avatar: 'https://imagedelivery.net/iCRs13uicXIPOWrnuHbaKA/f894b291/public',
        bio: 'Artist bio.',
      },
    ]);
  });

  test('omits artists when a series item carries none, matching real series documents today', async () => {
    // Confirmed live against production: a series' own playlist.json item's
    // inlineManifest.metadata never carries `artists` in practice, unlike a
    // single-artwork playlist.json item, which does (accepted, see README /
    // the PR's Decisions).
    const fetchImpl = trackingFetch([], {
      'https://feralfile.com/series/video-series/playlist.json': JSON.stringify({
        items: [
          {
            source: 'https://cdn.example/no-artist.mp4',
            provenance: { contract: { chain: 'evm', chainId: 'eip155:1', address: ETH_COORDS.contract, tokenId: ETH_COORDS.tokenId } },
            inlineManifest: { metadata: { title: 'Untitled' } },
          },
        ],
      }),
    });

    const data = await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/series/video-series'),
      fetchImpl,
      SERIES_PAGE_HTML
    );
    const findings = dp1ItemsToArtworkSourceFindings(data.items, [ETH_COORDS]);

    assert.equal(findings[0]?.artists, undefined);
  });

  test('resolves an exhibition through its channel document, bundling every series playlist', async () => {
    const fetchImpl = trackingFetch([], {
      'https://feralfile.com/exhibitions/ex-nihilo-a3c/channel.json': JSON.stringify({
        title: 'Ex Nihilo',
        playlists: [
          'https://feralfile.com/series/series-a/playlist.json',
          'https://feralfile.com/series/series-b/playlist.json',
        ],
      }),
      'https://feralfile.com/series/series-a/playlist.json': JSON.stringify({
        items: [
          {
            source: 'https://cdn.example/a.mp4',
            provenance: { contract: { chain: 'evm', chainId: 'eip155:1', address: ETH_COORDS.contract, tokenId: '1' } },
          },
        ],
      }),
      'https://feralfile.com/series/series-b/playlist.json': JSON.stringify({
        items: [
          {
            source: 'https://cdn.example/b.mp4',
            provenance: { contract: { chain: 'tezos', chainId: 'tezos:NetXdQprcVkpaWU', address: TEZOS_COORDS.contract, tokenId: '2' } },
          },
        ],
      }),
    });

    const data = await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/exhibitions/ex-nihilo-a3c'),
      fetchImpl,
      EXHIBITION_PAGE_HTML
    );

    assert.equal(data.title, 'Ex Nihilo');
    assert.equal(data.items.length, 2);
  });

  test('omits an item on a chain this package does not support, such as bitmark', async () => {
    const fetchImpl = trackingFetch([], {
      'https://feralfile.com/series/video-series/playlist.json': JSON.stringify({
        items: [
          {
            source: 'https://cdn.example/legacy.mp4',
            provenance: { contract: { chain: 'bitmark', tokenId: 'legacy-id' } },
          },
          {
            source: 'https://cdn.example/current.mp4',
            provenance: { contract: { chain: 'evm', chainId: 'eip155:1', address: ETH_COORDS.contract, tokenId: ETH_COORDS.tokenId } },
          },
        ],
      }),
    });

    const data = await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/series/video-series'),
      fetchImpl,
      SERIES_PAGE_HTML
    );
    const findings = dp1ItemsToArtworkSourceFindings(data.items, [ETH_COORDS]);

    assert.deepEqual(findings, [
      { coords: ETH_COORDS, artworkSource: 'https://cdn.example/current.mp4' },
    ]);
  });

  test('takes the network from chainId and never assumes a mainnet for a contract that states none', async () => {
    const eth = { address: ETH_COORDS.contract, tokenId: ETH_COORDS.tokenId };
    const tez = { address: TEZOS_COORDS.contract, tokenId: TEZOS_COORDS.tokenId };
    const items = [
      { chain: 'evm', ...eth },
      { chain: 'evm', chainId: 'eip155:8453', ...eth },
      { chain: 'evm', chainId: 'tezos:NetXdQprcVkpaWU', ...eth },
      { chain: 'tezos', ...tez },
      { chain: 'tezos', chainId: 'tezos:NetXnHfVqm9iesp', ...tez },
    ].map((contract) => ({ source: 'https://cdn.example/a', provenance: { contract } }));

    for (const item of items) {
      assert.equal(dp1ItemToTokenFinding(item), null, JSON.stringify(item.provenance.contract));
    }
    assert.deepEqual(dp1ItemsToArtworkSourceFindings(items, [ETH_COORDS, TEZOS_COORDS]), []);
  });

  test('does not pair differently cased Tezos contracts', async () => {
    const fetchImpl = trackingFetch([], {
      'https://feralfile.com/series/video-series/playlist.json': JSON.stringify({
        items: [
          {
            source: 'https://cdn.example/wrong.mp4',
            provenance: {
              contract: { chain: 'tezos', chainId: 'tezos:NetXdQprcVkpaWU', address: TEZOS_COORDS.contract.toLowerCase(), tokenId: TEZOS_COORDS.tokenId },
            },
          },
        ],
      }),
    });

    const data = await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/series/video-series'),
      fetchImpl,
      SERIES_PAGE_HTML
    );
    const findings = dp1ItemsToArtworkSourceFindings(data.items, [TEZOS_COORDS]);

    assert.deepEqual(findings, []);
  });

  test('returns no items when the page declares no DP-1 document', async () => {
    const fetchImpl = trackingFetch([], {});

    const data = await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/some/other/page'),
      fetchImpl,
      '<html><head></head><body>no DP-1 links here</body></html>'
    );

    assert.deepEqual(data, { items: [] });
  });

  test('ignores a link-shaped string embedded in a script and still finds the real link', async () => {
    const requested: string[] = [];
    const planted =
      '<script>var noise = \'<link rel="alternate" title="DP-1 playlist" href="https://evil.example/playlist.json">\';</script>' +
      '<!-- <link rel="alternate" title="DP-1 playlist" href="https://evil.example/comment.json"> -->';
    const html =
      `<html><head>${planted}` +
      '<link rel="alternate" type="application/json" href="https://feralfile.com/series/video-series/playlist.json" title="DP-1 playlist">' +
      '</head><body></body></html>';
    const fetchImpl = trackingFetch(requested, {
      'https://feralfile.com/series/video-series/playlist.json': JSON.stringify({ items: [] }),
    });

    await resolveFeralFileDp1Data(new URL('https://feralfile.com/series/video-series'), fetchImpl, html);

    assert.deepEqual(requested, ['https://feralfile.com/series/video-series/playlist.json']);
  });

  test('refuses to fetch a declared DP-1 document whose href resolves off feralfile.com', async () => {
    const requested: string[] = [];
    const html =
      '<html><head>' +
      '<link rel="alternate" type="application/json" href="https://evil.example/playlist.json" title="DP-1 playlist">' +
      '</head><body></body></html>';
    const fetchImpl = trackingFetch(requested, {});

    const data = await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/series/video-series'),
      fetchImpl,
      html
    );

    assert.deepEqual(data, { items: [] });
    assert.deepEqual(requested, []);
  });

  test('skips a channel-listed series playlist whose URL resolves off feralfile.com', async () => {
    const requested: string[] = [];
    const fetchImpl = trackingFetch(requested, {
      'https://feralfile.com/exhibitions/ex-nihilo-a3c/channel.json': JSON.stringify({
        title: 'Ex Nihilo',
        playlists: [
          'https://evil.example/series-a/playlist.json',
          'https://feralfile.com/series/series-b/playlist.json',
        ],
      }),
      'https://feralfile.com/series/series-b/playlist.json': JSON.stringify({
        items: [
          {
            source: 'https://cdn.example/b.mp4',
            provenance: { contract: { chain: 'tezos', chainId: 'tezos:NetXdQprcVkpaWU', address: TEZOS_COORDS.contract, tokenId: '2' } },
          },
        ],
      }),
    });

    const data = await resolveFeralFileDp1Data(
      new URL('https://feralfile.com/exhibitions/ex-nihilo-a3c'),
      fetchImpl,
      EXHIBITION_PAGE_HTML
    );

    assert.equal(data.items.length, 1);
    assert.ok(!requested.includes('https://evil.example/series-a/playlist.json'));
  });
});

/**
 * trackingFetch builds a deterministic fetch mock over a URL -> body map,
 * recording every request URL it was asked to resolve.
 */
function trackingFetch(requested: string[], responses: Record<string, string>): typeof fetch {
  return (async (input: string | URL | Request): Promise<Response> => {
    const url = input.toString();
    requested.push(url);
    const body = responses[url];
    if (body === undefined) {
      return new Response(null, { status: 404 });
    }
    const contentType = body.trimStart().startsWith('<') ? 'text/html' : 'application/json';
    return new Response(body, { status: 200, headers: { 'Content-Type': contentType } });
  }) as typeof fetch;
}

describe('Feral File declared playlist', () => {
  const PAGE = 'https://feralfile.com/exhibitions/ex-nihilo-a3c';
  const DOC = `${PAGE}/playlist.json`;
  // Served spacing is kept, and neither item has a token this package supports.
  const BODY = JSON.stringify(
    {
      title: 'Ex Nihilo',
      items: [
        { source: 'https://cdn.example/a', provenance: { contract: { chain: 'bitmark' } } },
        { source: 'https://cdn.example/b', provenance: { type: 'offChainURI' } },
      ],
      signatures: [{ kid: 'did:key:zExample' }],
    },
    null,
    2
  );

  function site(responses: Record<string, Response>, requested: string[] = []): typeof fetch {
    return (async (input: string | URL | Request) => {
      requested.push(input.toString());
      return responses[input.toString()]?.clone() ?? new Response(null, { status: 404 });
    }) as typeof fetch;
  }

  test("returns an exhibition's own playlist as served, without reading the channel", async () => {
    const requested: string[] = [];
    const result = await resolveDeclaredPlaylist(PAGE, {
      fetch: site(
        { [PAGE]: new Response(EXHIBITION_PAGE_HTML), [DOC]: new Response(BODY) },
        requested
      ),
    });

    assert.equal(result?.source, 'feralfile');
    assert.equal(result?.url, DOC);
    assert.equal(result?.body, BODY);
    assert.equal(result?.playlist.items.length, 2);
    assert.deepEqual(requested, [PAGE, DOC]);
  });

  test('returns null when nothing is declared', async () => {
    const nothing = site({ [PAGE]: new Response('<html><head></head></html>') });

    assert.equal(await resolveDeclaredPlaylist(PAGE, { fetch: nothing }), null);
    assert.equal(await resolveDeclaredPlaylist(`${PAGE}-missing`, { fetch: nothing }), null);
    assert.equal(await resolveDeclaredPlaylist('https://opensea.io/collection/x', { fetch: nothing }), null);
    assert.equal(await resolveDeclaredPlaylist('not a url', { fetch: nothing }), null);
  });

  test('throws when the page or its declared document cannot be read', async () => {
    const page = new Response(EXHIBITION_PAGE_HTML);
    const cases: Record<string, Response>[] = [
      { [PAGE]: new Response(null, { status: 503 }) },
      { [PAGE]: page, [DOC]: new Response(null, { status: 502 }) },
      { [PAGE]: page, [DOC]: new Response('{"items":[') },
      { [PAGE]: page, [DOC]: new Response('{"items":[]}') },
    ];
    for (const responses of cases) {
      await assert.rejects(resolveDeclaredPlaylist(PAGE, { fetch: site(responses) }), /Feral File/);
    }
  });

  test('refuses a document redirected off feralfile.com', async () => {
    const redirected = new Response(BODY);
    Object.defineProperty(redirected, 'url', { value: 'https://evil.example/playlist.json' });
    const fetchImpl = (async (input: string | URL | Request) =>
      input.toString() === DOC ? redirected : new Response(EXHIBITION_PAGE_HTML)) as typeof fetch;

    await assert.rejects(resolveDeclaredPlaylist(PAGE, { fetch: fetchImpl }), /off-site/);
  });

  test('uses an empty page body as given instead of fetching the page again', async () => {
    const requested: string[] = [];

    assert.equal(await resolveDeclaredPlaylist(PAGE, { html: '', fetch: site({}, requested) }), null);
    assert.deepEqual(requested, []);
  });

  test('says so when there is no fetch to read with', async () => {
    const original = globalThis.fetch;
    Reflect.deleteProperty(globalThis, 'fetch');
    try {
      await assert.rejects(resolveDeclaredPlaylist(PAGE), /No fetch implementation/);
    } finally {
      globalThis.fetch = original;
    }
  });
});
