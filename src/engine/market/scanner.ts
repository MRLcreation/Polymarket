// Market Scanner — stage one of the pipeline:
//
//   Fetch Markets → Analyze → Rank → Quality → hand to the Decision Engine.
//
// Dependency-injected: candidates come from a loader (DB in production, a fake
// in tests) and venue data comes through MarketDataPort. The scanner never
// hardcodes market information — every number is refetched each scan, so the
// analysis updates automatically whenever the venue does.
import type { CandidateMarket, MarketDataPort } from "../types";
import {
  DEFAULT_INTELLIGENCE_CONFIG,
  validateConfig,
  type IntelligenceConfig,
} from "./config";
import {
  adjustedMidpoint,
  analyzeBook,
  analyzeCompetition,
  analyzeLiquidity,
  analyzePrice,
  analyzeReward,
  analyzeRisk,
} from "./analyzers";
import {
  rankMarkets,
  scoreMarketIntelligence,
  type IntelligenceRanking,
  type MarketIntelligence,
} from "./scorer";

export type IntelligenceReport = IntelligenceRanking & {
  scannedAtMs: number;
  scanIntervalSec: number;
  analyzedCount: number;
  skipped: { marketId: string; reason: string }[];
};

export type MarketScanner = {
  /** Run one full scan now. */
  scan(): Promise<IntelligenceReport>;
  /** Serve the last report if it is fresher than the configured interval;
   *  otherwise scan again. This is what UI polling should call. */
  fresh(): Promise<IntelligenceReport>;
  config(): IntelligenceConfig;
};

export function createMarketScanner(deps: {
  loadCandidates: (limit: number) => Promise<CandidateMarket[]>;
  data: MarketDataPort;
  config?: Partial<IntelligenceConfig>;
  /** TTL minutes fed into inventory-risk (defaults to the paper engine's 6h). */
  quoteTtlMinutes?: number;
  nowMs?: () => number;
}): MarketScanner {
  const cfg = validateConfig({ ...DEFAULT_INTELLIGENCE_CONFIG, ...deps.config });
  const now = deps.nowMs ?? (() => Date.now());
  const ttlMin = deps.quoteTtlMinutes ?? 360;
  let last: IntelligenceReport | null = null;

  async function analyzeOne(
    m: CandidateMarket,
  ): Promise<MarketIntelligence | { skip: string }> {
    if (!m.yesTokenId || !m.noTokenId) return { skip: "missing token ids" };
    const [bookYes, bookNo, tape, tickYes] = await Promise.all([
      deps.data.getBook(m.yesTokenId),
      deps.data.getBook(m.noTokenId),
      m.conditionId ? deps.data.getTape(m.conditionId) : Promise.resolve([]),
      deps.data.getTickSize(m.yesTokenId),
    ]);
    if (!bookYes || !bookNo) return { skip: "no live book" };
    const maxSpread = m.maxSpread > 0 ? m.maxSpread : 0.06;
    const minSize = Math.max(5, m.minSize);
    const mid = adjustedMidpoint(bookYes.bids, bookYes.asks, minSize) ?? bookYes.midpoint;
    if (!(mid > 0 && mid < 1)) return { skip: "degenerate midpoint" };

    const book = analyzeBook(bookYes, tickYes > 0 ? tickYes : 0.01);
    const price = analyzePrice(bookYes, tape, m.yesTokenId);
    const liquidity = analyzeLiquidity(bookYes, tape, m.yesTokenId, cfg.plannedShares);
    const competition = analyzeCompetition(
      bookYes,
      bookNo,
      { midYes: mid, maxSpread, minSize },
      m.poolUsdPerDay,
      cfg.plannedShares,
    );
    const reward = analyzeReward(
      m.poolUsdPerDay,
      competition.ourShare,
      cfg.plannedShares,
      competition.validationScore,
    );
    const risk = analyzeRisk({ price, liquidity, competition, ttlMinutes: ttlMin });

    return scoreMarketIntelligence({
      marketId: m.id,
      question: m.name,
      book,
      price,
      liquidity,
      competition,
      reward,
      risk,
      tapePrints: tape.length,
      cfg,
      nowMs: now(),
    });
  }

  async function scan(): Promise<IntelligenceReport> {
    const candidates = await deps.loadCandidates(cfg.candidateLimit);
    const analyzed: MarketIntelligence[] = [];
    const skipped: { marketId: string; reason: string }[] = [];
    for (const m of candidates) {
      try {
        const r = await analyzeOne(m);
        if ("skip" in r) skipped.push({ marketId: m.id, reason: r.skip });
        else analyzed.push(r);
      } catch (e) {
        skipped.push({ marketId: m.id, reason: (e as Error).message });
      }
    }
    const report: IntelligenceReport = {
      ...rankMarkets(analyzed),
      scannedAtMs: now(),
      scanIntervalSec: cfg.scanIntervalSec,
      analyzedCount: analyzed.length,
      skipped,
    };
    last = report;
    return report;
  }

  return {
    scan,
    async fresh() {
      if (last && now() - last.scannedAtMs < cfg.scanIntervalSec * 1000) return last;
      return scan();
    },
    config: () => cfg,
  };
}
