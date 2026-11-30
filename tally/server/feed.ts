// Market data for the resolution engine. Network fetches happen here, before
// the ledger transaction; the domain engine only sees a synchronous snapshot.
import { CRYPTO, MockFeed, type Bar, type MarketFeed } from '../src/domain/market';
import { addDays, etDate, etInstant } from '../src/domain/time';

export interface AsyncFeed {
  name: string;
  fetchBar(ticker: string, date: string): Promise<Bar | null>;
  /** Throws if the feed can't be used (e.g. bad API key). */
  check?(): Promise<void>;
}

export class MockAsyncFeed implements AsyncFeed {
  name = 'mock-eod';
  inner = new MockFeed();
  async fetchBar(ticker: string, date: string) {
    return this.inner.getBar(ticker, date);
  }
}

type Agg = { o: number; c: number; t: number };

/**
 * Polygon.io (Massive) aggregates.
 * - Stocks/ETFs: daily bars; close = official close, prevClose = prior session.
 * - Crypto: minute bars; "close" = price at 4:00 PM ET, prevClose = 4:00 PM ET the previous calendar day.
 */
export class PolygonFeed implements AsyncFeed {
  name = 'polygon';
  private cache = new Map<string, Bar>();
  constructor(
    private apiKey: string,
    private base = 'https://api.polygon.io',
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async aggs(path: string): Promise<Agg[]> {
    const url = `${this.base}${path}${path.includes('?') ? '&' : '?'}apiKey=${encodeURIComponent(this.apiKey)}`;
    const res = await this.fetchImpl(url, { headers: { accept: 'application/json' } });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const hint = res.status === 401 || res.status === 403 ? ' (check POLYGON_API_KEY)' : res.status === 429 ? ' (rate limited)' : '';
      throw new Error(`polygon ${res.status}${hint}: ${detail.slice(0, 120)}`);
    }
    const body = (await res.json()) as { results?: Agg[] };
    return body.results ?? [];
  }

  async check() {
    const today = etDate(new Date());
    await this.aggs(`/v2/aggs/ticker/SPY/range/1/day/${addDays(today, -7)}/${today}?limit=1`);
  }

  async fetchBar(ticker: string, date: string): Promise<Bar | null> {
    const key = `${ticker}|${date}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const bar = CRYPTO.has(ticker) ? await this.crypto(ticker, date) : await this.stock(ticker, date);
    if (bar) this.cache.set(key, bar);
    return bar;
  }

  private async stock(ticker: string, date: string): Promise<Bar | null> {
    const rows = await this.aggs(`/v2/aggs/ticker/${encodeURIComponent(ticker)}/range/1/day/${addDays(date, -10)}/${date}?adjusted=true&sort=asc&limit=50`);
    const i = rows.findIndex((r) => etDate(new Date(r.t)) === date);
    if (i < 1) return null; // no bar yet, or no prior session in range
    return { ticker, date, open: rows[i].o, close: rows[i].c, prevClose: rows[i - 1].c };
  }

  private async priceAt4(sym: string, date: string): Promise<number | null> {
    const to = etInstant(date, 16, 0).getTime();
    const from = to - 10 * 60_000;
    const rows = await this.aggs(`/v2/aggs/ticker/${encodeURIComponent(sym)}/range/1/minute/${from}/${to}?adjusted=true&sort=asc&limit=50`);
    // The minute bar starting 3:59 closes at 4:00:00.
    const before = rows.filter((r) => r.t < to);
    return before.length ? before[before.length - 1].c : null;
  }

  private async crypto(ticker: string, date: string): Promise<Bar | null> {
    const sym = `X:${ticker}USD`;
    const [close, prevClose] = await Promise.all([this.priceAt4(sym, date), this.priceAt4(sym, addDays(date, -1))]);
    if (close === null || prevClose === null) return null;
    return { ticker, date, open: prevClose, close, prevClose };
  }
}

export function createFeed(env = process.env): AsyncFeed {
  if (env.POLYGON_API_KEY) return new PolygonFeed(env.POLYGON_API_KEY, env.POLYGON_BASE_URL || undefined);
  return new MockAsyncFeed();
}

/** Synchronous snapshot for the pure resolution engine. */
export function snapshotFeed(name: string, bars: Map<string, Bar | null>): MarketFeed {
  return { name, getBar: (t, d) => bars.get(`${t}|${d}`) ?? null };
}
