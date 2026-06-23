import { NextRequest, NextResponse } from 'next/server';
import { RouletteEngine } from '@/lib/roulette/engine';
import { getDozen } from '@/lib/roulette/types';
import * as dbService from '@/lib/roulette/db-service';
import { ensureXGBoostRunning } from '@/lib/xgboost-lazy-start';
import {
  getCachedResultIfValid,
  startBackgroundPrecomputation,
  invalidateCache,
  getCacheStatus,
} from '@/lib/roulette/prediction-cache';

// =============================================================================
// Supabase ONLY — No SQLite/Prisma. All data goes to Supabase PostgreSQL.
// =============================================================================

// =============================================================================
// SINGLE SHARED ENGINE — session-aware. The engine is rebuilt when the active
// session changes, so each session's spins/history stay isolated.
// =============================================================================
let sharedEngine: RouletteEngine | null = null;
let sharedEngineLoaded = false;
let sharedEngineSpinCount = 0;
let sharedEngineSessionId: string | null = null; // which session the engine is built for
let engineInitPromise: Promise<RouletteEngine> | null = null;
let lastLearningInsights: dbService.LearningInsight | null = null;

async function getOrCreateEngine(sessionId: string): Promise<RouletteEngine> {
  // If the engine is loaded but for a DIFFERENT session, reset it so the new
  // session gets a clean rebuild (no cross-session data leakage).
  if (sharedEngine && sharedEngineLoaded && sharedEngineSessionId === sessionId) {
    return sharedEngine;
  }
  // Session changed — wipe the cached engine AND any in-progress init promise
  // so the new session gets a clean rebuild (no cross-session data leakage).
  if (sharedEngineSessionId !== sessionId) {
    sharedEngine = null;
    sharedEngineSessionId = null;
    sharedEngineLoaded = false;
    sharedEngineSpinCount = 0;
    engineInitPromise = null; // CRITICAL: clear stale promise from old session
  }

  if (engineInitPromise) {
    return engineInitPromise;
  }

  console.log(`[RouletteAPI] getOrCreateEngine: building engine for session ${sessionId}`);
  engineInitPromise = (async () => {
    try {
      const engine = new RouletteEngine();

      // ===== PRIORITY 1: Try to restore from serialized engine state =====
      // CRITICAL: only restore if the saved state belongs to THIS session.
      // If the saved sessionId ≠ current sessionId, skip restore → go to replay.
      // This prevents cross-session data leakage (the bug where loading a
      // different session showed the wrong history).
      try {
        const savedState = await dbService.loadEngineState();
        if (savedState && savedState.state && savedState.sessionId === sessionId) {
          engine.deserialize(savedState.state);
          sharedEngineSpinCount = savedState.spinCount || engine.getStats().totalSpins;
          console.log(`[RouletteAPI] Restored engine from serialized state (${sharedEngineSpinCount} spins, ${(savedState.state.length / 1024).toFixed(1)}KB) for session ${sessionId} ✓ session match`);

          // Check if there are NEW spins for THIS session since the last save
          const sessionSpins = await dbService.getSpinsBySession(sessionId);
          if (sessionSpins.length > sharedEngineSpinCount) {
            console.log(`[RouletteAPI] Found ${sessionSpins.length - sharedEngineSpinCount} new spins for session ${sessionId}, replaying...`);
            let newCount = 0;
            for (let i = sharedEngineSpinCount; i < sessionSpins.length; i++) {
              engine.addSpin(sessionSpins[i].number);
              newCount++;
            }
            sharedEngineSpinCount += newCount;
            console.log(`[RouletteAPI] Replayed ${newCount} new spins, total: ${sharedEngineSpinCount}`);
          }

          sharedEngine = engine;
          sharedEngineLoaded = true;
          sharedEngineSessionId = sessionId;
          return engine;
        } else if (savedState && savedState.sessionId !== sessionId) {
          console.log(`[RouletteAPI] Saved engine state is for session "${savedState.sessionId}" but active session is "${sessionId}" — skipping restore, will replay fresh`);
        }
      } catch (stateError) {
        console.error('[RouletteAPI] Failed to load engine state, falling back to replay:', stateError);
      }

      // ===== PRIORITY 2: Fallback — Replay only THIS session's spins =====
      try {
        const sessionSpins = await dbService.getSpinsBySession(sessionId);
        console.log(`[RouletteAPI] Session ${sessionId} has ${sessionSpins.length} spins to replay into engine`);
        if (sessionSpins.length > 0) {
          // sessionSpins is already chronological (asc), no need to reverse
          let replayedCount = 0;
          for (const spin of sessionSpins) {
            engine.addSpin(spin.number);
            replayedCount++;
          }
          sharedEngineSpinCount = replayedCount;
          console.log(`[RouletteAPI] Loaded ${replayedCount} spins into engine for session ${sessionId} (replay)`);
        } else {
          sharedEngineSpinCount = 0;
        }
      } catch (error) {
        console.error('[RouletteAPI] Failed to load session spins into engine:', error);
        sharedEngineSpinCount = 0;
      }

      sharedEngine = engine;
      sharedEngineLoaded = true;
      sharedEngineSessionId = sessionId;

      // Save engine state after first replay so next startup is instant
      try {
        const serialized = engine.serialize();
        await dbService.saveEngineState(serialized, sharedEngineSpinCount, sessionId);
        console.log(`[RouletteAPI] Saved engine state after initial replay (${(serialized.length / 1024).toFixed(1)}KB)`);
      } catch { /* non-critical */ }

      return engine;
    } finally {
      engineInitPromise = null;
    }
  })();

  return engineInitPromise;
}

/** Reload history from the DB into the shared engine for a SPECIFIC session.
 *  Session-aware: only replays spins belonging to the given sessionId, and only
 *  restores serialized state if it belongs to that session. This prevents the
 *  "loadHistory shows different spin count than getState" bug caused by mixing
 *  spins from other sessions.
 */
async function reloadHistoryIntoEngine(sessionId: string): Promise<{ replayedCount: number }> {
  // Try to restore from serialized state first — ONLY if it belongs to this session
  try {
    const savedState = await dbService.loadEngineState();
    if (savedState && savedState.state && savedState.sessionId === sessionId) {
      const engine = new RouletteEngine();
      engine.deserialize(savedState.state);
      const spinCount = savedState.spinCount || engine.getStats().totalSpins;

      // Check for NEW spins for THIS session since last save
      const sessionSpins = await dbService.getSpinsBySession(sessionId);
      if (sessionSpins.length > spinCount) {
        for (let i = spinCount; i < sessionSpins.length; i++) {
          engine.addSpin(sessionSpins[i].number);
        }
      }

      sharedEngine = engine;
      sharedEngineLoaded = true;
      sharedEngineSpinCount = engine.getStats().totalSpins;
      sharedEngineSessionId = sessionId;
      engineInitPromise = null;
      console.log(`[RouletteAPI] Reloaded engine from serialized state (${sharedEngineSpinCount} spins) for session ${sessionId}`);
      return { replayedCount: sharedEngineSpinCount };
    } else if (savedState && savedState.sessionId !== sessionId) {
      console.log(`[RouletteAPI] reloadHistory: saved state is for session "${savedState.sessionId}" but active is "${sessionId}" — skipping restore, will replay fresh`);
    }
  } catch (stateError) {
    console.error('[RouletteAPI] Failed to load engine state for reload, falling back to replay:', stateError);
  }

  // Fallback: Replay only THIS session's spins from scratch
  const engine = new RouletteEngine();
  let replayedCount = 0;
  try {
    const sessionSpins = await dbService.getSpinsBySession(sessionId);
    console.log(`[RouletteAPI] Reload: session ${sessionId} has ${sessionSpins.length} spins`);
    if (sessionSpins.length > 0) {
      // sessionSpins is already chronological (asc), no need to reverse
      for (const spin of sessionSpins) {
        try {
          engine.addSpin(spin.number);
          replayedCount++;
        } catch (spinError) {
          console.error(`[RouletteAPI] Failed to replay spin ${spin.number}:`, spinError);
        }
      }
    }
  } catch (error) {
    console.error('[RouletteAPI] Failed to reload historical spins:', error);
  }

  sharedEngine = engine;
  sharedEngineLoaded = true;
  sharedEngineSpinCount = replayedCount;
  sharedEngineSessionId = sessionId;
  engineInitPromise = null;
  console.log(`[RouletteAPI] Reloaded ${replayedCount} spins into engine for session ${sessionId} (replay fallback)`);

  // Save engine state after replay
  try {
    const serialized = engine.serialize();
    await dbService.saveEngineState(serialized, replayedCount, sessionId);
  } catch { /* non-critical */ }

  return { replayedCount };
}

/**
 * Compute CONSISTENT stats from stored PredictionHistory.
 *
 * WHY THIS EXISTS:
 * On page refresh, `loadHistory` replays all spins into a fresh engine.
 * But the replayed engine starts with EMPTY learning state, so its
 * predictions (and therefore wins/losses/score/winRate) DIFFER from what
 * the user saw live. This caused the stats panel to show different numbers
 * than the history panel after a refresh — a serious trust issue.
 *
 * FIX: Derive the factual counts (totalSpins, wins, losses, score, winRate)
 * from the IMMUTABLE stored PredictionHistory table — the exact same data
 * the history panel uses. This guarantees stats === history on every refresh,
 * matching exactly what the user saw live.
 *
 * Analytical fields (entropy, bayesian, gapData, etc.) are kept from the
 * engine since they're derived states, not factual counts.
 */
function computeConsistentStatsFromHistory(
  storedHistory: dbService.PredictionHistoryEntry[],
  dbTotalSpins: number,
  engineStats: ReturnType<RouletteEngine['getStats']>,
): typeof engineStats {
  const wins = storedHistory.filter(h => h.isWin).length;
  const losses = storedHistory.filter(h => !h.isWin).length;
  const totalPredictions = wins + losses;
  const score = storedHistory.reduce((sum, h) => sum + (h.scoreDelta ?? (h.isWin ? 1 : -1)), 0);

  return {
    ...engineStats,
    totalSpins: dbTotalSpins,
    wins,
    losses,
    score,
    winRate: totalPredictions > 0 ? wins / totalPredictions : 0,
  };
}

/** Compute dozen distribution from spins */
function computeDozenDistribution(engine: RouletteEngine): Record<number, number> {
  const spins = engine.getRecentSpins(9999);
  const dist: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  for (const s of spins) {
    const d = getDozen(s.number);
    dist[d] = (dist[d] || 0) + 1;
  }
  return dist;
}

/** Determine context for miss pattern tracking */
function getContextFromEngine(engine: RouletteEngine): {
  patternType: string;
  entropy: number;
  gapStatus: string;
  streakStatus: string;
  recentSequence: number[];
} {
  const stats = engine.getStats();
  const recentSpins = engine.getRecentSpins(10);
  const recentSequence = recentSpins.map(s => getDozen(s.number)).filter(d => d !== 0);

  return {
    patternType: stats.entropy?.noiseLevel === 'low' ? 'strong-pattern' : 'weak-pattern',
    entropy: stats.entropy?.recentEntropy ?? 1.585,
    gapStatus: stats.anomaly?.isAnomaly ? 'critical' : 'normal',
    streakStatus: recentSequence.length >= 3 && new Set(recentSequence.slice(-3)).size === 1 ? 'hot' : 'none',
    recentSequence,
  };
}

// =============================================================================
// XGBoost Integration — Call Python service
// =============================================================================

interface XGBoostPrediction {
  predicted_dozens: number[];
  confidence: number;
  dozen_probabilities: Record<string, number>;
  model_version: string;
  source: string;
}

// In-memory settings fallback (used when Supabase is not configured)
const memorySettings = new Map<string, string>();

/** Get the XGBoost server URL from database settings, with auto-detection fallback */
async function getXGBoostServerUrl(): Promise<string | null> {
  try {
    // Try in-memory first
    const memUrl = memorySettings.get('xgboostServerUrl');
    if (memUrl) return memUrl.replace(/\/+$/, '');
    // Try database
    const url = await getSetting('xgboostServerUrl');
    if (url) {
      memorySettings.set('xgboostServerUrl', url);
      return url.replace(/\/+$/, '');
    }
    // Auto-detect: try localhost:3030
    try {
      const res = await fetch('http://localhost:3030/api/status', { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const data = await res.json();
        if (data.status === 'ok') {
          memorySettings.set('xgboostServerUrl', 'http://localhost:3030');
          setSetting('xgboostServerUrl', 'http://localhost:3030').catch(() => {});
          return 'http://localhost:3030';
        }
      }
    } catch { /* not available */ }
    return null;
  } catch {
    return null;
  }
}

/** Check if XGBoost is enabled in settings — auto-enables if service is running */
async function isXGBoostEnabled(): Promise<boolean> {
  try {
    // Try in-memory first
    const memValue = memorySettings.get('xgboostEnabled');
    if (memValue === 'true') return true;
    if (memValue === 'false') return false;
    // Try database
    const value = await getSetting('xgboostEnabled');
    if (value === 'true') {
      memorySettings.set('xgboostEnabled', 'true');
      return true;
    }
    // Auto-enable: if the setting is not explicitly 'false' and the service is running,
    // enable XGBoost integration automatically
    if (value === null || value === undefined) {
      // Check if the service is running on localhost:3030
      try {
        const res = await fetch('http://localhost:3030/api/status', { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          const data = await res.json();
          if (data.status === 'ok') {
            // Auto-enable and save the setting (in-memory + database)
            memorySettings.set('xgboostEnabled', 'true');
            memorySettings.set('xgboostServerUrl', 'http://localhost:3030');
            setSetting('xgboostEnabled', 'true').catch(() => {});
            setSetting('xgboostServerUrl', 'http://localhost:3030').catch(() => {});
            console.log('[XGBoost] Auto-enabled — service detected on localhost:3030');
            return true;
          }
        }
      } catch { /* service not running */ }
      return false;
    }
    return value === 'true';
  } catch {
    return false;
  }
}

/** Call XGBoost service for prediction (with auto-start) */
async function getXGBoostPrediction(
  serverUrl: string,
  recentSpins: number[]
): Promise<XGBoostPrediction | null> {
  try {
    const baseUrl = serverUrl.replace(/\/+$/, '');
    const url = `${baseUrl}/api/predict`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recentSpins }),
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json();
    if (data.success) {
      return {
        predicted_dozens: data.predicted_dozens,
        confidence: data.confidence,
        dozen_probabilities: data.dozen_probabilities,
        model_version: data.model_version,
        source: data.source,
      };
    }
    return null;
  } catch (error) {
    console.log('[XGBoost] Prediction failed, attempting auto-start...');
    const started = await ensureXGBoostRunning();
    if (started) {
      try {
        const baseUrl = serverUrl.replace(/\/+$/, '');
        const url = `${baseUrl}/api/predict`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ recentSpins }),
          signal: AbortSignal.timeout(5000),
        });
        const data = await res.json();
        if (data.success) {
          return {
            predicted_dozens: data.predicted_dozens,
            confidence: data.confidence,
            dozen_probabilities: data.dozen_probabilities,
            model_version: data.model_version,
            source: data.source,
          };
        }
      } catch { /* Still failed after auto-start */ }
    }
    console.error('XGBoost prediction error:', error);
    return null;
  }
}

/** Train XGBoost model with historical data */
async function trainXGBoostModel(
  serverUrl: string,
  spins: { number: number; dozen: number }[]
): Promise<{ success: boolean; accuracy?: number; error?: string }> {
  try {
    const url = `${serverUrl.replace(/\/+$/, '')}/api/train`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spins }),
      signal: AbortSignal.timeout(300000),
    });
    const data = await res.json();
    return {
      success: data.success,
      accuracy: data.accuracy,
      error: data.error,
    };
  } catch (error) {
    console.error('XGBoost training error:', error);
    return { success: false, error: String(error) };
  }
}

/** Get XGBoost service status (with auto-start) */
async function getXGBoostStatus(serverUrl: string): Promise<Record<string, unknown> | null> {
  try {
    const url = `${serverUrl.replace(/\/+$/, '')}/api/status`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return await res.json();
  } catch {
    const started = await ensureXGBoostRunning();
    if (started) {
      try {
        const url = `${serverUrl.replace(/\/+$/, '')}/api/status`;
        const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
        return await res.json();
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Analyze misses using XGBoost service */
async function analyzeMissesWithXGBoost(
  serverUrl: string,
  spins: { number: number; dozen: number }[],
  predictions: Record<string, unknown>[]
): Promise<Record<string, unknown> | null> {
  try {
    const url = `${serverUrl.replace(/\/+$/, '')}/api/analyze-misses`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spins, predictions }),
      signal: AbortSignal.timeout(10000),
    });
    return await res.json();
  } catch {
    return null;
  }
}

// =============================================================================
// Settings Helpers — Supabase ONLY
// =============================================================================

async function getSetting(key: string): Promise<string | null> {
  try {
    const { data, error } = await dbService.getSetting(key);
    if (error || !data) return null;
    return data;
  } catch {
    return null;
  }
}

async function setSetting(key: string, value: string): Promise<void> {
  try {
    await dbService.setSetting(key, value);
  } catch (error) {
    console.error('[Settings] Failed to save setting:', key, error);
  }
}

// =============================================================================
// Background Processing — Per-spin training with all AI systems
// =============================================================================
// After each spin: save to Supabase → verify predictions → record miss patterns →
// generate learning insights → save new predictions → save pattern memory →
// auto-train XGBoost → pre-compute next 37 predictions
// =============================================================================

async function performBackgroundSpinProcessing(
  engine: RouletteEngine,
  number: number,
  sessionId: string,
  engineAlreadyUpdated: boolean = false,
  historyEntryId: number | null = null,
): Promise<void> {
  const bgStart = Date.now();
  try {
    // 0. If engine wasn't updated yet (cache-hit path), update it now
    if (!engineAlreadyUpdated) {
      engine.addSpin(number);
    }

    // 0.5. Quick check: are Supabase tables available?
    const tablesReady = await dbService.areTablesAvailable();

    // Even if Supabase is not available, we still process XGBoost learning
    // The XGBoost service has its own SQLite database for learning
    if (!tablesReady) {
      // Tables don't exist yet — skip Supabase DB operations
      // BUT still do XGBoost learning and pre-compute
      await performXGBoostProcessing(engine, number, sessionId);
      startBackgroundPrecomputation(engine);
      return;
    }

    // 1. Save spin to Supabase (with one retry, no delay for speed)
    let spinId: string;
    try {
      spinId = await dbService.saveSpin(number, getDozen(number), sessionId);
    } catch (dbError) {
      // Retry once
      try {
        spinId = await dbService.saveSpin(number, getDozen(number), sessionId);
      } catch (retryError) {
        // DB not available — still pre-compute for next spin
        startBackgroundPrecomputation(engine);
        return;
      }
    }

    // 2. Verify pending predictions
    const dozen = getDozen(number);
    const verificationResults = await dbService.verifyPendingPredictions(spinId, dozen);

    // 3. Record miss patterns and system performance — LEARN FROM MISSES
    const currentContext = getContextFromEngine(engine);
    // Run verification results processing in parallel-ish with fire-and-forget
    for (const vr of verificationResults) {
      const contextKey = `${vr.patternType}:${currentContext.entropy < 1.0 ? 'low' : currentContext.entropy < 1.3 ? 'medium' : 'high'}:${currentContext.gapStatus}:${currentContext.streakStatus}`;
      dbService.recordSystemPerformance(vr.systemLabel, contextKey, vr.wasWin).catch(() => {});
      if (!vr.wasWin) {
        dbService.recordMissPattern(
          `${vr.patternType}:${vr.source}`,
          dozen,
          vr.predictedDozens,
          {
            entropy: currentContext.entropy,
            gapStatus: currentContext.gapStatus,
            streakStatus: currentContext.streakStatus,
            patternType: vr.patternType,
          },
          currentContext.recentSequence,
          determineMissType(vr, currentContext),
          computeMissSeverity(vr.confidence)
        ).catch(() => {});
      }
    }

    // 4. Get learning insights and apply to engine — AVOID FUTURE MISSES
    // FIXED: Compute learning insights on EVERY spin (was every 3rd) for better miss avoidance
    const statsForInsights = engine.getStats();
    if (statsForInsights.totalSpins >= 3) { // Need at least 3 spins for meaningful insights
      try {
        const learningInsights = await dbService.generateLearningInsights(currentContext);
        if (learningInsights.dozenBlacklist.length > 0 || learningInsights.dozenBoost.length > 0) {
          for (const blacklistedDozen of learningInsights.dozenBlacklist) {
            engine.applyDozenPenalty(blacklistedDozen);
          }
          for (const boostedDozen of learningInsights.dozenBoost) {
            engine.applyDozenBoost(boostedDozen);
          }
        }
        // Store learning insights for frontend display
        lastLearningInsights = learningInsights;
      } catch { /* learning insights are optional */ }
    }

    // 5. Save prediction to Supabase (fire-and-forget for speed)
    const currentPred = engine.getCurrentPrediction();
    if (currentPred) {
      const predictionPromises: Promise<string>[] = [];
      if (currentPred.combined?.dozens) {
        predictionPromises.push(
          dbService.savePrediction(
            spinId, currentPred.combined.dozens, currentPred.patternType || 'unknown',
            currentPred.combined.confidence || 0.5, currentPred.combined.source || 'combined', 'combined'
          )
        );
      }
      if (currentPred.system1?.dozens) {
        predictionPromises.push(dbService.savePrediction(spinId, currentPred.system1.dozens, currentPred.system1.patternType, currentPred.system1.confidence, currentPred.system1.source || 'system1', 'system1'));
      }
      if (currentPred.system2?.dozens) {
        predictionPromises.push(dbService.savePrediction(spinId, currentPred.system2.dozens, currentPred.system2.patternType, currentPred.system2.confidence, currentPred.system2.source || 'system2', 'system2'));
      }
      if (currentPred.system3?.dozens) {
        predictionPromises.push(dbService.savePrediction(spinId, currentPred.system3.dozens, currentPred.system3.patternType, currentPred.system3.confidence, currentPred.system3.source || 'system3', 'system3'));
      }
      // Fire-and-forget — don't wait for prediction saves
      Promise.all(predictionPromises).catch(() => {});
    }

    // 6. Save pattern memory (every 2 spins — was every 5, increased for better miss tracking)
    if (statsForInsights.totalSpins % 2 === 0) {
      const patternMemory = engine.getPatternMemory();
      if (patternMemory && patternMemory.length > 0) {
        dbService.bulkSavePatternMemory(patternMemory).catch(() => {});
      }
    }

    // 6.5. Save prediction history entry to DB for consistent display across refreshes
    // RACE CONDITION FIX: Use the historyEntryId passed from addSpin() to find the
    // EXACT entry created by THIS spin — NOT engineHistory[last]. When multiple spins
    // arrive in quick succession, setImmediate background processing may run AFTER
    // later spins have been added, so "last entry" would be wrong (causing duplicates
    // and missing entries). Matching by uniqueId is deterministic and race-free.
    const engineHistory = engine.getHistory();
    const entryToSave = (historyEntryId !== null && historyEntryId !== undefined)
      ? engineHistory.find(h => h.uniqueId === historyEntryId)
      : (engineHistory.length > 0 ? engineHistory[engineHistory.length - 1] : null);
    if (entryToSave) {
      const prevPredDozens = engine.getPrevPredictionDozens();
      dbService.savePredictionHistoryEntry({
        uniqueId: entryToSave.uniqueId,
        result: entryToSave.result,
        triggerNumber: entryToSave.triggerNumber,
        totalNumber: entryToSave.totalNumber,
        isWin: entryToSave.isWin,
        explanation: entryToSave.explanation,
        system1Result: entryToSave.system1Result,
        system2Result: entryToSave.system2Result,
        system3Result: entryToSave.system3Result,
        combinedResult: entryToSave.combinedResult,
        patternType: entryToSave.patternType,
        system1Win: entryToSave.system1Win,
        system2Win: entryToSave.system2Win,
        system3Win: entryToSave.system3Win,
        combinedWin: entryToSave.combinedWin,
        predictedDozens: prevPredDozens.combined,
        actualDozen: getDozen(number),
        confidence: Number.isFinite(currentPred?.combined?.confidence as number)
          ? (currentPred!.combined!.confidence as number)
          : 0.5,
        source: entryToSave.combinedSource || (currentPred?.combined?.source ?? ''),
        score: entryToSave.score,
        scoreDelta: entryToSave.scoreDelta,
      }, sessionId).catch((e) => {
        console.error('[DB] savePredictionHistoryEntry FAILED:', e.message || e);
      });
    }

    // 6.6. Save serialized engine state after EVERY spin (was every 5).
    // This ensures page refresh always restores the EXACT current state —
    // no "new spins to replay" gap that could produce different predictions.
    try {
      const serialized = engine.serialize();
      dbService.saveEngineState(serialized, statsForInsights.totalSpins, sessionId).catch(() => {});
    } catch { /* non-critical */ }

    // 7. XGBoost Processing — auto-train, record outcome, get prediction
    await performXGBoostProcessing(engine, number, sessionId, statsForInsights.totalSpins);

    // 8. PRE-COMPUTE NEXT 37 PREDICTIONS — instant response for next spin
    startBackgroundPrecomputation(engine);

    const bgTime = Date.now() - bgStart;
    console.log(`[BG] Spin ${number} processed in ${bgTime}ms`);
  } catch (error) {
    console.error('[BG] Background processing error:', error);
    try {
      startBackgroundPrecomputation(engine);
    } catch { /* ignore */ }
  }
}

/**
 * XGBoost Processing — handles all XGBoost-related background work:
 * 1. Auto-train the XGBoost model every spin (after 5 initial spins)
 * 2. Record WIN/MISS outcome to XGBoost learning DB (learn from every spin)
 * 3. Get XGBoost prediction for next spin and feed it into the engine
 *
 * This function works EVEN WITHOUT Supabase — the XGBoost service has its own
 * SQLite database for persistent learning.
 */
async function performXGBoostProcessing(
  engine: RouletteEngine,
  number: number,
  sessionId: string,
  totalSpins?: number,
): Promise<void> {
  try {
    const xgboostUrl = await getXGBoostServerUrl();
    const xgboostEnabled = await isXGBoostEnabled();
    if (!xgboostEnabled || !xgboostUrl) return;

    const spinCount = totalSpins ?? engine.getStats().totalSpins;

    // 1. AUTO-TRAIN XGBoost model every spin (after 5 initial spins)
    if (spinCount >= 5) {
      const useFullDataset = spinCount % 50 === 0;
      const trainingPromise = useFullDataset
        ? dbService.getAllSpins().catch(() => [])
        : dbService.getRecentSpins(Math.min(100, spinCount)).catch(() => []);
      trainingPromise.then(trainingSpins => {
        if (trainingSpins && trainingSpins.length >= 5) {
          trainXGBoostModel(xgboostUrl, trainingSpins).catch(() => {});
        }
      }).catch(() => {});
    }

    // 2. AUTO-RECORD WIN/MISS TO XGBOOST LEARNING DB — learn from every spin
    // This feeds every spin's result to the XGBoost service so it learns
    // from WINs and MISSes and avoids repeating the same mistakes
    try {
      const history = engine.getHistory();
      if (history.length > 0) {
        const lastEntry = history[history.length - 1];
        const prevPredDozens = engine.getPrevPredictionDozens();
        // HARD RULE: a removed (excluded) number is NEVER a HIT, always a MISS.
        // The engine already sets isWin=false when hitExcludedNumber is true,
        // but we enforce it here defensively so no future regression can ever
        // record a removed-number spin as a WIN to the learning DB.
        const hitExcluded = !!lastEntry.hitExcludedNumber;
        const wasWin = hitExcluded ? false : !!lastEntry.isWin;
        // Call the dedicated /api/record-outcome endpoint for efficient per-spin learning
        // AWAIT the fetch so we can log success/failure accurately (was fire-and-forget before)
        const recordResp = await fetch(`${xgboostUrl.replace(/\/+$/, '')}/api/record-outcome`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            predictedDozens: prevPredDozens.combined,
            actualDozen: getDozen(number),
            wasWin,
            confidence: hitExcluded ? 0.3 : 0.7,
            patternType: lastEntry.patternType,
            source: lastEntry.combinedSource || 'combined',
            sessionId,
            hitExcludedNumber: hitExcluded,
            excludeNumbers: lastEntry.excludeNumbers,
          }),
          signal: AbortSignal.timeout(8000),
        }).catch((e) => {
          console.error(`[XGBoost] record-outcome FAILED for spin ${number}:`, e.message || e);
          return null;
        });
        if (recordResp && recordResp.ok) {
          const rd = await recordResp.json().catch(() => ({}));
          console.log(`[XGBoost] Recorded outcome: ${lastEntry.isWin ? 'WIN' : 'MISS'} for spin ${number} → db_type=${rd.db_type || '?'}, consecutive_misses=${rd.consecutive_misses ?? '?'}`);
        } else if (recordResp) {
          console.error(`[XGBoost] record-outcome HTTP ${recordResp.status} for spin ${number}`);
        }
      }
    } catch (e) { console.error('[XGBoost] record-outcome error:', e); }

    // 2b. RECORD EXCLUSION OUTCOME to Supabase-persisted learning table
    // This tracks which of the 6 "removed numbers" actually hit, so the system
    // learns over time which numbers are DANGEROUS to exclude and stops
    // suggesting them. Persisted in xgb_state under key 'exclusion_learning_v1'.
    try {
      const history = engine.getHistory();
      if (history.length > 0) {
        const lastEntry = history[history.length - 1];
        const prevExcluded = lastEntry.excludeNumbers || [];
        if (prevExcluded.length > 0) {
          await fetch(`${xgboostUrl.replace(/\/+$/, '')}/api/exclusion-learning`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              excludedNumbers: prevExcluded,
              actualNumber: number,
            }),
            signal: AbortSignal.timeout(5000),
          }).catch((e) => {
            console.error(`[ExclusionLearn] record failed for spin ${number}:`, e.message || e);
          });
        }
      }
    } catch (e) { console.error('[ExclusionLearn] record error:', e); }

    // 2c. FETCH UPDATED exclusion learning and feed into the engine for the
    // NEXT prediction. Numbers with high danger scores will be hard-protected
    // from exclusion so they don't hit next spin.
    try {
      const learnResp = await fetch(`${xgboostUrl.replace(/\/+$/, '')}/api/exclusion-learning`, {
        signal: AbortSignal.timeout(5000),
      }).catch(() => null);
      if (learnResp && learnResp.ok) {
        const learnData = await learnResp.json().catch(() => null);
        if (learnData?.success && learnData?.learning) {
          const scores = new Map<number, number>();
          for (const [numStr, info] of Object.entries(learnData.learning as Record<string, { danger_score?: number }>)) {
            const n = Number(numStr);
            const d = typeof info?.danger_score === 'number' ? info.danger_score : 0;
            if (n >= 0 && n <= 36 && d > 0) {
              scores.set(n, d);
            }
          }
          if (scores.size > 0) {
            engine.setExclusionDangerBoost(scores);
          }
        }
      }
    } catch (e) { console.error('[ExclusionLearn] fetch error:', e); }

    // 3. GET XGBOOST PREDICTION FOR NEXT SPIN — feed into engine for next prediction
    // The XGBoost prediction will be used as an additional signal in the
    // engine's combined prediction for the NEXT spin
    try {
      const recentSpinsForXgb = engine.getRecentSpins(20).map(s => s.number);
      if (recentSpinsForXgb.length >= 5) {
        const xgbPred = await getXGBoostPrediction(xgboostUrl, recentSpinsForXgb);
        if (xgbPred && xgbPred.predicted_dozens.length === 2) {
          // Store XGBoost prediction in engine for use in next prediction
          engine.setExternalPrediction('xgboost', {
            dozens: xgbPred.predicted_dozens,
            confidence: xgbPred.confidence,
            source: 'XGBoost',
          });
          // Also get ensemble prediction (XGBoost + statistical methods)
          try {
            const ensembleRes = await fetch(`${xgboostUrl.replace(/\/+$/, '')}/api/predict-ensemble`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ recentSpins: recentSpinsForXgb }),
              signal: AbortSignal.timeout(5000),
            });
            const ensembleData = await ensembleRes.json();
            if (ensembleData.success && ensembleData.predicted_dozens?.length === 2) {
              engine.setExternalPrediction('xgboost-ensemble', {
                dozens: ensembleData.predicted_dozens,
                confidence: ensembleData.confidence,
                source: 'XGBoost-Ensemble',
              });
            }
          } catch { /* ensemble optional */ }
        }
      }
    } catch { /* XGBoost prediction optional */ }
  } catch { /* XGBoost processing is optional */ }
}

// =============================================================================
// API Route Handler
// =============================================================================

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { action, number, numbers, sessionId } = body;

    const sid = sessionId || 'default';
    const engine = await getOrCreateEngine(sid);

    switch (action) {
      case 'addSpin': {
        if (typeof number !== 'number' || number < 0 || number > 36) {
          return NextResponse.json({ error: 'Invalid number. Must be 0-36.' }, { status: 400 });
        }

        const addSpinStart = Date.now();
        const currentEngineSpinCount = engine.getStats().totalSpins;

        // Check pre-computation cache for instant response
        const cached = getCachedResultIfValid(number, currentEngineSpinCount);

        if (cached) {
          // CACHE HIT — Use cached prediction
          console.log(`[Cache HIT] Number ${number} → using cached prediction`);

          const result = engine.addSpin(number);
          const recentSpins = engine.getRecentSpins(20);
          const stats = engine.getStats();
          const dozenDist = computeDozenDistribution(engine);
          const history = engine.getHistory();
          const engineTime = Date.now() - addSpinStart;

          // CRITICAL FIX: Always use REAL ENGINE results for prediction, previousResult,
          // and prevPredictionDozens. The cache clone may produce different predictions
          // because its lastPrediction was previously null during deserialization,
          // causing it to skip P1 evaluation and generate stale P2 predictions.
          // This was the root cause of WIN/MISS inversion — the user saw the clone's
          // prediction, but the engine tracked its own (different) prediction.
          const response = NextResponse.json({
            success: true,
            prediction: result.prediction,
            previousResult: result.previousResult
              ? { ...result.previousResult, previousNumber: number }
              : null,
            /** P1 per-system dozens — for accurate frontend WIN/MISS tracking */
            prevPredictionDozens: result.prevPredictionDozens,
            /** 6 numbers to exclude from predicted dozens (least likely to hit) */
            excludeNumbers: result.excludeNumbers,
            spins: recentSpins,
            totalSpins: stats.totalSpins,
            score: result.stats.score,
            stats,
            dozenDistribution: dozenDist,
            recentWinRate: stats.winRate,
            history,
            metaInfo: result.prediction?.metaInfo || null,
            historicalSpinsLoaded: sharedEngineSpinCount || 0,
            autoTrainStatus: {
              lastPredictionVerified: true,
              winsThisVerification: 0,
              missesThisVerification: 0,
              patternMemorySaved: true,
              totalSpinsInEngine: stats.totalSpins,
              xgboostAutoTrained: false,
              consecutiveMisses: engine.getConsecutiveMisses(),
              recoveryMode: engine.isInRecoveryMode(),
            },
            learningInsights: lastLearningInsights,
            _engineTimeMs: engineTime,
            _fromCache: true,
          });

          // Background: DB work + pre-compute next 37
          setImmediate(async () => {
            try {
              await performBackgroundSpinProcessing(engine, number, sid, true, result.lastHistoryEntryId);
            } catch (bgError) {
              console.error('[RouletteAPI] Background processing error (cached):', bgError);
            }
          });

          return response;
        }

        // CACHE MISS — Compute normally
        console.log(`[Cache MISS] Number ${number} → computing prediction normally`);

        const result = engine.addSpin(number);
        const recentSpins = engine.getRecentSpins(20);
        const stats = engine.getStats();
        const dozenDist = computeDozenDistribution(engine);
        const history = engine.getHistory();
        const engineTime = Date.now() - addSpinStart;

        const response = NextResponse.json({
          success: true,
          prediction: result.prediction,
          previousResult: result.previousResult
            ? { ...result.previousResult, previousNumber: number }
            : null,
          /** P1 per-system dozens — for accurate frontend WIN/MISS tracking */
          prevPredictionDozens: result.prevPredictionDozens,
          /** 6 numbers to exclude from predicted dozens (least likely to hit) */
          excludeNumbers: result.excludeNumbers,
          spins: recentSpins,
          totalSpins: stats.totalSpins,
          score: result.stats.score,
          stats,
          dozenDistribution: dozenDist,
          recentWinRate: stats.winRate,
          history,
          metaInfo: result.prediction?.metaInfo || null,
          historicalSpinsLoaded: sharedEngineSpinCount || 0,
          autoTrainStatus: {
            lastPredictionVerified: true,
            winsThisVerification: 0,
            missesThisVerification: 0,
            patternMemorySaved: true,
            totalSpinsInEngine: stats.totalSpins,
            xgboostAutoTrained: false,
            consecutiveMisses: engine.getConsecutiveMisses(),
            recoveryMode: engine.isInRecoveryMode(),
          },
          learningInsights: lastLearningInsights,
          _engineTimeMs: engineTime,
          _fromCache: false,
        });

        // Background: DB work + pre-compute next 37
        setImmediate(async () => {
          try {
            await performBackgroundSpinProcessing(engine, number, sid, true, result.lastHistoryEntryId);
          } catch (bgError) {
            console.error('[RouletteAPI] Background processing error:', bgError);
          }
        });

        return response;
      }

      case 'addBulkSpins': {
        if (!Array.isArray(numbers) || numbers.length === 0) {
          return NextResponse.json({ error: 'Invalid numbers array.' }, { status: 400 });
        }

        invalidateCache();

        // FAST PATH: Add all spins to engine first (instant computation)
        let lastResult: Awaited<ReturnType<typeof engine.addSpin>> | null = null;
        const validNumbers: number[] = [];

        for (const num of numbers) {
          if (typeof num === 'number' && num >= 0 && num <= 36) {
            const result = engine.addSpin(num);
            lastResult = result;
            validNumbers.push(num);
          }
        }

        // Build response IMMEDIATELY — no DB calls blocking
        const recentSpins = engine.getRecentSpins(20);
        const stats = engine.getStats();
        const dozenDist = computeDozenDistribution(engine);

        const response = NextResponse.json({
          success: true,
          prediction: lastResult?.prediction || null,
          previousResult: lastResult?.previousResult ? { ...lastResult.previousResult, previousNumber: numbers[numbers.length - 1] } : null,
          /** BUG FIX: P1 per-system dozens — for accurate frontend WIN/MISS tracking */
          prevPredictionDozens: lastResult?.prevPredictionDozens || null,
          spins: recentSpins,
          totalSpins: stats.totalSpins,
          score: lastResult?.stats.score ?? 0,
          stats,
          dozenDistribution: dozenDist,
          recentWinRate: stats.winRate,
          history: engine.getHistory(),
          metaInfo: lastResult?.prediction?.metaInfo || null,
          historicalSpinsLoaded: sharedEngineSpinCount || 0,
          persistentStats: {
            totalSpins: stats.totalSpins, totalPredictions: 0, totalWins: 0, totalMisses: 0,
            globalWinRate: stats.winRate, totalPatternsLearned: 0, totalMissPatterns: 0,
            bestSystem: 'combined', recentWinRate: stats.winRate,
          },
        });

        // Background: Save all spins to Supabase + verify + learn + pre-compute
        setImmediate(async () => {
          for (const num of validNumbers) {
            try {
              await performBackgroundSpinProcessing(engine, num, sid, true);
            } catch (bgError) {
              console.error('[RouletteAPI] Bulk background processing error:', bgError);
            }
          }
          // Save pattern memory after all spins processed
          try {
            const patternMemory = engine.getPatternMemory();
            if (patternMemory && patternMemory.length > 0) {
              await dbService.bulkSavePatternMemory(patternMemory);
            }
          } catch { /* ignore */ }
        });

        return response;
      }

      case 'undo': {
        engine.undo();
        invalidateCache();
        const recentSpins = engine.getRecentSpins(20);
        const stats = engine.getStats();

        setImmediate(() => {
          startBackgroundPrecomputation(engine);
        });

        return NextResponse.json({
          success: true,
          spins: recentSpins,
          totalSpins: stats.totalSpins,
          stats,
          dozenDistribution: computeDozenDistribution(engine),
          history: engine.getHistory(),
          persistentStats: await dbService.getPersistentStats().catch(() => ({
            totalSpins: 0, totalPredictions: 0, totalWins: 0, totalMisses: 0,
            globalWinRate: 0, totalPatternsLearned: 0, totalMissPatterns: 0,
            bestSystem: 'combined', recentWinRate: 0,
          })),
        });
      }

      case 'clear': {
        sharedEngine = null;
        sharedEngineSessionId = null;
        sharedEngineLoaded = false;
        sharedEngineSpinCount = 0;
        engineInitPromise = null;
        invalidateCache();
        // WIPE THE DATABASE — without this, old spins/predictions/history persist
        // and the engine reloads them on the next addSpin, producing a DIFFERENT
        // state than what the user saw live. Clearing the DB guarantees that
        // after `clear`, live === refresh (both start from empty).
        await dbService.clearAllData().catch((e) => {
          console.error('[RouletteAPI] clearAllData failed:', e);
        });
        const freshEngine = await getOrCreateEngine(sid);
        const freshStats = freshEngine.getStats();
        return NextResponse.json({
          success: true,
          spins: [],
          totalSpins: 0,
          stats: freshStats,
          dozenDistribution: { 0: 0, 1: 0, 2: 0, 3: 0 },
          history: [],
          historicalSpinsLoaded: sharedEngineSpinCount || 0,
          persistentStats: await dbService.getPersistentStats().catch(() => ({
            totalSpins: 0, totalPredictions: 0, totalWins: 0, totalMisses: 0,
            globalWinRate: 0, totalPatternsLearned: 0, totalMissPatterns: 0,
            bestSystem: 'combined', recentWinRate: 0,
          })),
        });
      }

      case 'deleteDataByDateRange': {
        // Delete all spins (and related data) created between startDate and endDate (inclusive).
        // NEVER called on refresh — only via explicit user action from the Settings panel.
        const startDate = String(body.startDate || '');
        const endDate = String(body.endDate || '');
        if (!startDate || !endDate) {
          return NextResponse.json(
            { success: false, error: 'startDate and endDate are required (YYYY-MM-DD)' },
            { status: 400 },
          );
        }
        try {
          const result = await dbService.deleteDataByDateRange(startDate, endDate);
          // Reset the shared engine so it reloads from the (now reduced) DB on next request
          sharedEngine = null;
        sharedEngineSessionId = null;
          sharedEngineLoaded = false;
          sharedEngineSpinCount = 0;
          engineInitPromise = null;
          invalidateCache();
          const freshEngine = await getOrCreateEngine(sid);
          const freshStats = freshEngine.getStats();
          return NextResponse.json({
            success: true,
            message: `Deleted ${result.spinsDeleted} spin(s) and related data between ${startDate} and ${endDate}`,
            deleted: result,
            stats: freshStats,
            totalSpins: freshStats.totalSpins,
            history: freshEngine.getHistory(),
            persistentStats: await dbService.getPersistentStats().catch(() => ({
              totalSpins: 0, totalPredictions: 0, totalWins: 0, totalMisses: 0,
              globalWinRate: 0, totalPatternsLearned: 0, totalMissPatterns: 0,
              bestSystem: 'combined', recentWinRate: 0,
            })),
          });
        } catch (delError) {
          const msg = delError instanceof Error ? delError.message : String(delError);
          return NextResponse.json({ success: false, error: msg }, { status: 400 });
        }
      }

      case 'getAISystems': {
        // Return the full 100+ AI systems registry for the UI's "AI Systems" tab.
        const { AI_SYSTEMS, getAISystemsByCategory, getAISystemStats } = await import('@/lib/roulette/ai-systems-registry');
        return NextResponse.json({
          success: true,
          systems: AI_SYSTEMS,
          byCategory: getAISystemsByCategory(),
          stats: getAISystemStats(),
        });
      }

      case 'getLearningInsights': {
        const currentContext = getContextFromEngine(engine);
        const insights = await dbService.generateLearningInsights(currentContext);
        const topMisses = await dbService.getTopMissPatterns(10);
        const persistentStats = await dbService.getPersistentStats();

        return NextResponse.json({
          success: true,
          insights,
          topMissPatterns: topMisses,
          persistentStats,
        });
      }

      case 'getState': {
        const recentSpins = engine.getRecentSpins(20);
        const stats = engine.getStats();
        const lastPred = engine.getCurrentPrediction();

        setImmediate(() => {
          startBackgroundPrecomputation(engine);
        });

        // CRITICAL: Use DB-stored prediction history (not engine.getHistory())
        // so getState and loadHistory return the SAME history. The engine's
        // in-memory history can differ after serialize/deserialize, but the
        // DB history is the immutable source of truth.
        let displayHistory = engine.getHistory();
        try {
          const storedHistory = await dbService.loadPredictionHistory(sid, 500);
          if (storedHistory.length > 0) {
            displayHistory = storedHistory.map(entry => ({
              uniqueId: entry.uniqueId,
              result: entry.result,
              triggerNumber: entry.triggerNumber,
              totalNumber: entry.totalNumber,
              isWin: entry.isWin,
              explanation: entry.explanation,
              system1Result: entry.system1Result,
              system2Result: entry.system2Result,
              system3Result: entry.system3Result,
              combinedResult: entry.combinedResult,
              patternType: entry.patternType as string,
              system1Win: entry.system1Win,
              system2Win: entry.system2Win,
              system3Win: entry.system3Win,
              combinedWin: entry.combinedWin,
            }));
          }
        } catch { /* fall back to engine history */ }

        return NextResponse.json({
          success: true,
          spins: recentSpins,
          totalSpins: stats.totalSpins,
          stats,
          prediction: lastPred,
          dozenDistribution: computeDozenDistribution(engine),
          recentWinRate: stats.winRate,
          history: displayHistory,
          metaInfo: lastPred?.metaInfo || null,
          historicalSpinsLoaded: sharedEngineSpinCount || 0,
          persistentStats: await dbService.getPersistentStats().catch(() => ({
            totalSpins: 0, totalPredictions: 0, totalWins: 0, totalMisses: 0,
            globalWinRate: 0, totalPatternsLearned: 0, totalMissPatterns: 0,
            bestSystem: 'combined', recentWinRate: 0,
          })),
          learningInsights: lastLearningInsights,
          autoTrainStatus: {
            lastPredictionVerified: true,
            winsThisVerification: 0,
            missesThisVerification: 0,
            patternMemorySaved: true,
            totalSpinsInEngine: stats.totalSpins,
            xgboostAutoTrained: false,
            consecutiveMisses: engine.getConsecutiveMisses(),
            recoveryMode: engine.isInRecoveryMode(),
          },
          cacheStatus: getCacheStatus(),
        });
      }

      case 'loadHistory': {
        try {
          // CRITICAL: Do NOT call reloadHistoryIntoEngine here — that rebuilds
          // the engine and can produce different predictions. Instead, use the
          // session-aware getOrCreateEngine which uses the cached engine if
          // available, or builds it deterministically. This ensures loadHistory
          // returns the SAME data as getState.
          const engine = await getOrCreateEngine(sid);
          const replayedCount = sharedEngineSpinCount;
          const recentSpins = engine.getRecentSpins(20);
          const stats = engine.getStats();
          const lastPred = engine.getCurrentPrediction();

          setImmediate(() => {
            startBackgroundPrecomputation(engine);
          });

          const pStats = await dbService.getPersistentStats().catch(() => ({
            totalSpins: 0, totalPredictions: 0, totalWins: 0, totalMisses: 0,
            globalWinRate: 0, totalPatternsLearned: 0, totalMissPatterns: 0,
            bestSystem: 'combined', recentWinRate: 0,
          }));

          // CRITICAL FIX: Load PREDICTION HISTORY from the database instead of
          // using the engine's recomputed history. When the engine replays spins,
          // it starts with empty learning state, so predictions differ from what
          // was shown live. Using stored history ensures consistency across refreshes.
          let displayHistory = engine.getHistory();
          let storedHistoryRaw: dbService.PredictionHistoryEntry[] = [];
          try {
            storedHistoryRaw = await dbService.loadPredictionHistory(sid, 500);
            if (storedHistoryRaw.length > 0) {
              // Use stored history — it reflects what was ACTUALLY shown to the user
              displayHistory = storedHistoryRaw.map(entry => ({
                uniqueId: entry.uniqueId,
                result: entry.result,
                triggerNumber: entry.triggerNumber,
                totalNumber: entry.totalNumber,
                isWin: entry.isWin,
                explanation: entry.explanation,
                system1Result: entry.system1Result,
                system2Result: entry.system2Result,
                system3Result: entry.system3Result,
                combinedResult: entry.combinedResult,
                patternType: entry.patternType as string,
                system1Win: entry.system1Win,
                system2Win: entry.system2Win,
                system3Win: entry.system3Win,
                combinedWin: entry.combinedWin,
              }));
              console.log(`[loadHistory] Using ${storedHistoryRaw.length} STORED history entries (consistent)`);
            } else {
              console.log(`[loadHistory] No stored history found, using engine recomputed history`);
            }
          } catch (historyError) {
            console.error('[loadHistory] Failed to load stored history, falling back to engine:', historyError);
          }

          // CONSISTENCY FIX: Override the engine-replay stats with counts derived
          // from the IMMUTABLE stored PredictionHistory. This guarantees the stats
          // panel (wins/losses/score/winRate/totalSpins) EXACTLY matches the
          // history panel on every refresh — identical to what the user saw live.
          const consistentStats = storedHistoryRaw.length > 0
            ? computeConsistentStatsFromHistory(storedHistoryRaw, pStats.totalSpins, stats)
            : stats;

          return NextResponse.json({
            success: true,
            replayedCount,
            spinsLoaded: replayedCount,
            spins: recentSpins,
            totalSpins: consistentStats.totalSpins,
            stats: consistentStats,
            prediction: lastPred,
            dozenDistribution: computeDozenDistribution(engine),
            recentWinRate: consistentStats.winRate,
            history: displayHistory,
            historicalSpinsLoaded: replayedCount,
            persistentStats: pStats,
            autoTrainStatus: {
              lastPredictionVerified: true,
              winsThisVerification: 0,
              missesThisVerification: 0,
              patternMemorySaved: true,
              totalSpinsInEngine: consistentStats.totalSpins,
              xgboostAutoTrained: false,
              consecutiveMisses: engine.getConsecutiveMisses(),
              recoveryMode: engine.isInRecoveryMode(),
            },
          });
        } catch (loadError) {
          console.error('[RouletteAPI] loadHistory error:', loadError);
          const engine = sharedEngine || await getOrCreateEngine(sid);
          const recentSpins = engine.getRecentSpins(20);
          const stats = engine.getStats();
          const errorMsg = loadError instanceof Error ? loadError.message : String(loadError);
          return NextResponse.json({
            success: false,
            error: errorMsg.includes('does not exist') || errorMsg.includes('schema cache')
              ? 'Database tables not found. Click "Setup Database" to create them, or apply supabase-schema.sql in your Supabase Dashboard.'
              : 'Failed to reload history from database.',
            details: errorMsg,
            replayedCount: 0,
            spins: recentSpins,
            totalSpins: stats.totalSpins,
            stats,
            prediction: engine.getCurrentPrediction(),
            dozenDistribution: computeDozenDistribution(engine),
            recentWinRate: stats.winRate,
            history: engine.getHistory(),
            historicalSpinsLoaded: sharedEngineSpinCount || 0,
            persistentStats: await dbService.getPersistentStats().catch(() => ({
              totalSpins: 0, totalPredictions: 0, totalWins: 0, totalMisses: 0,
              globalWinRate: 0, totalPatternsLearned: 0, totalMissPatterns: 0,
              bestSystem: 'combined', recentWinRate: 0,
            })),
          });
        }
      }

      case 'verifyDatabase': {
        try {
          const totalSpinsInDB = await dbService.getTotalSpinCount();

          let totalPredictions = 0;
          let totalPatterns = 0;
          let totalMissPatterns = 0;

          try {
            const stats = await dbService.getPersistentStats();
            totalPredictions = stats.totalPredictions;
            totalPatterns = stats.totalPatternsLearned;
            totalMissPatterns = stats.totalMissPatterns;
          } catch { /* ignore */ }

          let dbAccessible = true;
          // Detect actual database backend: Supabase when its env vars are set
          // (e.g. on Vercel), otherwise local SQLite (Prisma).
          const isVercelEnv = process.env.VERCEL === '1';
          const hasSupabaseConfig = !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
          const dbInfo = hasSupabaseConfig ? 'supabase' : 'sqlite';
          try {
            await dbService.getTotalSpinCount();
          } catch (dbCheckError) {
            dbAccessible = false;
          }

          return NextResponse.json({
            success: true,
            health: {
              dbAccessible,
              dbInfo,
              isVercel: isVercelEnv,
              totalSpinsInDB,
              totalPredictions,
              totalPatterns,
              totalMissPatterns,
              status: dbAccessible && totalSpinsInDB >= 0 ? 'healthy' : 'unhealthy',
            },
          });
        } catch (verifyError) {
          console.error('[RouletteAPI] verifyDatabase error:', verifyError);
          const isVercelEnv = process.env.VERCEL === '1';
          const hasSupabaseConfig = !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
          return NextResponse.json({
            success: false,
            error: 'Database verification failed.',
            health: {
              dbAccessible: false,
              dbInfo: hasSupabaseConfig ? 'supabase' : 'sqlite',
              isVercel: isVercelEnv,
              totalSpinsInDB: 0,
              totalPredictions: 0,
              totalPatterns: 0,
              totalMissPatterns: 0,
              status: 'unhealthy',
            },
          });
        }
      }

      case 'getDBSpinCount': {
        try {
          const count = await dbService.getTotalSpinCount();
          return NextResponse.json({ success: true, totalSpinsInDB: count });
        } catch {
          return NextResponse.json({ success: false, totalSpinsInDB: 0, error: 'Database not accessible' });
        }
      }

      case 'setupDatabase': {
        try {
          const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
          const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

          if (!supabaseUrl || !supabaseKey) {
            return NextResponse.json({
              success: false,
              error: 'Supabase credentials not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env',
            });
          }

          const missingTables: string[] = [];
          const existingTables: string[] = [];

          try {
            const spinCount = await dbService.getTotalSpinCount();
            existingTables.push('spins');
            console.log(`[setupDatabase] spins table OK, count: ${spinCount}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.includes('does not exist') || msg.includes('schema cache') || msg.includes('42P01')) {
              missingTables.push('spins');
            } else {
              existingTables.push('spins');
            }
          }

          if (missingTables.length === 0) {
            // Reset tables-available cache so next BG processing picks up the tables
            dbService.resetTablesCache();
            return NextResponse.json({
              success: true,
              message: 'All database tables exist. Database is ready!',
              existingTables,
              missingTables: [],
            });
          }

          return NextResponse.json({
            success: false,
            error: `${missingTables.length} tables are missing: ${missingTables.join(', ')}`,
            existingTables,
            missingTables,
            hint: 'Go to your Supabase Dashboard > SQL Editor and paste the supabase-schema.sql to create the tables.',
          });
        } catch (setupError) {
          const errMsg = setupError instanceof Error ? setupError.message : String(setupError);
          return NextResponse.json({
            success: false,
            error: `Setup failed: ${errMsg}`,
          });
        }
      }

      case 'getSettings': {
        const serverUrl = await getXGBoostServerUrl();
        const enabled = await getSetting('xgboostEnabled');
        const modelVersion = await getSetting('modelVersion');

        let xgboostStatus = null;
        if (serverUrl) {
          xgboostStatus = await getXGBoostStatus(serverUrl);
        }

        return NextResponse.json({
          success: true,
          settings: {
            xgboostServerUrl: serverUrl || '',
            xgboostEnabled: enabled === 'true',
            modelVersion: modelVersion || 'none',
          },
          xgboostStatus,
        });
      }

      case 'saveSettings': {
        const { xgboostServerUrl, xgboostEnabled } = body;
        if (xgboostServerUrl !== undefined) {
          const cleanUrl = String(xgboostServerUrl).replace(/\/+$/, '');
          await setSetting('xgboostServerUrl', cleanUrl);
          // CRITICAL: also update in-memory cache so the change takes effect
          // immediately without requiring a server restart
          memorySettings.set('xgboostServerUrl', cleanUrl);
        }
        if (xgboostEnabled !== undefined) {
          await setSetting('xgboostEnabled', String(xgboostEnabled));
          memorySettings.set('xgboostEnabled', String(xgboostEnabled));
        }

        let connectionStatus = null;
        const url = xgboostServerUrl || await getSetting('xgboostServerUrl');
        if (url) {
          connectionStatus = await getXGBoostStatus(url);
        }

        return NextResponse.json({
          success: true,
          settings: {
            xgboostServerUrl: xgboostServerUrl || await getSetting('xgboostServerUrl') || '',
            xgboostEnabled: xgboostEnabled !== undefined ? xgboostEnabled : (await getSetting('xgboostEnabled')) === 'true',
          },
          connectionStatus,
        });
      }

      case 'testXGBoostConnection': {
        const testUrl = body.serverUrl || await getXGBoostServerUrl();
        if (!testUrl) {
          return NextResponse.json({
            success: false,
            error: 'No server URL configured',
          });
        }

        const status = await getXGBoostStatus(testUrl);
        return NextResponse.json({
          success: !!status,
          status,
          serverUrl: testUrl,
        });
      }

      case 'trainXGBoost': {
        const xgboostUrl = await getXGBoostServerUrl();
        if (!xgboostUrl) {
          return NextResponse.json({
            success: false,
            error: 'XGBoost server URL not configured. Go to Settings and add the server URL.',
          });
        }

        const requestedSpins = body.trainingSpins;
        let allSpins: { number: number; dozen: number; createdAt: Date }[];
        
        if (requestedSpins === 0 || requestedSpins === undefined || requestedSpins === null) {
          allSpins = await dbService.getAllSpins();
        } else {
          allSpins = await dbService.getRecentSpins(requestedSpins);
        }
        
        if (allSpins.length < 20) {
          return NextResponse.json({
            success: false,
            error: `Need at least 20 spins for training. Currently have ${allSpins.length}.`,
          });
        }

        const trainResult = await trainXGBoostModel(xgboostUrl, allSpins);

        if (trainResult.success) {
          await setSetting('modelVersion', `xgb_trained_${Date.now()}`);
        }

        return NextResponse.json({
          success: trainResult.success,
          accuracy: trainResult.accuracy,
          error: trainResult.error,
          trainingSpins: allSpins.length,
        });
      }

      case 'getXGBoostPrediction': {
        const xgboostUrl = await getXGBoostServerUrl();
        const xgboostEnabledFlag = await isXGBoostEnabled();
        if (!xgboostUrl || !xgboostEnabledFlag) {
          return NextResponse.json({
            success: false,
            error: 'XGBoost not configured or not enabled',
          });
        }

        const recentSpinsList = engine.getRecentSpins(20).map(s => s.number);
        const xgbPred = await getXGBoostPrediction(xgboostUrl, recentSpinsList);

        return NextResponse.json({
          success: !!xgbPred,
          prediction: xgbPred,
        });
      }

      case 'analyzeMissesXGBoost': {
        const xgboostUrl = await getXGBoostServerUrl();
        if (!xgboostUrl) {
          return NextResponse.json({ success: false, error: 'XGBoost server URL not configured' });
        }

        const allSpins = await dbService.getAllSpins();
        let recentPreds: { predictedDozens: string; wasWin: boolean | null; confidence: number; patternType: string }[] = [];
        try {
          // Prisma/SQLite-backed query (replaces the Supabase client call).
          const rows = await dbService.getRecentVerifiedPredictions(100);
          recentPreds = rows.map(p => ({
            predictedDozens: p.predictedDozens,
            wasWin: p.wasWin,
            confidence: p.confidence,
            patternType: p.patternType,
          }));
        } catch { /* ignore */ }

        const predictionsForAnalysis = recentPreds.map(p => ({
          predictedDozens: JSON.parse(p.predictedDozens),
          wasWin: p.wasWin,
          confidence: p.confidence,
          patternType: p.patternType,
          actualDozen: p.wasWin ? JSON.parse(p.predictedDozens)[0] : 0,
        }));

        const analysis = await analyzeMissesWithXGBoost(xgboostUrl, allSpins, predictionsForAnalysis);

        return NextResponse.json({
          success: !!analysis,
          analysis,
        });
      }

      case 'runSimulation': {
        // Run 10,000 spin simulation with A/B testing
        const { SimulationEngine } = await import('@/lib/roulette/adaptive-learner');
        const numSpins = body.numSpins || 10000;
        const results = SimulationEngine.runSimulation(numSpins);
        return NextResponse.json({
          success: true,
          learningOn: results.learningOn,
          learningOff: results.learningOff,
        });
      }

      case 'getAdaptiveMetrics': {
        const engine = await getOrCreateEngine(sessionId);
        const metrics = engine.getAdaptiveLearnerMetrics();
        const adjustment = engine.getLastLearningAdjustment();
        return NextResponse.json({
          success: true,
          metrics,
          lastAdjustment: adjustment,
        });
      }

      // ===== SESSION MANAGEMENT =====
      case 'listSessions': {
        const sessions = await dbService.listSessions();
        return NextResponse.json({ success: true, sessions });
      }

      case 'newSession': {
        // Generate a new session ID and reset the in-memory engine
        const newSid = `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        sharedEngine = null;
        sharedEngineSessionId = null;
        sharedEngineLoaded = false;
        sharedEngineSpinCount = 0;
        // CRITICAL: clear the serialized engine state so the new session doesn't
        // restore the old session's learning/history on reload.
        await dbService.clearEngineState();
        return NextResponse.json({ success: true, sessionId: newSid });
      }

      case 'deleteSession': {
        const targetSid = String(body.sessionId || body.targetSessionId || '');
        if (!targetSid) return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
        const result = await dbService.deleteSession(targetSid);
        // Reset engine if current session was deleted
        sharedEngine = null;
        sharedEngineSessionId = null;
        sharedEngineLoaded = false;
        sharedEngineSpinCount = 0;
        return NextResponse.json({ success: true, ...result });
      }

      case 'exportSession': {
        const targetSid = String(body.sessionId || body.targetSessionId || sessionId);
        if (!targetSid) return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
        const data = await dbService.exportSession(targetSid);
        if (!data) return NextResponse.json({ error: 'Session not found or empty' }, { status: 404 });
        return NextResponse.json({ success: true, ...data });
      }

      case 'importSession': {
        const targetSid = String(body.sessionId || `session-imported-${Date.now()}`);
        const spins = Array.isArray(body.spins) ? body.spins : [];
        if (spins.length === 0) return NextResponse.json({ error: 'No spins to import' }, { status: 400 });
        const imported = await dbService.importSessionData(targetSid, spins);
        // Reset engine so imported spins get replayed
        sharedEngine = null;
        sharedEngineSessionId = null;
        sharedEngineLoaded = false;
        sharedEngineSpinCount = 0;
        return NextResponse.json({ success: true, sessionId: targetSid, spinsImported: imported });
      }

      // ===== SAVED DATE RANGE + DELETE SECRETS =====
      case 'saveDateRange': {
        const label = String(body.label || `Range ${new Date().toLocaleDateString()}`);
        const startDate = String(body.startDate || '');
        const endDate = String(body.endDate || 'now');
        if (!startDate) return NextResponse.json({ error: 'startDate required' }, { status: 400 });
        const range = await dbService.saveDateRange(label, startDate, endDate);
        return NextResponse.json({ success: true, range });
      }

      case 'listSavedRanges': {
        const ranges = await dbService.listSavedRanges();
        return NextResponse.json({ success: true, ranges });
      }

      case 'deleteSavedRange': {
        const rangeId = String(body.rangeId || '');
        if (!rangeId) return NextResponse.json({ error: 'rangeId required' }, { status: 400 });
        await dbService.deleteSavedRange(rangeId);
        return NextResponse.json({ success: true });
      }

      case 'generateDeleteSecret': {
        const label = String(body.label || 'Delete Secret');
        const rangeId = body.rangeId ? String(body.rangeId) : null; // null = delete ALL
        const expiresAt = body.expiresAt ? String(body.expiresAt) : null; // null = never expires
        const secret = await dbService.generateDeleteSecret({ label, rangeId, expiresAt });
        // Build the full API URL
        const host = request.headers.get('host') || 'localhost:3000';
        const proto = request.headers.get('x-forwarded-proto') || 'http';
        const apiUrl = `${proto}://${host}/api/range-delete?secret=${(secret as { secret: string }).secret}`;
        return NextResponse.json({ success: true, secret, apiUrl });
      }

      case 'listDeleteSecrets': {
        const secrets = await dbService.listDeleteSecrets();
        const host = request.headers.get('host') || 'localhost:3000';
        const proto = request.headers.get('x-forwarded-proto') || 'http';
        const withUrls = (secrets as { secret: string }[]).map(s => ({
          ...s,
          apiUrl: `${proto}://${host}/api/range-delete?secret=${s.secret}`,
        }));
        return NextResponse.json({ success: true, secrets: withUrls });
      }

      case 'deleteDeleteSecret': {
        const secretKey = String(body.secret || '');
        if (!secretKey) return NextResponse.json({ error: 'secret required' }, { status: 400 });
        await dbService.deleteDeleteSecret(secretKey);
        return NextResponse.json({ success: true });
      }

      case 'deleteBySavedRange': {
        // Delete using a SAVED range (resolves 'now' to current date/time)
        const rangeId = String(body.rangeId || '');
        if (!rangeId) return NextResponse.json({ error: 'rangeId required' }, { status: 400 });
        const ranges = await dbService.listSavedRanges() as { id: string; startDate: string; endDate: string }[];
        const range = ranges.find(r => r.id === rangeId);
        if (!range) return NextResponse.json({ error: 'Saved range not found' }, { status: 404 });
        const endDate = range.endDate === 'now' ? new Date().toISOString().slice(0, 10) : range.endDate;
        const result = await dbService.deleteDataByDateRange(range.startDate, endDate);
        sharedEngine = null;
        sharedEngineLoaded = false;
        sharedEngineSpinCount = 0;
        sharedEngineSessionId = null;
        engineInitPromise = null;
        await dbService.clearEngineState();
        return NextResponse.json({ success: true, ...result });
      }

      default:
        return NextResponse.json({ error: 'Invalid action.' }, { status: 400 });
    }
  } catch (error) {
    console.error('Roulette API error:', error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    return NextResponse.json({
      error: 'Internal server error.',
      details: errorMessage,
      hint: 'Ensure NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are set in .env, and the Supabase schema has been applied.',
    }, { status: 500 });
  }
}

/** Determine the type of miss */
function determineMissType(
  vr: { confidence: number; predictedDozens: number[]; patternType: string },
  context: { entropy: number; streakStatus: string }
): string {
  if (vr.confidence > 0.7) return 'overconfident';
  if (context.entropy > 1.4) return 'noise';
  if (context.streakStatus === 'hot') return 'streak-break';
  if (vr.predictedDozens.length === 2) return 'wrong-dozen';
  return 'wrong-dozen';
}

/** Compute severity of a miss (0.0 - 1.0) */
function computeMissSeverity(confidence: number): number {
  return Math.min(1.0, confidence * 1.2);
}

export async function GET() {
  let persistentStats = {
    totalSpins: 0, totalPredictions: 0, totalWins: 0, totalMisses: 0,
    globalWinRate: 0, totalPatternsLearned: 0, totalMissPatterns: 0,
    bestSystem: 'combined', recentWinRate: 0,
  };
  try {
    persistentStats = await dbService.getPersistentStats();
  } catch { /* DB may not be accessible */ }

  let xgboostUrl: string | null = null;
  try {
    xgboostUrl = await getXGBoostServerUrl();
  } catch { /* ignore */ }

  let xgboostEnabled = false;
  try {
    xgboostEnabled = await isXGBoostEnabled();
  } catch { /* ignore */ }

  let xgboostStatus = null;
  if (xgboostUrl) {
    try {
      xgboostStatus = await getXGBoostStatus(xgboostUrl);
    } catch { /* ignore */ }
  }

  let dbHealth: { dbAccessible: boolean; totalSpins: number } | null = null;
  try {
    const totalSpins = await dbService.getTotalSpinCount();
    dbHealth = { dbAccessible: true, totalSpins };
  } catch {
    dbHealth = { dbAccessible: false, totalSpins: 0 };
  }

  return NextResponse.json({
    status: 'ok',
    dbHealth,
    persistentStats,
    xgboostEnabled,
    xgboostStatus,
    cacheStatus: getCacheStatus(),
  });
}
