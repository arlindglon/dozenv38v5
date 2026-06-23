'use client';

import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Card, CardContent, CardHeader, CardTitle, CardDescription,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Target, TrendingUp, TrendingDown, RotateCcw, Trash2, Zap,
  BarChart3, Activity, Brain, Shield, ChevronUp, ChevronDown,
  Upload, History, Sparkles, AlertCircle, CheckCircle2, XCircle,
  Minus, Gauge, Crown, Flame, Snowflake, Waves, Eye, Filter,
  Database, ShieldCheck, BookOpen, Lightbulb, Settings, Server,
  RefreshCw, Link2, Wifi, WifiOff, Timer, Trophy,
  Copy, Lock, ExternalLink, Cloud, CloudOff, KeyRound, Clipboard,
  Disc3, Ban, Clock, Layers, Repeat, AlertTriangle, FlaskConical, Scale, Cpu, X,
} from 'lucide-react';
import {
  Dozen, Prediction, SystemPrediction, PatternType,
  getDozen, isRed, isBlack, DOZEN_COLORS, DOZEN_BG_COLORS,
  DOZEN_LABELS, formatPrediction, RED_NUMBERS, BLACK_NUMBERS,
} from '@/lib/roulette/types';
// ===== x4 Survivor X integration (63-model self-learning ensemble) =====
import {
  runEnsemble, updateLearning, captureVotes, loadModels, saveModels, resetLearning, createModels,
  TOTAL_MODELS, MODEL_CATEGORIES,
} from '@/lib/ai-ensemble';
import type { AIModel, EnsembleResult, ModelOutput } from '@/lib/ai-ensemble';
import { analyze as survivorAnalyze } from '@/lib/roulette-analysis';
import type { AnalysisResult as SurvivorAnalysisResult } from '@/lib/roulette-analysis';

// =============================================================================
// Safe JSON helper — never crashes on HTML error pages
// =============================================================================
// When the API returns a 500, Next.js renders an HTML error page (<!DOCTYPE...>).
// Calling res.json() on that throws "Unexpected token '<'". This helper checks
// res.ok first and returns a structured error object instead of crashing.
async function safeJson<T = Record<string, unknown>>(res: Response): Promise<T> {
  if (!res.ok) {
    // API returned an error (possibly HTML) — return a clean error object
    return { error: `Server returned ${res.status}`, success: false } as unknown as T;
  }
  // Response is OK — parse JSON safely
  try {
    return await res.json() as T;
  } catch {
    return { error: 'Invalid JSON response', success: false } as unknown as T;
  }
}

// =============================================================================
// Types
// =============================================================================

interface PreviousResult {
  system1: boolean;
  system2: boolean;
  system3: boolean;
  combined: boolean;
  previousNumber: number;
  hitExcludedNumber?: boolean;
}

interface SystemStats {
  total: number;
  correct: number;
  streak: number;
  bestStreak: number;
}

interface ApiStats {
  system1: SystemStats;
  system2: SystemStats;
  system3: SystemStats;
  combined: SystemStats;
}

interface SpinData {
  number: number;
  dozen: Dozen;
  timestamp: number;
}

interface ApiHistoryEntry {
  uniqueId: number;
  result: string;
  triggerNumber: number;
  totalNumber: number;
  isWin: boolean;
  explanation: string;
  system1Result: string;
  system2Result: string;
  system3Result: string;
  combinedResult: string;
  patternType: PatternType;
  /** Per-system WIN/MISS from backend */
  system1Win?: boolean;
  system2Win?: boolean;
  system3Win?: boolean;
  combinedWin?: boolean;
  /** 6 numbers that were excluded from the bet */
  excludeNumbers?: number[];
  /** Did the actual number hit one of the excluded numbers? */
  hitExcludedNumber?: boolean;
  /** Source of the combined prediction (e.g. 'meta→beem+AdaptiveLearn') */
  combinedSource?: string;
  /** Running score after this spin (+1 for WIN, -1 for MISS) */
  score?: number;
  /** Score delta for this spin (+1 or -1) */
  scoreDelta?: number;
}

/** Session metadata returned by listSessions API */
interface SessionInfo {
  sessionId: string;
  createdAt: string;
  lastActive: string;
  spinCount: number;
  winCount: number;
  lossCount: number;
  firstNumber: number | null;
  lastNumber: number | null;
}

/** A saved date range that can be re-used for delete operations. */
interface SavedRange {
  id: string;
  label: string;
  startDate: string;
  endDate: string; // 'now' = current time at delete
  createdAt: string;
}

/** A delete secret + its full API URL. */
interface DeleteSecretWithUrl {
  secret: string;
  rangeId: string | null;
  label: string;
  createdAt: string;
  expiresAt: string | null;
  uses: number;
  lastUsedAt: string | null;
  apiUrl: string;
}

interface MetaInfo {
  dominantSource: string;
  agreementLevel: number;
  entropyScore: number;
  signalQuality: number;
  bayesianConfidence: number;
  anomalyDetected: boolean;
  metaSelectedSystem: string;
  fusionWeights: Record<string, number>;
}

interface LearningInsights {
  totalPatterns: number;
  totalMissPatterns: number;
  preventionRules: { condition: string; action: string; confidence: number; source: string }[];
  confidenceAdjustment: number;
  dozenBlacklist: number[];
  dozenBoost: number[];
}

interface PersistentStats {
  totalSpins: number;
  totalPredictions: number;
  totalWins: number;
  totalMisses: number;
  globalWinRate: number;
  totalPatternsLearned: number;
  totalMissPatterns: number;
  bestSystem: string;
  recentWinRate: number;
}

// =============================================================================
// Types: Supabase Setup Status (mirrors xgboost-service /api/supabase-status)
// =============================================================================

interface SupabaseStatus {
  /** Whether the xgboost-service was reachable */
  connected?: boolean;
  /** The Supabase project URL configured in env (if any) */
  supabase_url?: string;
  /** Whether NEXT_PUBLIC_SUPABASE_URL + anon key are both set */
  credentials_set?: boolean;
  /** Whether all 5 xgb_* tables exist in the Supabase project */
  tables_exist?: boolean;
  /** List of xgb_* tables that are missing */
  missing_tables?: string[];
  /** Whether SUPABASE_DB_PASSWORD is set in env */
  db_password_set?: boolean;
  /** Which learning DB the service is currently using: 'supabase' | 'sqlite' */
  current_db_type?: 'supabase' | 'sqlite';
  /** Short human-readable hint from the service */
  setup_hint?: string;
  /** Diagnostic message (e.g. on connection failure) */
  message?: string;
}

// AI System entry from the registry (mirrors src/lib/roulette/ai-systems-registry.ts)
interface AISystemEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  active: boolean;
  learnFromOutcome: boolean;
  complexity: 'Core' | 'Advanced' | 'Expert' | 'Research';
}


// =============================================================================

function NumberButton({ num, onClick, disabled }: {
  num: number; onClick: (n: number) => void; disabled?: boolean;
}) {
  const isZero = num === 0;
  const isRedNum = isRed(num);
  const bgClass = isZero
    ? 'bg-green-600 hover:bg-green-700'
    : isRedNum
    ? 'bg-red-600 hover:bg-red-700'
    : 'bg-zinc-800 hover:bg-zinc-900';

  return (
    <motion.button
      whileHover={{ scale: 1.1 }}
      whileTap={{ scale: 0.9 }}
      disabled={disabled}
      onClick={() => onClick(num)}
      className={`${bgClass} text-white font-bold rounded-lg w-9 h-9 sm:w-10 sm:h-10 text-xs sm:text-sm flex items-center justify-center transition-colors disabled:opacity-50 shadow-md`}
    >
      {num}
    </motion.button>
  );
}

// =============================================================================
// Helper: Dozen Badge
// =============================================================================

function DozenBadge({ dozen, size = 'sm' }: { dozen: number; size?: 'sm' | 'lg' }) {
  const colors: Record<number, string> = {
    0: 'bg-gray-500 text-white',
    1: 'bg-emerald-500 text-white',
    2: 'bg-amber-500 text-white',
    3: 'bg-rose-500 text-white',
  };
  const labels: Record<number, string> = { 0: '0', 1: 'D1', 2: 'D2', 3: 'D3' };
  const sizeClass = size === 'lg' ? 'px-3 py-1 text-sm' : 'px-2 py-0.5 text-xs';
  return (
    <span className={`inline-flex items-center justify-center rounded font-bold ${sizeClass} ${colors[dozen] || 'bg-gray-300'}`}>
      {labels[dozen]}
    </span>
  );
}

// =============================================================================
// Helper: Stat Card
// =============================================================================

function StatCard({ label, value, icon: Icon, color }: {
  label: string; value: string | number; icon: React.ElementType; color: string;
}) {
  return (
    <Card className="p-3 shadow-sm">
      <div className="flex items-center justify-between">
        <div className="space-y-0.5">
          <p className="text-[10px] sm:text-xs text-muted-foreground">{label}</p>
          <p className={`text-lg sm:text-2xl font-bold ${color}`}>{value}</p>
        </div>
        <Icon className={`w-4 h-4 sm:w-5 sm:h-5 ${color}`} />
      </div>
    </Card>
  );
}

// =============================================================================
// Helper: AI System Card
// =============================================================================

function AISystemCard({ icon: Icon, title, metric, status, statusColor }: {
  icon: React.ElementType; title: string; metric: string;
  status: string; statusColor: string;
}) {
  return (
    <Card className="p-3 shadow-sm">
      <div className="flex items-start gap-2">
        <Icon className="w-4 h-4 mt-0.5 text-muted-foreground shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold truncate">{title}</p>
          <p className="text-[10px] text-muted-foreground mt-0.5">{metric}</p>
          <Badge className={`text-[10px] mt-1 ${statusColor}`}>{status}</Badge>
        </div>
      </div>
    </Card>
  );
}

// =============================================================================
// Main Page
// =============================================================================

export default function RoulettePage() {
  // ---- State ----
  const [spins, setSpins] = useState<SpinData[]>([]);
  const [history, setHistory] = useState<ApiHistoryEntry[]>([]);
  const [prediction, setPrediction] = useState<SystemPrediction | null>(null);
  const [previousResult, setPreviousResult] = useState<PreviousResult | null>(null);
  const [stats, setStats] = useState<ApiStats>({
    system1: { total: 0, correct: 0, streak: 0, bestStreak: 0 },
    system2: { total: 0, correct: 0, streak: 0, bestStreak: 0 },
    system3: { total: 0, correct: 0, streak: 0, bestStreak: 0 },
    combined: { total: 0, correct: 0, streak: 0, bestStreak: 0 },
  });
  const [totalSpins, setTotalSpins] = useState(0);
  const [winRate, setWinRate] = useState(0);
  const [score, setScore] = useState(0);
  const [dozenDistribution, setDozenDistribution] = useState<Record<number, number>>({ 0: 0, 1: 0, 2: 0, 3: 0 });
  const [recentWinRate, setRecentWinRate] = useState(0);
  const [metaInfo, setMetaInfo] = useState<MetaInfo | null>(null);
  /** 6 numbers to exclude from predicted dozens (least likely to hit) */
  const [excludeNumbers, setExcludeNumbers] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [bulkInput, setBulkInput] = useState('');
  const [resultFlash, setResultFlash] = useState<'win' | 'loss' | null>(null);
  const [lastAddedNumber, setLastAddedNumber] = useState<number | null>(null);
  const [entropyScore, setEntropyScore] = useState(1.585);
  const [signalQuality, setSignalQuality] = useState(0.5);
  const [anomalyDetected, setAnomalyDetected] = useState(false);
  const [oscillationDetected, setOscillationDetected] = useState(false);
  const [chiSquareSignificant, setChiSquareSignificant] = useState(false);
  const [bayesianEvidence, setBayesianEvidence] = useState(0);
  const [metaBestSystem, setMetaBestSystem] = useState('combined');
  // Stable session ID — persists in localStorage so page reloads reuse the same session
  const [sessionId] = useState(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('roulette-session-id');
      if (stored) return stored;
      const newId = `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem('roulette-session-id', newId);
      return newId;
    }
    return `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  });
  const [learningInsights, setLearningInsights] = useState<LearningInsights | null>(null);
  const [persistentStats, setPersistentStats] = useState<PersistentStats | null>(null);
  const [historicalSpinsLoaded, setHistoricalSpinsLoaded] = useState(0);
  const [loadHistoryResult, setLoadHistoryResult] = useState<{ success: boolean; spinsLoaded?: number; error?: string } | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [setupDbResult, setSetupDbResult] = useState<{ success: boolean; message?: string; error?: string; missingTables?: string[]; hint?: string } | null>(null);
  const [loadingSetupDb, setLoadingSetupDb] = useState(false);

  // ---- Supabase Setup Status ----
  // Tracks the state of the xgboost-service's Supabase integration
  // (whether credentials are set, whether xgb_* tables exist, etc.)
  const [supabaseStatus, setSupabaseStatus] = useState<SupabaseStatus | null>(null);
  const [supabaseSetupOpen, setSupabaseSetupOpen] = useState(false);
  const [dbPassword, setDbPassword] = useState('');
  const [creatingTables, setCreatingTables] = useState(false);
  const [supabaseStatusLoading, setSupabaseStatusLoading] = useState(false);
  const [setupMessage, setSetupMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [copyingSql, setCopyingSql] = useState(false);

  // Data Management — date-range delete
  const [deleteStartDate, setDeleteStartDate] = useState('');
  const [deleteEndDate, setDeleteEndDate] = useState('');
  const [deletingData, setDeletingData] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteResult, setDeleteResult] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // ===== SAVED RANGES + DELETE SECRETS =====
  const [savedRanges, setSavedRanges] = useState<SavedRange[]>([]);
  const [deleteSecrets, setDeleteSecrets] = useState<DeleteSecretWithUrl[]>([]);
  const [newRangeLabel, setNewRangeLabel] = useState('');
  const [newRangeStart, setNewRangeStart] = useState('');
  const [newRangeEnd, setNewRangeEnd] = useState('now'); // 'now' = current time at delete
  const [secretLabel, setSecretLabel] = useState('');
  const [secretRangeId, setSecretRangeId] = useState<string>(''); // '' = unlimited (delete ALL)
  const [secretExpiry, setSecretExpiry] = useState(''); // '' = never expires
  const [rangeDeleteMsg, setRangeDeleteMsg] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Load saved ranges + secrets on demand
  const refreshSavedRanges = useCallback(async () => {
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'listSavedRanges' }),
      });
      const data = await safeJson<{ success?: boolean; ranges?: SavedRange[] }>(res);
      if (data.success && data.ranges) setSavedRanges(data.ranges);
    } catch { /* ignore */ }
  }, []);

  const refreshDeleteSecrets = useCallback(async () => {
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'listDeleteSecrets' }),
      });
      const data = await safeJson<{ success?: boolean; secrets?: DeleteSecretWithUrl[] }>(res);
      if (data.success && data.secrets) {
        // Build the API URL client-side using the CURRENT site origin so the
        // displayed URL always matches the actual deployed site (not localhost).
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        const withUrls = data.secrets.map((s) => ({
          ...s,
          apiUrl: `${origin}/api/range-delete?secret=${s.secret}`,
        }));
        setDeleteSecrets(withUrls);
      }
    } catch { /* ignore */ }
  }, []);

  // Save a new date range
  const handleSaveRange = useCallback(async () => {
    if (!newRangeStart) {
      setRangeDeleteMsg({ type: 'error', text: 'শুরুর তারিখ দিন' });
      return;
    }
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'saveDateRange', label: newRangeLabel || `Range ${newRangeStart}`, startDate: newRangeStart, endDate: newRangeEnd || 'now' }),
      });
      const data = await safeJson<{ success?: boolean }>(res);
      if (data.success) {
        setRangeDeleteMsg({ type: 'success', text: 'তারিখ সেভ হয়েছে — এখন যেকোনো সময় Delete বোতামে ক্লিক করলেই এই range এর data মুছবে' });
        setNewRangeLabel(''); setNewRangeStart(''); setNewRangeEnd('now');
        await refreshSavedRanges();
      }
    } catch (err) {
      setRangeDeleteMsg({ type: 'error', text: 'Save error: ' + String(err) });
    }
  }, [newRangeLabel, newRangeStart, newRangeEnd, refreshSavedRanges]);

  // Delete using a saved range (the persistent delete button)
  const handleDeleteBySavedRange = useCallback(async (rangeId: string) => {
    setDeletingData(true);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'deleteBySavedRange', rangeId }),
      });
      const data = await safeJson<{ success?: boolean; spinsDeleted?: number; predictionsDeleted?: number; predictionHistoryDeleted?: number }>(res);
      if (data.success) {
        setRangeDeleteMsg({ type: 'success', text: `✓ মুছে ফেলা হয়েছে — ${data.spinsDeleted || 0} spin, ${data.predictionsDeleted || 0} prediction, ${data.predictionHistoryDeleted || 0} history` });
      } else {
        setRangeDeleteMsg({ type: 'error', text: 'মুছতে সমস্যা হয়েছে' });
      }
    } catch (err) {
      setRangeDeleteMsg({ type: 'error', text: 'Delete error: ' + String(err) });
    } finally {
      setDeletingData(false);
    }
  }, []);

  // Delete a saved range entry
  const handleDeleteSavedRange = useCallback(async (rangeId: string) => {
    try {
      await fetch('/api/roulette', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'deleteSavedRange', rangeId }),
      });
      await refreshSavedRanges();
    } catch { /* ignore */ }
  }, [refreshSavedRanges]);

  // Generate a new delete secret
  const handleGenerateSecret = useCallback(async () => {
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generateDeleteSecret',
          label: secretLabel || 'Delete Secret',
          rangeId: secretRangeId || null, // null = unlimited (delete ALL)
          expiresAt: secretExpiry ? new Date(secretExpiry + 'T23:59:59').toISOString() : null,
        }),
      });
      const data = await safeJson<{ success?: boolean; secret?: { secret: string } }>(res);
      if (data.success) {
        // Build the full API URL client-side using current site origin
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        const apiUrl = data.secret ? `${origin}/api/range-delete?secret=${data.secret.secret}` : '';
        setRangeDeleteMsg({ type: 'success', text: `নতুন secret তৈরি হয়েছে! API URL: ${apiUrl}` });
        setSecretLabel(''); setSecretRangeId(''); setSecretExpiry('');
        await refreshDeleteSecrets();
      }
    } catch (err) {
      setRangeDeleteMsg({ type: 'error', text: 'Secret generate error: ' + String(err) });
    }
  }, [secretLabel, secretRangeId, secretExpiry, refreshDeleteSecrets]);

  // Delete a secret
  const handleDeleteSecret = useCallback(async (secret: string) => {
    try {
      await fetch('/api/roulette', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'deleteDeleteSecret', secret }),
      });
      await refreshDeleteSecrets();
    } catch { /* ignore */ }
  }, [refreshDeleteSecrets]);

  // AI Systems registry (100+ systems)
  const [aiSystems, setAiSystems] = useState<AISystemEntry[] | null>(null);
  const [aiSystemsLoading, setAiSystemsLoading] = useState(false);

  // Auto-train & recovery status
  const [autoTrainStatus, setAutoTrainStatus] = useState<{
    lastPredictionVerified: boolean;
    winsThisVerification: number;
    missesThisVerification: number;
    patternMemorySaved: boolean;
    totalSpinsInEngine: number;
    xgboostAutoTrained: boolean;
    consecutiveMisses: number;
    recoveryMode: boolean;
  } | null>(null);

  // Database health status
  const [dbHealth, setDbHealth] = useState<{
    dbFileExists: boolean;
    dbFileSize: number;
    totalSpinsInDB: number;
    totalPredictions: number;
    totalPatterns: number;
    totalMissPatterns: number;
    status: string;
  } | null>(null);

  // XGBoost Settings State
  const [xgboostServerUrl, setXgboostServerUrl] = useState('');
  const [xgboostEnabled, setXgboostEnabled] = useState(false);
  const [xgboostStatus, setXgboostStatus] = useState<Record<string, unknown> | null>(null);
  const [xgboostTraining, setXgboostTraining] = useState(false);
  const [xgboostTrainResult, setXgboostTrainResult] = useState<{ success: boolean; accuracy?: number; error?: string; trainingSpins?: number } | null>(null);
  const [testingConnection, setTestingConnection] = useState(false);
  const [trainingSpinCount, setTrainingSpinCount] = useState<number>(0); // 0 = ALL spins

  // Auto Play State
  const [isAutoPlaying, setIsAutoPlaying] = useState(false);
  const [autoPlayDelay, setAutoPlayDelay] = useState(1); // seconds
  const [customDelayInput, setCustomDelayInput] = useState(''); // custom delay input
  const [isBulkAutoPlaying, setIsBulkAutoPlaying] = useState(false); // bulk input sequential play
  const [bulkAutoPlayQueue, setBulkAutoPlayQueue] = useState<number[]>([]); // queue of numbers to add
  const [bulkAutoPlayProgress, setBulkAutoPlayProgress] = useState({ current: 0, total: 0 }); // progress tracking
  const [bulkDelay, setBulkDelay] = useState(1); // separate delay for bulk sequential
  const [bulkCustomDelayInput, setBulkCustomDelayInput] = useState(''); // custom delay input for bulk
  const [isBulkRunning, setIsBulkRunning] = useState(false); // Run/Off toggle for bulk sequential

  // AdaptiveLearner & Simulation State
  const [simulationRunning, setSimulationRunning] = useState(false);
  const [simulationResult, setSimulationResult] = useState<{
    learningOn: Record<string, unknown>;
    learningOff: Record<string, unknown>;
  } | null>(null);
  const [adaptiveMetrics, setAdaptiveMetrics] = useState<Record<string, unknown> | null>(null);

  // Feature Tracking State (for AI Features Dashboard)
  const [featureTracking, setFeatureTracking] = useState({
    autoTrainCount: 0,
    learningCount: 0,
    missLearningCount: 0,
    missAvoidCount: 0,
    confidenceCalibrations: 0,
    decayMemoryCount: 0,
    anomalyDetections: 0,
  });

  // ===== x4 Survivor X — 63-model self-learning ensemble =====
  // Auto-fed from dozenv38's prediction history (WIN/MISS outcomes). The user's
  // real spins drive this ensemble automatically — no manual entry needed.
  const [sxModels, setSxModels] = useState<AIModel[]>(() => loadModels());
  const [sxShowModels, setSxShowModels] = useState(false);
  const [sxShowClassical, setSxShowClassical] = useState(false);
  // Track the previous length + votes so the ensemble learns one entry at a time
  const sxPrevVotesRef = useRef<Map<string, ModelOutput>>(new Map());
  const sxPrevLenRef = useRef<number>(0);

  // Derive the WIN/MISS bit sequence from dozenv38's prediction history.
  // history entries are chronological (oldest → newest). isWin=true → WIN(1), else MISS(0).
  const sxBits = useMemo<number[]>(() => {
    return history
      .filter(e => e.result === 'WIN' || e.result === 'MISS')
      .map(e => e.isWin ? 1 : 0);
  }, [history]);

  // Derive display entries — each auto-fed spin (number + WIN/MISS) so the user
  // can SEE exactly which clicks flowed from dozenv38 into the Survivor X ensemble.
  // totalNumber = the number that actually came up (verified the prediction).
  // triggerNumber = the spin that triggered the prediction being verified.
  const sxEntries = useMemo(() => {
    return history
      .filter(e => e.result === 'WIN' || e.result === 'MISS')
      .map(e => ({
        outcome: e.isWin ? 'WIN' as const : 'MISS' as const,
        number: e.triggerNumber ?? e.totalNumber ?? -1,
        triggerNumber: e.triggerNumber ?? -1,
        uniqueId: e.uniqueId,
      }));
  }, [history]);

  // Run the 63-model ensemble on the auto-fed sequence
  const sxEnsemble: EnsembleResult | null = useMemo(() => {
    if (sxBits.length < 2) return null;
    return runEnsemble(sxBits, sxModels);
  }, [sxBits, sxModels]);

  // LEARNING: when a new WIN/MISS outcome arrives from dozenv38's history,
  // evaluate the ensemble's previous prediction and update model weights.
  useEffect(() => {
    if (sxBits.length === 0) return;
    if (sxBits.length === sxPrevLenRef.current + 1) {
      const actual = sxBits[sxBits.length - 1] as 0 | 1;
      setSxModels(prev => updateLearning(prev, sxPrevVotesRef.current, actual));
    }
    sxPrevLenRef.current = sxBits.length;
    if (sxEnsemble) sxPrevVotesRef.current = captureVotes(sxEnsemble.votes);
  }, [sxBits, sxEnsemble]);

  // Persist the 63 models' learning state to localStorage
  useEffect(() => { saveModels(sxModels); }, [sxModels]);

  // Classical analysis (x4 engine) on the same auto-fed sequence
  const sxAnalysis = useMemo<SurvivorAnalysisResult>(() => {
    const raw = history
      .filter(e => e.result === 'WIN' || e.result === 'MISS')
      .map(e => e.isWin ? 'win' : 'miss')
      .join(',');
    return survivorAnalyze(raw);
  }, [history]);

  const sxReset = useCallback(() => {
    setSxModels(resetLearning());
    sxPrevVotesRef.current = new Map();
    sxPrevLenRef.current = 0;
  }, []);

  // ===== INVERT toggle =====
  // When ON, the ensemble's prediction is FLIPPED: BET MISS → BET WIN, BET WIN → BET MISS.
  // This also flips the hit-point scoring so correctness is measured against the inverted call.
  const [sxInvert, setSxInvert] = useState(false);

  // ===== SESSION MANAGER =====
  const [sessionList, setSessionList] = useState<SessionInfo[]>([]);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionFilterStart, setSessionFilterStart] = useState('');
  const [sessionFilterEnd, setSessionFilterEnd] = useState('');
  const [sessionPanelOpen, setSessionPanelOpen] = useState(false);
  const [sessionImportText, setSessionImportText] = useState('');
  const [sessionShowImport, setSessionShowImport] = useState(false);
  const [sessionConfirmDelete, setSessionConfirmDelete] = useState<string | null>(null);
  const [sessionMessage, setSessionMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Load the session list from the backend
  const refreshSessions = useCallback(async () => {
    setSessionLoading(true);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'listSessions' }),
      });
      const data = await safeJson<{ success?: boolean; sessions?: SessionInfo[] }>(res);
      if (data.success && Array.isArray(data.sessions)) {
        setSessionList(data.sessions);
      }
    } catch (err) {
      console.error('Session list error:', err);
    } finally {
      setSessionLoading(false);
    }
  }, []);

  // Start a brand-new session (generates a new session ID, resets engine)
  const startNewSession = useCallback(async () => {
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'newSession', sessionId }),
      });
      const data = await safeJson<{ success?: boolean; sessionId?: string }>(res);
      if (data.success && data.sessionId) {
        // Update the stored session ID so future spins go to the new session
        if (typeof window !== 'undefined') {
          localStorage.setItem('roulette-session-id', data.sessionId);
        }
        // Reload the page to fully reset state with the new session
        window.location.reload();
      }
    } catch (err) {
      setSessionMessage({ type: 'error', text: 'নতুন সেশন তৈরি ব্যর্থ: ' + String(err) });
    }
  }, [sessionId]);

  // Load (switch to) an existing session
  const loadSession = useCallback(async (targetSid: string) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('roulette-session-id', targetSid);
    }
    // Reload the page so the engine replays the loaded session's spins
    window.location.reload();
  }, []);

  // Delete a session
  const deleteSessionById = useCallback(async (targetSid: string) => {
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'deleteSession', sessionId, targetSessionId: targetSid }),
      });
      const data = await safeJson<{ success?: boolean; spinsDeleted?: number }>(res);
      if (data.success) {
        setSessionMessage({ type: 'success', text: `সেশন মুছে ফেলা হয়েছে (${data.spinsDeleted || 0} spins)` });
        setSessionConfirmDelete(null);
        await refreshSessions();
        // If we deleted the current session, start fresh
        if (targetSid === sessionId) {
          startNewSession();
        }
      } else {
        setSessionMessage({ type: 'error', text: 'মুছতে সমস্যা হয়েছে' });
      }
    } catch (err) {
      setSessionMessage({ type: 'error', text: 'Delete error: ' + String(err) });
    }
  }, [sessionId, refreshSessions, startNewSession]);

  // Download a session as JSON file
  const downloadSession = useCallback(async (targetSid: string) => {
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'exportSession', sessionId, targetSessionId: targetSid }),
      });
      const data = await safeJson<{ success?: boolean; spins?: unknown[] }>(res);
      if (data.success && data.spins) {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `session-${targetSid}-${Date.now()}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        setSessionMessage({ type: 'success', text: 'সেশন ডাউনলোড হয়েছে' });
      } else {
        setSessionMessage({ type: 'error', text: 'ডাউনলোড ব্যর্থ' });
      }
    } catch (err) {
      setSessionMessage({ type: 'error', text: 'Download error: ' + String(err) });
    }
  }, [sessionId]);

  // Import a session from JSON text
  const importSession = useCallback(async () => {
    try {
      const parsed = JSON.parse(sessionImportText);
      const spins = Array.isArray(parsed.spins) ? parsed.spins : [];
      if (spins.length === 0) {
        setSessionMessage({ type: 'error', text: 'ফাইলে কোনো স্পিন নেই' });
        return;
      }
      const importSid = parsed.sessionId || `session-imported-${Date.now()}`;
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'importSession', sessionId: importSid, spins }),
      });
      const data = await safeJson<{ success?: boolean; spinsImported?: number }>(res);
      if (data.success) {
        setSessionMessage({ type: 'success', text: `${data.spinsImported || 0} স্পিন ইমপোর্ট হয়েছে` });
        setSessionImportText('');
        setSessionShowImport(false);
        await refreshSessions();
      } else {
        setSessionMessage({ type: 'error', text: 'ইমপোর্ট ব্যর্থ' });
      }
    } catch (err) {
      setSessionMessage({ type: 'error', text: 'Invalid JSON: ' + String(err) });
    }
  }, [sessionImportText, refreshSessions]);

  // Handle file upload for import
  const handleImportFile = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      setSessionImportText(String(ev.target?.result || ''));
    };
    reader.readAsText(file);
  }, []);

  // Filtered session list by date range
  const filteredSessions = useMemo(() => {
    if (!sessionFilterStart && !sessionFilterEnd) return sessionList;
    const start = sessionFilterStart ? new Date(sessionFilterStart + 'T00:00:00') : null;
    const end = sessionFilterEnd ? new Date(sessionFilterEnd + 'T23:59:59') : null;
    return sessionList.filter((s) => {
      const d = s.lastActive;
      if (start && d < start) return false;
      if (end && d > end) return false;
      return true;
    });
  }, [sessionList, sessionFilterStart, sessionFilterEnd]);

  // ---- Shared state update helper ----
  // Extracted from apiCall() so loadHistory() and mount getState can reuse the same logic
  const applyApiState = useCallback((data: Record<string, unknown>) => {
    if (data.spins) {
      setSpins(data.spins.map((s: SpinData) => ({
        number: s.number ?? s,
        dozen: getDozen(s.number ?? s),
        timestamp: s.timestamp ?? Date.now(),
      })));
    }
    if (data.totalSpins !== undefined) setTotalSpins(data.totalSpins as number);
    if (data.prediction) setPrediction(data.prediction as SystemPrediction);
    if (data.history) setHistory(data.history as ApiHistoryEntry[]);
    if (data.dozenDistribution) setDozenDistribution(data.dozenDistribution as Record<number, number>);
    if (data.recentWinRate !== undefined) setRecentWinRate(data.recentWinRate as number);
    if (data.metaInfo) setMetaInfo(data.metaInfo as MetaInfo);
    // Exclude numbers — 6 numbers to remove from predicted dozens
    if (data.excludeNumbers) setExcludeNumbers(data.excludeNumbers as number[]);
    else if (data.prediction) setExcludeNumbers([]);
    else setExcludeNumbers([]);

    // Stats
    if (data.stats) {
      const s = data.stats as Record<string, unknown>;
      if (s.totalSpins !== undefined) setTotalSpins(s.totalSpins as number);
      if (s.winRate !== undefined) setWinRate(s.winRate as number);
      if (s.score !== undefined) setScore(s.score as number);
      if (s.entropy) {
        const ent = s.entropy as Record<string, unknown>;
        setEntropyScore((ent.recentEntropy as number) ?? 1.585);
        setSignalQuality(1 - ((ent.recentEntropy as number) ?? 1.585) / 1.585);
      }
      if (s.anomaly) {
        setAnomalyDetected((s.anomaly as Record<string, unknown>).isAnomaly as boolean ?? false);
      }
      if (s.oscillation) {
        setOscillationDetected((s.oscillation as Record<string, unknown>).detected as boolean ?? false);
      }
      if (s.chiSquare) {
        setChiSquareSignificant((s.chiSquare as Record<string, unknown>).isSignificant as boolean ?? false);
      }
      if (s.bayesian) {
        setBayesianEvidence((s.bayesian as Record<string, unknown>).evidenceCount as number ?? 0);
      }
      if (s.metaLearner) {
        setMetaBestSystem((s.metaLearner as Record<string, unknown>).bestSubsystem as string ?? 'combined');
      }
    }

    // Learning insights
    if (data.learningInsights) {
      setLearningInsights(data.learningInsights as LearningInsights);
    }

    // Persistent stats
    if (data.persistentStats) {
      setPersistentStats(data.persistentStats as PersistentStats);
    }

    // Historical spins loaded (cross-session learning)
    if (data.historicalSpinsLoaded !== undefined) {
      setHistoricalSpinsLoaded(data.historicalSpinsLoaded as number);
    }

    // Auto-train status
    if (data.autoTrainStatus) {
      setAutoTrainStatus(data.autoTrainStatus as typeof autoTrainStatus);
    }

    // Previous result — use P1 dozens (the prediction that was evaluated), NOT P2
    // IMPORTANT: If hitExcludedNumber is true, ALL per-system results are false (bet MISS)
    if (data.previousResult) {
      const pr = data.previousResult as Record<string, unknown>;
      const hitExcluded = (pr.hitExcludedNumber as boolean) ?? false;
      const p1Dozens = data.prevPredictionDozens
        ? {
            s1: (data.prevPredictionDozens as Record<string, number[]>).system1 ?? [],
            s2: (data.prevPredictionDozens as Record<string, number[]>).system2 ?? [],
            s3: (data.prevPredictionDozens as Record<string, number[]>).system3 ?? [],
            combined: (data.prevPredictionDozens as Record<string, number[]>).combined ?? [],
          }
        : data.prediction
          ? {
              s1: (data.prediction as SystemPrediction).system1?.dozens ?? [],
              s2: (data.prediction as SystemPrediction).system2?.dozens ?? [],
              s3: (data.prediction as SystemPrediction).system3?.dozens ?? [],
              combined: (data.prediction as SystemPrediction).combined?.dozens ?? [],
            }
          : { s1: [] as number[], s2: [] as number[], s3: [] as number[], combined: [] as number[] };
      const prevDozen = getDozen((pr.previousNumber as number) ?? 0);
      setPreviousResult({
        // If the number hit an excluded number, ALL systems are MISS (bet lost)
        system1: hitExcluded ? false : p1Dozens.s1.includes(prevDozen),
        system2: hitExcluded ? false : p1Dozens.s2.includes(prevDozen),
        system3: hitExcluded ? false : p1Dozens.s3.includes(prevDozen),
        combined: hitExcluded ? false : p1Dozens.combined.includes(prevDozen),
        previousNumber: (pr.previousNumber as number) ?? 0,
        hitExcludedNumber: hitExcluded,
      });

      // Use the backend's betIsWin (which accounts for excluded numbers)
      if (pr.isWin) {
        setResultFlash('win');
        setTimeout(() => setResultFlash(null), 1500);
      } else {
        setResultFlash('loss');
        setTimeout(() => setResultFlash(null), 1500);
      }
    }

    // Compute per-system stats from history
    if (data.history && Array.isArray(data.history) && data.history.length > 0) {
      const h = data.history as ApiHistoryEntry[];
      const computeSys = (getWin: (e: ApiHistoryEntry) => boolean | undefined): SystemStats => {
        const evaluated = h.filter(e => e.result === 'WIN' || e.result === 'MISS');
        const total = evaluated.length;
        const correct = evaluated.filter(e => {
          const sysWin = getWin(e);
          return sysWin !== undefined ? sysWin : e.isWin;
        }).length;
        let bestStreak = 0;
        let current = 0;
        for (const e of [...evaluated].reverse()) {
          const sysWin = getWin(e);
          const won = sysWin !== undefined ? sysWin : e.isWin;
          if (won) { current++; bestStreak = Math.max(bestStreak, current); }
          else { current = 0; }
        }
        const streak = current;
        return { total, correct, streak, bestStreak };
      };
      setStats({
        system1: computeSys(e => e.system1Win),
        system2: computeSys(e => e.system2Win),
        system3: computeSys(e => e.system3Win),
        combined: computeSys(e => e.combinedWin),
      });
      const wins = h.filter(e => e.isWin).length;
      const total = h.filter(e => e.result === 'WIN' || e.result === 'MISS').length;
      setWinRate(total > 0 ? wins / total : 0);
    }
  }, []);

  // ---- Supabase Setup Actions ----
  // NOTE: These must be declared BEFORE the mount useEffect below,
  // otherwise JavaScript's Temporal Dead Zone throws
  // "Cannot access 'fetchSupabaseStatus' before initialization".
  //
  // Fetches the current Supabase integration status from the xgboost-service
  // (via our /api/setup-supabase proxy). Called on mount and via the refresh button.
  const fetchSupabaseStatus = useCallback(async () => {
    setSupabaseStatusLoading(true);
    try {
      const resp = await fetch('/api/setup-supabase', { cache: 'no-store' });
      const data = (await safeJson(resp)) as SupabaseStatus;
      setSupabaseStatus(data);
      // Auto-expand the panel when tables are missing OR credentials aren't set
      // so the user immediately sees what to do. Collapse otherwise.
      const needsAttention =
        !data.connected ||
        (data.credentials_set && data.tables_exist === false) ||
        (data.credentials_set && (data.missing_tables?.length ?? 0) > 0);
      setSupabaseSetupOpen(prev => prev || needsAttention);
    } catch (e) {
      setSupabaseStatus({
        connected: false,
        message: `Failed to fetch status: ${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      setSupabaseStatusLoading(false);
    }
  }, []);

  // Trigger the xgboost-service /api/setup-tables endpoint which connects to
  // Supabase Postgres via psycopg2 and runs supabase-schema.sql.
  const handleCreateSupabaseTables = useCallback(async () => {
    if (!dbPassword.trim()) {
      setSetupMessage({ type: 'error', text: 'Please enter your Supabase DB password' });
      return;
    }
    setCreatingTables(true);
    setSetupMessage(null);
    try {
      const resp = await fetch('/api/setup-supabase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dbPassword }),
      });
      const data = (await safeJson(resp)) as {
        success?: boolean;
        message?: string;
        tables_created?: string[];
        host?: string;
      };
      if (data.success) {
        const count = data.tables_created?.length ?? 0;
        setSetupMessage({
          type: 'success',
          text: `✓ Tables created successfully! (${count} tables on ${data.host ?? 'Supabase'})`,
        });
        setDbPassword('');
        // Refresh the status — service should now report tables_exist: true
        setTimeout(() => fetchSupabaseStatus(), 800);
      } else {
        setSetupMessage({
          type: 'error',
          text: `✗ ${data.message || 'Failed to create tables'}`,
        });
      }
    } catch (e) {
      setSetupMessage({
        type: 'error',
        text: `✗ ${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      setCreatingTables(false);
    }
  }, [dbPassword, fetchSupabaseStatus]);

  // Copies the contents of supabase-schema.sql to the clipboard so the user
  // can paste it into the Supabase SQL Editor manually.
  const handleCopySqlToClipboard = useCallback(async () => {
    setCopyingSql(true);
    try {
      const resp = await fetch('/api/supabase-sql');
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const sql = await resp.text();
      // navigator.clipboard may be undefined in non-secure contexts
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(sql);
      } else {
        // Fallback: execCommand copy via a hidden textarea
        const ta = document.createElement('textarea');
        ta.value = sql;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setSetupMessage({
        type: 'info',
        text: '✓ SQL copied to clipboard. Paste it in Supabase Dashboard → SQL Editor → New Query → Run',
      });
    } catch (e) {
      setSetupMessage({
        type: 'error',
        text: `✗ Failed to copy: ${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      setCopyingSql(false);
    }
  }, []);

  // Load settings, DB health, and engine state on mount
  useEffect(() => {
    const loadSettings = async () => {
      try {
        const res = await fetch('/api/roulette', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'getSettings' }),
        });
        const data = await safeJson(res);
        if (data.success && data.settings) {
          setXgboostServerUrl(data.settings.xgboostServerUrl || '');
          setXgboostEnabled(data.settings.xgboostEnabled || false);
          if (data.xgboostStatus) setXgboostStatus(data.xgboostStatus);
        }
      } catch (err) {
        console.error('Failed to load settings:', err);
      }
    };

    const checkDbHealth = async () => {
      try {
        const res = await fetch('/api/roulette', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'verifyDatabase' }),
        });
        const data = await safeJson(res);
        if (data.success && data.health) {
          setDbHealth(data.health);
        }
      } catch (err) {
        console.error('DB health check failed:', err);
      }
    };

    // BUG FIX: Load engine state on mount so UI isn't empty after page refresh.
    const loadEngineState = async () => {
      try {
        const res = await fetch('/api/roulette', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'getState', sessionId }),
        });
        const data = await safeJson(res);
        if (data.spins || data.totalSpins > 0) {
          applyApiState(data);
        }
      } catch (err) {
        console.error('Failed to load engine state on mount:', err);
      }
    };

    loadSettings();
    checkDbHealth();
    loadEngineState();
    // Also fetch Supabase integration status from the xgboost-service
    fetchSupabaseStatus();
    // Auto-load saved ranges + delete secrets so they persist across refresh
    refreshSavedRanges();
    refreshDeleteSecrets();
  }, [sessionId, applyApiState, fetchSupabaseStatus, refreshSavedRanges, refreshDeleteSecrets]);

  // ---- API Call ----
  const apiCall = useCallback(async (body: Record<string, unknown>) => {
    setLoading(true);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, sessionId }),
      });
      const data = await safeJson(res);
      if (data.success || data.spins) {
        // Update all state using shared helper
        applyApiState(data);
      }
      return data;
    } catch (err) {
      console.error('API error:', err);
      return null;
    } finally {
      setLoading(false);
    }
  }, [sessionId, applyApiState]);

  // ---- Actions ----
  const addSpin = useCallback((num: number) => {
    setLastAddedNumber(num);
    apiCall({ action: 'addSpin', number: num });
  }, [apiCall]);

  const addBulkSpins = useCallback(() => {
    const nums = bulkInput.split(/[\n,\s]+/).map(s => parseInt(s.trim())).filter(n => !isNaN(n) && n >= 0 && n <= 36);
    if (nums.length === 0) return;
    // Start sequential auto-play with these numbers
    setBulkAutoPlayQueue(nums);
    setBulkAutoPlayProgress({ current: 0, total: nums.length });
    setIsBulkAutoPlaying(true);
    setIsBulkRunning(true);
  }, [bulkInput]);

  const undo = useCallback(() => {
    apiCall({ action: 'undo' }).then(() => setPreviousResult(null));
  }, [apiCall]);

  const stopBulkAutoPlay = useCallback(() => {
    setIsBulkAutoPlaying(false);
    setIsBulkRunning(false);
    setBulkAutoPlayQueue([]);
    setBulkAutoPlayProgress({ current: 0, total: 0 });
  }, []);

  const clearAll = useCallback(() => {
    // Stop auto play if running
    autoPlayActiveRef.current = false;
    setIsAutoPlaying(false);
    // Stop bulk auto play if running
    stopBulkAutoPlay();
    apiCall({ action: 'clear' }).then(() => {
      setSpins([]); setHistory([]); setPrediction(null);
      setPreviousResult(null); setTotalSpins(0); setWinRate(0);
      setScore(0); setLastAddedNumber(null); setMetaInfo(null); setExcludeNumbers([]);
      setDozenDistribution({ 0: 0, 1: 0, 2: 0, 3: 0 });
      setRecentWinRate(0); setEntropyScore(1.585);
      setSignalQuality(0.5); setAnomalyDetected(false);
      setOscillationDetected(false); setChiSquareSignificant(false);
      setBayesianEvidence(0); setMetaBestSystem('combined');
      setLearningInsights(null);
      setStats({
        system1: { total: 0, correct: 0, streak: 0, bestStreak: 0 },
        system2: { total: 0, correct: 0, streak: 0, bestStreak: 0 },
        system3: { total: 0, correct: 0, streak: 0, bestStreak: 0 },
        combined: { total: 0, correct: 0, streak: 0, bestStreak: 0 },
      });
    });
  }, [apiCall]);

  // ---- XGBoost Settings Actions ----
  const testConnection = useCallback(async () => {
    setTestingConnection(true);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'testXGBoostConnection', serverUrl: xgboostServerUrl }),
      });
      const data = await safeJson(res);
      setXgboostStatus(data.status || null);
    } catch {
      setXgboostStatus(null);
    } finally {
      setTestingConnection(false);
    }
  }, [xgboostServerUrl]);

  const saveSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'saveSettings', xgboostServerUrl, xgboostEnabled }),
      });
      const data = await safeJson(res);
      if (data.connectionStatus) setXgboostStatus(data.connectionStatus);
    } catch (err) {
      console.error('Save settings error:', err);
    }
  }, [xgboostServerUrl, xgboostEnabled]);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    setLoadHistoryResult(null);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'loadHistory', sessionId }),
      });
      const data = await safeJson(res);
      if (data.success) {
        // BUG FIX: Apply ALL state updates from the API response, not just spinsLoaded/persistentStats
        // This was the primary cause of "history shows differently after refresh"
        applyApiState(data);
        setLoadHistoryResult({ success: true, spinsLoaded: data.spinsLoaded ?? data.historicalSpinsLoaded ?? 0 });
      } else {
        setLoadHistoryResult({ success: false, error: data.error || 'Failed to load history' });
      }
    } catch (err) {
      setLoadHistoryResult({ success: false, error: String(err) });
    } finally {
      setLoadingHistory(false);
    }
  }, [sessionId, applyApiState]);

  // ===== Data Management: delete spins between two dates (inclusive) =====
  // NEVER runs on refresh — only triggered explicitly by the user clicking
  // the "Delete Data" button in the Settings tab. Reloads engine state after.
  const handleDeleteDataByDateRange = useCallback(async () => {
    if (!deleteStartDate || !deleteEndDate) {
      setDeleteResult({ type: 'error', text: 'অনুগ্রহ করে শুরু ও শেষ তারিখ দুটোই দিন' });
      return;
    }
    if (deleteStartDate > deleteEndDate) {
      setDeleteResult({ type: 'error', text: 'শুরুর তারিখ শেষের তারিখের চেয়ে আগে হতে হবে' });
      return;
    }
    setDeletingData(true);
    setDeleteConfirmOpen(false);
    setDeleteResult(null);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'deleteDataByDateRange',
          sessionId,
          startDate: deleteStartDate,
          endDate: deleteEndDate,
        }),
      });
      const data = await safeJson(res);
      if (data.success) {
        const d = data.deleted || {};
        setDeleteResult({
          type: 'success',
          text: `✓ সফল! ${deleteStartDate} থেকে ${deleteEndDate} পর্যন্ত — ${d.spinsDeleted || 0} spin, ${d.predictionsDeleted || 0} prediction, ${d.predictionHistoryDeleted || 0} history, ${d.patternMemoryDeleted || 0} pattern, ${d.missPatternDeleted || 0} miss মুছে ফেলা হয়েছে।`,
        });
        // Apply refreshed engine state so the UI matches the reduced dataset
        if (data.stats) applyApiState(data);
        else loadHistory();
      } else {
        setDeleteResult({ type: 'error', text: `✗ ${data.error || 'মুছতে সমস্যা হয়েছে'}` });
      }
    } catch (err) {
      setDeleteResult({ type: 'error', text: `✗ ${String(err)}` });
    } finally {
      setDeletingData(false);
    }
  }, [deleteStartDate, deleteEndDate, sessionId, applyApiState, loadHistory]);

  // ===== Load the 100+ AI systems registry =====
  const loadAISystems = useCallback(async () => {
    setAiSystemsLoading(true);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'getAISystems', sessionId }),
      });
      const data = await safeJson(res);
      if (data.success && Array.isArray(data.systems)) {
        setAiSystems(data.systems as AISystemEntry[]);
      }
    } catch {
      /* non-critical */
    } finally {
      setAiSystemsLoading(false);
    }
  }, [sessionId]);

  const setupDatabase = useCallback(async () => {
    setLoadingSetupDb(true);
    setSetupDbResult(null);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'setupDatabase' }),
      });
      const data = await safeJson(res);
      setSetupDbResult({
        success: data.success,
        message: data.message,
        error: data.error,
        missingTables: data.missingTables,
        hint: data.hint,
      });
      // If setup was successful, auto-reload history
      if (data.success && data.createdTables) {
        setTimeout(() => loadHistory(), 500);
      }
    } catch (err) {
      setSetupDbResult({ success: false, error: String(err) });
    } finally {
      setLoadingSetupDb(false);
    }
  }, [loadHistory]);

  const runSimulation = useCallback(async (numSpins: number = 10000) => {
    setSimulationRunning(true);
    setSimulationResult(null);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'runSimulation', numSpins }),
      });
      const data = await safeJson(res);
      if (data.success) {
        setSimulationResult({ learningOn: data.learningOn, learningOff: data.learningOff });
      }
    } catch (err) {
      console.error('Simulation error:', err);
    } finally {
      setSimulationRunning(false);
    }
  }, []);

  const fetchAdaptiveMetrics = useCallback(async () => {
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'getAdaptiveMetrics', sessionId }),
      });
      const data = await safeJson(res);
      if (data.success) {
        setAdaptiveMetrics(data.metrics);
      }
    } catch (err) {
      console.error('Adaptive metrics error:', err);
    }
  }, [sessionId]);

  const trainXGBoost = useCallback(async () => {
    setXgboostTraining(true);
    setXgboostTrainResult(null);
    try {
      const res = await fetch('/api/roulette', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'trainXGBoost', trainingSpins: trainingSpinCount }),
      });
      const data = await safeJson(res);
      setXgboostTrainResult(data);
      // Refresh status after training
      if (data.success) {
        const statusRes = await fetch('/api/roulette', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'testXGBoostConnection' }),
        });
        const statusData = await statusRes.json();
        if (statusData.status) setXgboostStatus(statusData.status);
      }
    } catch (err) {
      setXgboostTrainResult({ success: false, error: String(err) });
    } finally {
      setXgboostTraining(false);
    }
  }, [trainingSpinCount]);

  // ---- Auto Play (Sequential — one at a time, wait for each to complete) ----
  const autoPlayActiveRef = useRef(false);
  const autoPlayDelayRef = useRef(autoPlayDelay);
  autoPlayDelayRef.current = autoPlayDelay;
  // Counter to trigger re-renders for the auto-play loop
  const [autoPlayTick, setAutoPlayTick] = useState(0);

  const toggleAutoPlay = useCallback(() => {
    if (isAutoPlaying) {
      autoPlayActiveRef.current = false;
      setIsAutoPlaying(false);
    } else {
      autoPlayActiveRef.current = true;
      setIsAutoPlaying(true);
      setAutoPlayTick(1); // kick-start the loop
    }
  }, [isAutoPlaying]);

  // Sequential auto-play loop: fires one spin, waits for API to return, then schedules next
  useEffect(() => {
    if (!isAutoPlaying || !autoPlayActiveRef.current) return;

    const timeout = setTimeout(() => {
      if (!autoPlayActiveRef.current) return;
      const randomNum = Math.floor(Math.random() * 37);
      // Sequential: wait for apiCall to resolve before scheduling next
      apiCall({ action: 'addSpin', number: randomNum }).finally(() => {
        // Schedule next only if auto-play is still active
        if (autoPlayActiveRef.current) {
          setAutoPlayTick(prev => prev + 1); // trigger re-render to schedule next
        }
      });
    }, autoPlayDelay * 1000);

    return () => clearTimeout(timeout);
  }, [isAutoPlaying, autoPlayDelay, autoPlayTick, apiCall]);

  // ---- Bulk Auto Play Sequential ----
  useEffect(() => {
    if (!isBulkAutoPlaying || !isBulkRunning || bulkAutoPlayQueue.length === 0) return;

    const timeout = setTimeout(() => {
      const nextNum = bulkAutoPlayQueue[0];
      apiCall({ action: 'addSpin', number: nextNum }).finally(() => {
        setBulkAutoPlayQueue(prev => prev.slice(1));
        setBulkAutoPlayProgress(prev => ({ ...prev, current: prev.current + 1 }));
      });
    }, bulkDelay * 1000);

    return () => clearTimeout(timeout);
  }, [isBulkAutoPlaying, isBulkRunning, bulkAutoPlayQueue, bulkDelay, apiCall]);

  // Stop bulk auto-play when queue is empty
  useEffect(() => {
    if (isBulkAutoPlaying && bulkAutoPlayQueue.length === 0) {
      setIsBulkAutoPlaying(false);
      setIsBulkRunning(false);
      setBulkInput(''); // Clear bulk input after all spins are added
    }
  }, [isBulkAutoPlaying, bulkAutoPlayQueue]);

  // ---- Feature Tracking ----
  // Update feature tracking when stats change
  useEffect(() => {
    if (totalSpins > 0) {
      setFeatureTracking(prev => ({
        autoTrainCount: totalSpins, // Auto-trains on every spin
        learningCount: totalSpins, // All 22 systems learn from each spin
        missLearningCount: stats.combined.total - stats.combined.correct, // Tracks misses
        missAvoidCount: learningInsights?.preventionRules.length ?? prev.missAvoidCount,
        confidenceCalibrations: totalSpins >= 5 ? totalSpins : prev.confidenceCalibrations,
        decayMemoryCount: totalSpins, // Decay runs on every spin
        anomalyDetections: anomalyDetected ? prev.anomalyDetections + 1 : prev.anomalyDetections,
      }));
    }
  }, [totalSpins, anomalyDetected, stats.combined.total, stats.combined.correct, learningInsights?.preventionRules.length]);

  // ---- Computed Values ----
  const winRatePercent = useMemo(() => (winRate * 100).toFixed(1), [winRate]);
  const aiScore = useMemo(() => score, [score]);
  const bestStreak = useMemo(() => Math.max(stats.combined.bestStreak, stats.system1.bestStreak, stats.system2.bestStreak, stats.system3.bestStreak), [stats]);
  const combinedConfidence = prediction?.combined?.confidence ?? 0;

  const dozenColor = (d: number) =>
    d === 1 ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
    : d === 2 ? 'bg-amber-100 text-amber-800 border border-amber-300'
    : d === 3 ? 'bg-rose-100 text-rose-800 border border-rose-300'
    : 'bg-gray-100 text-gray-800 border border-gray-300';

  const dozenColorSolid = (d: number) =>
    d === 1 ? 'bg-emerald-500'
    : d === 2 ? 'bg-amber-500'
    : d === 3 ? 'bg-rose-500'
    : 'bg-gray-500';

  const dozenLabel = (d: number) => DOZEN_LABELS[d] || `Dozen ${d}`;

  const dozenShortLabel = (d: number) =>
    d === 1 ? '1st (1-12)'
    : d === 2 ? '2nd (13-24)'
    : d === 3 ? '3rd (25-36)'
    : 'Zero';

  const patternTypeLabel = (pt: PatternType): string => {
    const map: Record<string, string> = {
      beem: 'BEEM', new: 'Two-Dozen', i: 'Same-Dozen', j: 'Deep4',
      k: 'Markov', ll: 'Pattern L', m: 'Pattern M', n: 'Pattern N',
      o: 'Pattern O', p: 'Pattern P', q: 'Pattern Q', r: 'Pattern R',
      s: 'Pattern S', wait: 'Waiting', 'hot-streak': 'Hot Streak',
      'cold-streak': 'Cold Streak', 'ai-learned': 'AI Learned',
      'gap-last': 'Gap (Last)', 'gap-secondary': 'Gap (Secondary)',
      'recurring-override': 'Recurring', 'critical-recovery': 'Recovery',
      'critical-gap': 'Critical Gap', bayesian: 'Bayesian',
      'entropy-filtered': 'Entropy', 'meta-selected': 'Meta',
      oscillation: 'Oscillation', 'chi-squared': 'Chi-Square',
      'ensemble-fusion': 'Fusion',
    };
    return map[pt] || pt;
  };

  const totalDozenSpins = useMemo(() => {
    return (dozenDistribution[1] || 0) + (dozenDistribution[2] || 0) + (dozenDistribution[3] || 0);
  }, [dozenDistribution]);

  // ---- Render ----
  return (
    <div className="min-h-screen flex flex-col bg-gradient-to-br from-slate-50 via-white to-slate-100 text-gray-900">
      {/* Flash Overlay */}
      <AnimatePresence>
        {resultFlash && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.15 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 1.5 }}
            className={`fixed inset-0 z-40 pointer-events-none ${resultFlash === 'win' ? 'bg-green-500' : 'bg-red-500'}`}
          />
        )}
      </AnimatePresence>

      {/* ===================== HEADER ===================== */}
      <header className="border-b backdrop-blur-xl sticky top-0 z-50 bg-white/80 border-gray-200">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center shadow-lg bg-gradient-to-br from-emerald-500 to-amber-500">
              <Crown className="w-6 h-6 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-bold bg-gradient-to-r from-emerald-600 to-amber-600 bg-clip-text text-transparent">
                Roulette AI Predictor v6.0
              </h1>
              <p className="text-[11px] text-gray-500 hidden sm:block">
                Auto-Train • 22 AI + AdaptiveLearner • Miss Avoid • Exploration
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Badge className="text-xs bg-emerald-100 text-emerald-700 border border-emerald-200">
              <Zap className="w-3 h-3 mr-1" />AI Active
            </Badge>
            <Badge className="text-xs bg-amber-100 text-amber-700 border border-amber-200">
              <Brain className="w-3 h-3 mr-1" />22 Systems
            </Badge>
            <Badge className={`text-xs border ${dbHealth?.status === 'healthy' ? 'bg-green-100 text-green-700 border-green-200' : 'bg-red-100 text-red-700 border-red-200'}`}>
              <Database className="w-3 h-3 mr-1" />{dbHealth ? `DB: ${dbHealth.totalSpinsInDB} spins` : 'DB: Checking...'}
            </Badge>
            <Badge className="text-xs bg-orange-100 text-orange-700 border border-orange-200">
              <Zap className="w-3 h-3 mr-1" />XGBoost
            </Badge>
            {/* Session Manager — opens the session panel */}
            <button
              onClick={() => { setSessionPanelOpen(o => !o); if (!sessionPanelOpen) refreshSessions(); }}
              className={`text-xs border rounded-md px-2 py-1 flex items-center gap-1 transition-colors ${sessionPanelOpen ? 'bg-blue-600 text-white border-blue-700' : 'bg-blue-100 text-blue-700 border-blue-200 hover:bg-blue-200'}`}
            >
              <Database className="w-3 h-3" />Sessions
            </button>
            {autoTrainStatus?.recoveryMode && (
              <Badge className="text-xs bg-red-100 text-red-700 border border-red-200 animate-pulse">
                <AlertCircle className="w-3 h-3 mr-1" />RECOVERY ({autoTrainStatus.consecutiveMisses} misses)
              </Badge>
            )}
            {historicalSpinsLoaded > 0 && (
              <Badge className="text-xs bg-teal-100 text-teal-700 border border-teal-200">
                <Link2 className="w-3 h-3 mr-1" />{historicalSpinsLoaded} from history
              </Badge>
            )}
          </div>
        </div>
      </header>

      {/* ===================== MAIN ===================== */}
      <main className="flex-1 max-w-6xl mx-auto w-full px-4 py-4 space-y-4">

        {/* ===== SESSION MANAGER (top, toggled from header "Sessions" badge) ===== */}
        {sessionPanelOpen && (
          <Card className="border-blue-200 shadow-sm">
            <CardHeader className="pb-2 pt-4 px-4">
              <CardTitle className="text-sm flex items-center gap-2">
                <Database className="w-4 h-4 text-blue-500" />
                Session Manager
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto h-7 text-xs"
                  onClick={() => setSessionPanelOpen(false)}
                >
                  <X className="w-3.5 h-3.5 mr-1" /> Close
                </Button>
              </CardTitle>
              <CardDescription className="text-xs">
                নতুন সেশন তৈরি করুন, পুরোনো সেশন লোড/ডাউনলোড/মুছুন, তারিখ অনুযায়ী ফিল্টার করুন।
              </CardDescription>
            </CardHeader>
            <CardContent className="px-4 pb-4 space-y-3">
              {/* Action buttons row */}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={startNewSession} className="bg-blue-600 hover:bg-blue-700 text-white">
                  <Sparkles className="w-3.5 h-3.5 mr-1.5" /> New Session
                </Button>
                <Button variant="outline" size="sm" onClick={() => { refreshSessions(); }}>
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
                </Button>
                <Button variant="outline" size="sm" onClick={() => setSessionShowImport(s => !s)}>
                  <Upload className="w-3.5 h-3.5 mr-1.5" /> {sessionShowImport ? 'Hide Import' : 'Import'}
                </Button>
              </div>

              {/* Message banner */}
              {sessionMessage && (
                <Alert className={`py-2 ${sessionMessage.type === 'success' ? 'border-green-500 bg-green-50 dark:bg-green-950/20' : sessionMessage.type === 'error' ? 'border-red-500 bg-red-50 dark:bg-red-950/20' : 'border-blue-500 bg-blue-50 dark:bg-blue-950/20'}`}>
                  <AlertDescription className="text-xs">{sessionMessage.text}</AlertDescription>
                </Alert>
              )}

              {/* Import panel */}
              {sessionShowImport && (
                <div className="space-y-2 p-3 rounded-md border border-blue-200 bg-blue-50/50 dark:bg-blue-950/20">
                  <Label className="text-xs font-semibold">সেশন JSON ফাইল আপলোড অথবা পেস্ট করুন</Label>
                  <input
                    type="file"
                    accept=".json"
                    onChange={handleImportFile}
                    className="block w-full text-xs file:mr-2 file:py-1 file:px-2 file:rounded file:border-0 file:bg-blue-600 file:text-white file:text-xs file:cursor-pointer"
                  />
                  <Textarea
                    value={sessionImportText}
                    onChange={(e) => setSessionImportText(e.target.value)}
                    placeholder='{"sessionId":"...","spins":[{"number":5},...]}'
                    className="min-h-[80px] font-mono text-xs"
                  />
                  <Button size="sm" onClick={importSession} disabled={!sessionImportText.trim()}>
                    <Upload className="w-3.5 h-3.5 mr-1.5" /> Import Session
                  </Button>
                </div>
              )}

              {/* Date filter */}
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <Label className="text-[10px] text-muted-foreground">From</Label>
                  <Input type="date" value={sessionFilterStart} onChange={(e) => setSessionFilterStart(e.target.value)} className="h-8 text-xs w-auto" />
                </div>
                <div>
                  <Label className="text-[10px] text-muted-foreground">To</Label>
                  <Input type="date" value={sessionFilterEnd} onChange={(e) => setSessionFilterEnd(e.target.value)} className="h-8 text-xs w-auto" />
                </div>
                {(sessionFilterStart || sessionFilterEnd) && (
                  <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setSessionFilterStart(''); setSessionFilterEnd(''); }}>
                    Clear Filter
                  </Button>
                )}
                <span className="text-[10px] text-muted-foreground ml-auto">
                  {filteredSessions.length} of {sessionList.length} sessions
                </span>
              </div>

              {/* Session list */}
              <div className="max-h-80 overflow-y-auto space-y-1.5 custom-scroll pr-1">
                {sessionLoading ? (
                  <p className="text-xs text-muted-foreground text-center py-4">লোড হচ্ছে...</p>
                ) : filteredSessions.length === 0 ? (
                  <p className="text-xs text-muted-foreground text-center py-4">কোনো সেশন নেই। "New Session" বাটনে ক্লিক করে শুরু করুন।</p>
                ) : (
                  filteredSessions.map((s) => {
                    const isCurrent = s.sessionId === sessionId;
                    const isConfirming = sessionConfirmDelete === s.sessionId;
                    return (
                      <div key={s.sessionId} className={`rounded-md border p-2.5 text-xs ${isCurrent ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/20' : 'border-gray-200 dark:border-gray-700'}`}>
                        <div className="flex items-center gap-2 flex-wrap">
                          <div className="flex-1 min-w-0">
                            <p className="font-semibold truncate flex items-center gap-1.5">
                              {isCurrent && <span className="text-[9px] bg-amber-500 text-white px-1.5 py-0.5 rounded-full">CURRENT</span>}
                              {s.sessionId.length > 28 ? s.sessionId.slice(0, 28) + '…' : s.sessionId}
                            </p>
                            <p className="text-[10px] text-muted-foreground mt-0.5">
                              {new Date(s.createdAt).toLocaleString()} · {s.spinCount} spins · {s.winCount}W / {s.lossCount}L
                              {s.lastNumber !== null && ` · last: ${s.lastNumber}`}
                            </p>
                          </div>
                          <div className="flex gap-1 shrink-0">
                            <Button variant="outline" size="sm" className="h-7 px-2 text-[10px]" onClick={() => loadSession(s.sessionId)} disabled={isCurrent}>
                              <History className="w-3 h-3 mr-1" /> Load
                            </Button>
                            <Button variant="outline" size="sm" className="h-7 px-2 text-[10px]" onClick={() => downloadSession(s.sessionId)}>
                              <Copy className="w-3 h-3 mr-1" /> Save
                            </Button>
                            {isConfirming ? (
                              <>
                                <Button variant="destructive" size="sm" className="h-7 px-2 text-[10px]" onClick={() => deleteSessionById(s.sessionId)}>
                                  <Trash2 className="w-3 h-3 mr-1" /> Confirm
                                </Button>
                                <Button variant="ghost" size="sm" className="h-7 px-2 text-[10px]" onClick={() => setSessionConfirmDelete(null)}>
                                  Cancel
                                </Button>
                              </>
                            ) : (
                              <Button variant="outline" size="sm" className="h-7 px-2 text-[10px] text-red-600 hover:bg-red-50" onClick={() => setSessionConfirmDelete(s.sessionId)}>
                                <Trash2 className="w-3 h-3 mr-1" /> Delete
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* ===== Supabase Online Learning Setup (collapsible banner) ===== */}
        <Collapsible open={supabaseSetupOpen} onOpenChange={setSupabaseSetupOpen}>
          <Card
            className={`border-2 shadow-sm transition-colors ${
              supabaseStatus?.connected === false
                ? 'border-rose-200 bg-rose-50/40'
                : supabaseStatus?.current_db_type === 'supabase' && supabaseStatus?.tables_exist
                ? 'border-emerald-200 bg-emerald-50/30'
                : supabaseStatus?.credentials_set && (supabaseStatus?.missing_tables?.length ?? 0) > 0
                ? 'border-amber-200 bg-amber-50/40'
                : 'border-gray-200 bg-white'
            }`}
          >
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="w-full text-left hover:bg-black/[0.02] transition-colors rounded-t-xl"
                aria-expanded={supabaseSetupOpen}
              >
                <CardHeader className="pb-2 pt-4 px-4">
                  <div className="flex items-center gap-2 flex-wrap">
                    {supabaseStatus?.connected && supabaseStatus.current_db_type === 'supabase' ? (
                      <Cloud className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : supabaseStatus?.connected ? (
                      <CloudOff className="w-4 h-4 text-amber-600 shrink-0" />
                    ) : (
                      <Server className="w-4 h-4 text-rose-600 shrink-0" />
                    )}
                    <CardTitle className="text-sm">Supabase Online Learning Setup</CardTitle>

                    {/* Status badge */}
                    {supabaseStatus?.connected && supabaseStatus.current_db_type === 'supabase' && (
                      <Badge className="text-[10px] bg-emerald-100 text-emerald-700 border border-emerald-300">
                        🟢 ONLINE Supabase
                      </Badge>
                    )}
                    {supabaseStatus?.connected && supabaseStatus.current_db_type === 'sqlite' && (
                      <Badge className="text-[10px] bg-amber-100 text-amber-700 border border-amber-300">
                        🟡 Local SQLite
                      </Badge>
                    )}
                    {!supabaseStatus?.connected && (
                      <Badge className="text-[10px] bg-rose-100 text-rose-700 border border-rose-300">
                        ⚠️ Service Offline
                      </Badge>
                    )}

                    <Badge
                      className="ml-auto text-[10px] bg-gray-100 text-gray-600 border border-gray-200 cursor-pointer select-none"
                    >
                      {supabaseSetupOpen ? (
                        <><ChevronUp className="w-3 h-3 mr-1" />Hide</>
                      ) : (
                        <><ChevronDown className="w-3 h-3 mr-1" />Show details</>
                      )}
                    </Badge>
                  </div>
                  <CardDescription className="text-xs text-gray-500">
                    XGBoost AI service uses Supabase to persist miss/hit patterns across sessions and devices.
                    {!supabaseStatus?.connected
                      ? ' Service is currently offline — start it from mini-services/xgboost-service/.'
                      : supabaseStatus.current_db_type === 'sqlite'
                      ? ' Currently using local SQLite — set up Supabase for cross-device learning.'
                      : ' Connected to Supabase — your learning data is synced online.'}
                  </CardDescription>
                </CardHeader>
              </button>
            </CollapsibleTrigger>

            <CollapsibleContent>
              <CardContent className="px-4 pb-4 space-y-3">
                {/* Status info grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="flex items-center gap-2 p-2 rounded-md bg-white border border-gray-200">
                    <span className="text-gray-500 shrink-0">Supabase URL:</span>
                    <span className="font-mono text-[11px] truncate flex-1">
                      {supabaseStatus?.supabase_url ? (
                        supabaseStatus.supabase_url
                      ) : (
                        <span className="text-rose-600">not set in .env</span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 p-2 rounded-md bg-white border border-gray-200">
                    <span className="text-gray-500 shrink-0">Credentials:</span>
                    {supabaseStatus?.credentials_set ? (
                      <span className="text-emerald-700 font-medium flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />URL + anon key set
                      </span>
                    ) : (
                      <span className="text-rose-700 font-medium flex items-center gap-1">
                        <XCircle className="w-3 h-3" />Missing in .env
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 p-2 rounded-md bg-white border border-gray-200">
                    <span className="text-gray-500 shrink-0">Tables:</span>
                    {supabaseStatus?.tables_exist ? (
                      <span className="text-emerald-700 font-medium flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />All 5 xgb_* exist
                      </span>
                    ) : supabaseStatus?.credentials_set ? (
                      <span className="text-rose-700 font-medium flex items-center gap-1">
                        <XCircle className="w-3 h-3" />
                        Missing {supabaseStatus.missing_tables?.length ?? 0} of 5
                      </span>
                    ) : (
                      <span className="text-gray-500">— (add credentials first)</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 p-2 rounded-md bg-white border border-gray-200">
                    <span className="text-gray-500 shrink-0">DB Password:</span>
                    {supabaseStatus?.db_password_set ? (
                      <span className="text-emerald-700 font-medium flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />Set in env
                      </span>
                    ) : (
                      <span className="text-amber-700 font-medium flex items-center gap-1">
                        <Lock className="w-3 h-3" />Not in env (use Option A)
                      </span>
                    )}
                  </div>
                </div>

                {/* Missing tables list */}
                {supabaseStatus?.missing_tables && supabaseStatus.missing_tables.length > 0 && (
                  <Alert className="bg-amber-50 border-amber-200">
                    <AlertCircle className="w-4 h-4 text-amber-600" />
                    <AlertTitle className="text-amber-800">Missing Supabase tables</AlertTitle>
                    <AlertDescription className="text-amber-700">
                      <div className="flex flex-wrap gap-1 mt-1">
                        {supabaseStatus.missing_tables.map(t => (
                          <span
                            key={t}
                            className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-800"
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    </AlertDescription>
                  </Alert>
                )}

                {/* Setup hint from service */}
                {supabaseStatus?.setup_hint && (
                  <Alert className="bg-slate-50 border-slate-200">
                    <Lightbulb className="w-4 h-4 text-slate-600" />
                    <AlertDescription className="text-slate-700 text-xs">
                      {supabaseStatus.setup_hint}
                    </AlertDescription>
                  </Alert>
                )}

                {/* Setup message (success / error / info) */}
                {setupMessage && (
                  <Alert
                    className={
                      setupMessage.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200'
                        : setupMessage.type === 'error'
                        ? 'bg-rose-50 border-rose-200'
                        : 'bg-teal-50 border-teal-200'
                    }
                  >
                    {setupMessage.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    ) : setupMessage.type === 'error' ? (
                      <XCircle className="w-4 h-4 text-rose-600" />
                    ) : (
                      <Sparkles className="w-4 h-4 text-teal-600" />
                    )}
                    <AlertDescription
                      className={`text-xs font-medium ${
                        setupMessage.type === 'success'
                          ? 'text-emerald-700'
                          : setupMessage.type === 'error'
                          ? 'text-rose-700'
                          : 'text-teal-700'
                      }`}
                    >
                      {setupMessage.text}
                    </AlertDescription>
                  </Alert>
                )}

                {/* Setup options — shown when tables are missing AND credentials are configured */}
                {supabaseStatus?.connected &&
                  supabaseStatus.credentials_set &&
                  !supabaseStatus.tables_exist && (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                      {/* Option A: Auto-create tables with DB password */}
                      <div className="space-y-2 p-3 rounded-lg bg-white border border-gray-200">
                        <div className="flex items-center gap-2">
                          <KeyRound className="w-4 h-4 text-emerald-600 shrink-0" />
                          <p className="text-xs font-semibold text-gray-700">
                            Option A — Auto-create tables
                          </p>
                        </div>
                        <p className="text-[11px] text-gray-500 leading-relaxed">
                          Enter your Supabase DB password. The xgboost-service will connect directly via
                          psycopg2 and run <code className="font-mono text-[10px] bg-gray-100 px-1 rounded">supabase-schema.sql</code> for you.
                        </p>
                        <div className="space-y-1">
                          <Label htmlFor="supabase-db-password" className="text-[11px] text-gray-600">
                            Supabase DB Password
                          </Label>
                          <Input
                            id="supabase-db-password"
                            type="password"
                            placeholder="••••••••••••"
                            value={dbPassword}
                            onChange={e => setDbPassword(e.target.value)}
                            disabled={creatingTables}
                            className="h-8 text-xs"
                            autoComplete="off"
                          />
                          <p className="text-[10px] text-gray-400">
                            Find it in Supabase Dashboard → Project Settings → Database → Database password
                          </p>
                        </div>
                        <Button
                          onClick={handleCreateSupabaseTables}
                          disabled={creatingTables || !dbPassword.trim()}
                          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8"
                          size="sm"
                        >
                          {creatingTables ? (
                            <>
                              <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-1" />
                              Creating tables...
                            </>
                          ) : (
                            <>
                              <Zap className="w-3 h-3 mr-1" />
                              Create Tables
                            </>
                          )}
                        </Button>
                      </div>

                      {/* Option B: Copy SQL to clipboard */}
                      <div className="space-y-2 p-3 rounded-lg bg-white border border-gray-200">
                        <div className="flex items-center gap-2">
                          <Clipboard className="w-4 h-4 text-amber-600 shrink-0" />
                          <p className="text-xs font-semibold text-gray-700">
                            Option B — Run SQL manually
                          </p>
                        </div>
                        <p className="text-[11px] text-gray-500 leading-relaxed">
                          Copy the schema SQL and paste it into the Supabase Dashboard SQL Editor. Useful if
                          you don&apos;t want to share your DB password with the service.
                        </p>
                        <ol className="text-[11px] text-gray-600 space-y-0.5 list-decimal list-inside pl-1">
                          <li>Open Supabase Dashboard</li>
                          <li>
                            <span className="font-medium">SQL Editor</span> → <span className="font-medium">New Query</span>
                          </li>
                          <li>Paste the SQL (button below)</li>
                          <li>Click <span className="font-medium">Run</span> (Ctrl+Enter)</li>
                        </ol>
                        <Button
                          onClick={handleCopySqlToClipboard}
                          disabled={copyingSql}
                          variant="outline"
                          className="w-full border-amber-300 text-amber-700 hover:bg-amber-50 text-xs h-8"
                          size="sm"
                        >
                          {copyingSql ? (
                            <>
                              <div className="w-3 h-3 border-2 border-amber-600 border-t-transparent rounded-full animate-spin mr-1" />
                              Copying...
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3 mr-1" />
                              Copy SQL to Clipboard
                            </>
                          )}
                        </Button>
                      </div>
                    </div>
                  )}

                {/* Setup instructions when credentials are not yet set */}
                {supabaseStatus?.connected && !supabaseStatus.credentials_set && (
                  <Alert className="bg-amber-50 border-amber-200">
                    <AlertCircle className="w-4 h-4 text-amber-600" />
                    <AlertTitle className="text-amber-800">Step 1: Add your Supabase credentials</AlertTitle>
                    <AlertDescription className="text-amber-700 text-xs space-y-1">
                      <p>
                        Edit <code className="font-mono text-[10px] bg-amber-100 px-1 rounded">/home/z/my-project/.env</code> and add:
                      </p>
                      <pre className="font-mono text-[10px] bg-amber-100 p-2 rounded overflow-x-auto">
{`NEXT_PUBLIC_SUPABASE_URL=https://xxxxx.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJhbGc...`}
                      </pre>
                      <p className="pt-1">
                        Then restart the xgboost-service. After that, come back here to create the tables.
                      </p>
                    </AlertDescription>
                  </Alert>
                )}

                {/* Service offline message — with full setup guide */}
                {!supabaseStatus?.connected && (
                  <div className="space-y-3">
                    <Alert className="bg-rose-50 border-rose-200">
                      <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                      <AlertTitle className="text-rose-800">xgboost-service not reachable (port 3030)</AlertTitle>
                      <AlertDescription className="text-rose-700 text-xs">
                        {supabaseStatus?.message || 'The Python AI service is not running. Follow the 3 steps below to start it.'}
                      </AlertDescription>
                    </Alert>

                    {/* Step-by-step setup guide */}
                    <div className="rounded-lg border border-rose-200 bg-white p-3 space-y-3">
                      <p className="text-xs font-semibold text-gray-700 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-rose-500" />
                        3-Step Setup Guide
                      </p>

                      {/* Step 1: Python */}
                      <div className="flex gap-2">
                        <span className="shrink-0 w-5 h-5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold flex items-center justify-center">1</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-medium text-gray-700">Install Python 3.12 (stable)</p>
                          <p className="text-[11px] text-gray-500 leading-relaxed mt-0.5">
                            Python 3.14+ / beta versions do <span className="font-semibold">not</span> have wheels for numpy/xgboost and will fail.
                            Download from:{' '}
                            <a href="https://www.python.org/downloads/release/python-3120/" target="_blank" rel="noopener noreferrer" className="text-blue-600 underline hover:text-blue-800">
                              python.org/downloads/release/python-3120
                            </a>
                          </p>
                          <p className="text-[11px] text-gray-500 mt-0.5">
                            During install, <span className="font-semibold">CHECK</span> “Add Python to PATH”.
                          </p>
                        </div>
                      </div>

                      {/* Step 2: .env */}
                      <div className="flex gap-2">
                        <span className="shrink-0 w-5 h-5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold flex items-center justify-center">2</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-medium text-gray-700">
                            Add Supabase credentials to <code className="font-mono text-[10px] bg-gray-100 px-1 rounded">.env</code>
                          </p>
                          <p className="text-[11px] text-gray-500 leading-relaxed mt-0.5">
                            Open the project folder → edit <code className="font-mono text-[10px] bg-gray-100 px-1 rounded">.env</code> → paste these 3 lines with your values from{' '}
                            <a href="https://supabase.com/dashboard/project/_/settings/api" target="_blank" rel="noopener noreferrer" className="text-blue-600 underline hover:text-blue-800">
                              Supabase Dashboard → Settings → API
                            </a>:
                          </p>
                          <pre className="font-mono text-[10px] bg-gray-900 text-gray-100 p-2 rounded mt-1 overflow-x-auto leading-relaxed">
{`NEXT_PUBLIC_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJhbGc...your-service-role-key
SUPABASE_SERVICE_ROLE_KEY=eyJhbGc...same-key-as-above`}
                          </pre>
                          <p className="text-[10px] text-gray-400 mt-1">
                            Use the <span className="font-semibold">service_role</span> key (not the anon key) — it bypasses RLS.
                          </p>
                        </div>
                      </div>

                      {/* Step 3: Run SQL + start */}
                      <div className="flex gap-2">
                        <span className="shrink-0 w-5 h-5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold flex items-center justify-center">3</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-medium text-gray-700">Run SQL schema + start the service</p>
                          <ol className="text-[11px] text-gray-500 leading-relaxed mt-0.5 list-decimal list-inside space-y-0.5">
                            <li>
                              In Supabase Dashboard → <span className="font-medium">SQL Editor → New Query</span>
                            </li>
                            <li>
                              Click <span className="font-medium text-amber-700">“Copy SQL to Clipboard”</span> below, paste into SQL Editor, click <span className="font-medium">Run</span>
                            </li>
                            <li>
                              Double-click <code className="font-mono text-[10px] bg-gray-100 px-1 rounded">start.bat</code> in the project root folder
                            </li>
                            <li>
                              Wait ~10s, then click <span className="font-medium text-emerald-700">“Refresh Status”</span> below
                            </li>
                          </ol>
                        </div>
                      </div>

                      {/* Copy SQL button — always available when offline */}
                      <Button
                        onClick={handleCopySqlToClipboard}
                        disabled={copyingSql}
                        variant="outline"
                        className="w-full border-amber-300 text-amber-700 hover:bg-amber-50 text-xs h-8"
                        size="sm"
                      >
                        {copyingSql ? (
                          <>
                            <div className="w-3 h-3 border-2 border-amber-600 border-t-transparent rounded-full animate-spin mr-1" />
                            Copying...
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3 mr-1" />
                            Copy SQL to Clipboard (for Step 3)
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                )}

                {/* Refresh + external link */}
                <div className="flex items-center justify-between pt-2 border-t border-gray-100 gap-2 flex-wrap">
                  <a
                    href="https://supabase.com/dashboard"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-gray-500 hover:text-gray-700 flex items-center gap-1 underline-offset-2 hover:underline"
                  >
                    <ExternalLink className="w-3 h-3" />
                    Open Supabase Dashboard
                  </a>
                  <Button
                    onClick={() => fetchSupabaseStatus()}
                    disabled={supabaseStatusLoading}
                    variant="ghost"
                    size="sm"
                    className="text-[11px] text-gray-600 hover:text-gray-900 h-7"
                  >
                    {supabaseStatusLoading ? (
                      <>
                        <div className="w-3 h-3 border-2 border-gray-400 border-t-transparent rounded-full animate-spin mr-1" />
                        Refreshing...
                      </>
                    ) : (
                      <>
                        <RefreshCw className="w-3 h-3 mr-1" />
                        Refresh Status
                      </>
                    )}
                  </Button>
                </div>
              </CardContent>
            </CollapsibleContent>
          </Card>
        </Collapsible>

        {/* ---- Top Stats Bar ---- */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
          <StatCard label="Total Spins" value={totalSpins} icon={Activity} color="text-emerald-600" />
          <StatCard
            label="Win Rate"
            value={`${winRatePercent}%`}
            icon={Target}
            color={parseFloat(winRatePercent) >= 66.6 ? 'text-emerald-600' : parseFloat(winRatePercent) >= 50 ? 'text-amber-600' : 'text-rose-600'}
          />
          <StatCard
            label="AI Score"
            value={aiScore > 0 ? `+${aiScore}` : `${aiScore}`}
            icon={Brain}
            color={aiScore > 0 ? 'text-emerald-600' : aiScore < 0 ? 'text-rose-600' : 'text-gray-500'}
          />
          <StatCard label="Best Streak" value={bestStreak} icon={Flame} color="text-amber-600" />
        </div>

        {/* Cross-Session Memory Indicator + Auto-Train Status */}
        {(historicalSpinsLoaded > 0 || autoTrainStatus) && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-teal-50 border border-teal-200"
          >
            <Database className="w-4 h-4 text-teal-600 shrink-0" />
            {historicalSpinsLoaded > 0 && (
              <span className="text-xs text-teal-700 font-medium">
                Cross-Session: {historicalSpinsLoaded} spins loaded
              </span>
            )}
            {autoTrainStatus && (
              <>
                <span className="text-xs text-teal-600 mx-1">|</span>
                <span className="text-xs text-teal-700 font-medium">
                  Auto-Train: {autoTrainStatus.patternMemorySaved ? '✅ Saved' : '⏳ Pending'}
                </span>
                {autoTrainStatus.consecutiveMisses > 0 && (
                  <Badge className={`text-[10px] ${autoTrainStatus.recoveryMode ? 'bg-red-100 text-red-700 border border-red-300' : 'bg-amber-100 text-amber-700 border border-amber-300'}`}>
                    {autoTrainStatus.recoveryMode ? `🔴 Recovery (${autoTrainStatus.consecutiveMisses} misses)` : `⚠️ ${autoTrainStatus.consecutiveMisses} misses`}
                  </Badge>
                )}
                {dbHealth && (
                  <Badge className={`text-[10px] ${dbHealth.status === 'healthy' ? 'bg-green-100 text-green-700 border border-green-300' : 'bg-red-100 text-red-700 border border-red-300'}`}>
                    💾 DB: {dbHealth.totalSpinsInDB} spins
                  </Badge>
                )}
              </>
            )}
          </motion.div>
        )}

        {/* ===== AI FEATURES STATUS DASHBOARD ===== */}
        <Card className="border-2 border-emerald-200 shadow-md bg-gradient-to-r from-emerald-50/50 to-amber-50/50">
          <CardHeader className="pb-2 pt-4 px-4">
            <CardTitle className="text-sm flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-600" />
              AI Features — সক্রিয় আছে কিনা চেক করুন
              <Badge className="text-[10px] bg-emerald-100 text-emerald-700 border border-emerald-300 ml-auto">
                {totalSpins > 0 ? '7/7 Active' : 'Waiting for spins'}
              </Badge>
            </CardTitle>
            <CardDescription className="text-xs">প্রতিটা ফিচার রিয়েল-টাইমে ট্র্যাক হয়</CardDescription>
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {[
                {
                  name: 'Auto Training',
                  bn: 'প্রতিটা স্পিন যোগ হলে স্বয়ংক্রিয়ভাবে ট্রেইন হয়',
                  icon: Zap,
                  active: totalSpins > 0,
                  detail: `${featureTracking.autoTrainCount} স্পিনে ট্রেইন হয়েছে`,
                  color: 'emerald',
                  saved: '✅ DB-তে সেভ',
                },
                {
                  name: 'Adaptive Learning',
                  bn: '২২ AI + AdaptiveLearner প্রতি স্পিন থেকে শেখে, miss এ penalty বাড়ে',
                  icon: Brain,
                  active: totalSpins > 0,
                  detail: `${featureTracking.learningCount} স্পিন থেকে শিখেছে`,
                  color: 'amber',
                  saved: '✅ প্রগ্রেসিভ penalty',
                },
                {
                  name: 'Miss Learning',
                  bn: 'ভুল প্রেডিকশন হলে কোন প্যাটার্নে ভুল হলো সেটা মনে রাখে',
                  icon: AlertCircle,
                  active: featureTracking.missLearningCount > 0 || totalSpins > 0,
                  detail: featureTracking.missLearningCount > 0 ? `${featureTracking.missLearningCount}টি মিস থেকে শিখেছে` : 'ডাটা জমা হচ্ছে...',
                  color: 'rose',
                  saved: '✅ DB-তে সেভ',
                },
                {
                  name: 'Miss Avoid + Prevention',
                  bn: 'একই সিচুয়েশনে ভুল প্যাটার্ন এড়িয়ে চলে + prevention rule স্কোরিং',
                  icon: ShieldCheck,
                  active: (learningInsights?.preventionRules.length ?? 0) > 0 || totalSpins > 3,
                  detail: `${featureTracking.missAvoidCount}টি prevention rule সক্রিয়`,
                  color: 'orange',
                  saved: '✅ স্কোরিংয়ে কাজ করে',
                },
                {
                  name: 'Confidence Calibration',
                  bn: 'যেসব AI বেশি miss করে তাদের confidence কমায়, miss streak এ cap',
                  icon: Gauge,
                  active: totalSpins >= 5,
                  detail: featureTracking.confidenceCalibrations > 0 ? `${featureTracking.confidenceCalibrations} বার ক্যালিব্রেশন` : '5+ স্পিন লাগবে',
                  color: 'purple',
                  saved: '✅ 3+ miss → cap 0.5',
                },
                {
                  name: 'Decay Memory',
                  bn: 'পুরনো miss গুলোর প্রভাব ধীরে ধীরে কমে, useless patterns মুছে ফেলে',
                  icon: Timer,
                  active: totalSpins > 0,
                  detail: `Half-life: ~35 স্পিন (0.98×)`,
                  color: 'teal',
                  saved: '✅ প্রতি 10 স্পিনে',
                },
                {
                  name: 'Exploration (ε-greedy)',
                  bn: 'কখনো ভিন্ন প্রেডিকশন ট্রাই করে — miss বেশি হলে explore বাড়ে',
                  icon: Activity,
                  active: totalSpins >= 3,
                  detail: `ε = adaptive (2%-15%)`,
                  color: 'red',
                  saved: '✅ স্বয়ংক্রিয়',
                },
              ].map((feature, idx) => {
                const Icon = feature.icon;
                const colorMap: Record<string, { bg: string; text: string; border: string; icon: string }> = {
                  emerald: { bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200', icon: 'text-emerald-500' },
                  amber: { bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200', icon: 'text-amber-500' },
                  rose: { bg: 'bg-rose-50', text: 'text-rose-700', border: 'border-rose-200', icon: 'text-rose-500' },
                  orange: { bg: 'bg-orange-50', text: 'text-orange-700', border: 'border-orange-200', icon: 'text-orange-500' },
                  purple: { bg: 'bg-purple-50', text: 'text-purple-700', border: 'border-purple-200', icon: 'text-purple-500' },
                  teal: { bg: 'bg-teal-50', text: 'text-teal-700', border: 'border-teal-200', icon: 'text-teal-500' },
                  red: { bg: 'bg-red-50', text: 'text-red-700', border: 'border-red-200', icon: 'text-red-500' },
                };
                const c = colorMap[feature.color] || colorMap.emerald;
                return (
                  <motion.div
                    key={idx}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: idx * 0.05 }}
                    className={`flex items-start gap-2.5 p-2.5 rounded-lg border ${c.bg} ${c.border}`}
                  >
                    <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${feature.active ? c.icon : 'text-gray-300'}`} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className={`text-xs font-bold ${feature.active ? c.text : 'text-gray-400'}`}>{feature.name}</span>
                        {feature.active ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                        ) : (
                          <Minus className="w-3 h-3 text-gray-300 shrink-0" />
                        )}
                      </div>
                      <p className="text-[10px] text-gray-600 mt-0.5">{feature.bn}</p>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-[9px] text-gray-500">{feature.detail}</span>
                        <span className="text-[9px] text-emerald-600 font-medium">{feature.saved}</span>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>

            {/* Feature Summary Table */}
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-[10px] border border-gray-200 rounded-lg overflow-hidden">
                <thead>
                  <tr className="bg-gray-100">
                    <th className="py-1.5 px-2 text-left font-bold text-gray-600">ফিচার</th>
                    <th className="py-1.5 px-2 text-left font-bold text-gray-600">কি হচ্ছে</th>
                    <th className="py-1.5 px-2 text-center font-bold text-gray-600">মনে রাখে?</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ['Auto-Train', 'প্রতি স্পিনেই ইঞ্জিন ট্রেইন হয়', '✅ DB-তে সেভ'],
                    ['Adaptive Learn', 'প্রতি স্পিনে online learn, penalty/boost', '✅ নিজেই adjust করে'],
                    ['Miss Tracking', 'কোন প্যাটার্নে মিস হলো সেটা রেকর্ড', '✅ DB-তে সেভ'],
                    ['Miss Avoid', 'prevention rule দিয়ে স্কোরিংয়ে penalty', '✅ সাথে সাথে কাজ করে'],
                    ['Recovery Mode', '2+ miss এ learner override করে', '✅ AdaptiveRecovery'],
                    ['Exploration', 'ε-greedy: miss বেশি → explore বাড়ে', '✅ স্বয়ংক্রিয় 2%-15%'],
                    ['Root Cause', 'useless features মুছে ফেলে (20%< accuracy)', '✅ প্রতি 100 স্পিনে'],
                  ].map((row, idx) => (
                    <tr key={idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                      <td className="py-1 px-2 font-bold text-gray-700">{row[0]}</td>
                      <td className="py-1 px-2 text-gray-600">{row[1]}</td>
                      <td className="py-1 px-2 text-center text-emerald-600 font-medium">{row[2]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        {/* ---- Main Grid ---- */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">

          {/* ========== LEFT COLUMN (5 cols) ========== */}
          <div className="lg:col-span-5 space-y-4">

            {/* Number Input Card */}
            <Card className="border-gray-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Target className="w-4 h-4 text-emerald-600" />
                  Enter Roulette Number
                </CardTitle>
                <CardDescription className="text-xs text-gray-500">Click a number or use bulk input</CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <div className="flex flex-wrap gap-1.5 justify-center">
                  <NumberButton num={0} onClick={addSpin} disabled={loading} />
                  {Array.from({ length: 36 }, (_, i) => i + 1).map(num => (
                    <NumberButton key={num} num={num} onClick={addSpin} disabled={loading} />
                  ))}
                </div>
                <Separator className="my-3" />
                <div className="space-y-2">
                  <label className="text-xs text-gray-500 font-medium">Bulk Input (comma or newline separated)</label>
                  <Textarea
                    placeholder="e.g., 5, 14, 23, 32, 7, 19"
                    value={bulkInput}
                    onChange={e => setBulkInput(e.target.value)}
                    className="bg-gray-50 border-gray-200 text-sm" rows={2}
                    disabled={isBulkAutoPlaying}
                  />

                  {/* Bulk Sequential Delay Control */}
                  <div className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                    <label className="text-xs text-gray-500 font-medium flex items-center gap-1.5">
                      <Timer className="w-3 h-3" />
                      Bulk Delay
                    </label>
                    <div className="flex items-center gap-1 flex-wrap">
                      {[0.5, 1, 2, 3, 5].map(d => (
                        <button
                          key={d}
                          onClick={() => { setBulkDelay(d); setBulkCustomDelayInput(''); }}
                          disabled={isBulkAutoPlaying}
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold transition-all ${
                            bulkDelay === d && !bulkCustomDelayInput
                              ? 'bg-emerald-500 text-white'
                              : 'bg-white text-gray-500 hover:bg-emerald-50'
                          } disabled:opacity-50`}
                        >
                          {d}s
                        </button>
                      ))}
                      <div className="flex items-center gap-0.5">
                        <input
                          type="number"
                          min="0.1"
                          max="60"
                          step="0.1"
                          value={bulkCustomDelayInput}
                          onChange={e => {
                            const val = e.target.value;
                            setBulkCustomDelayInput(val);
                            const num = parseFloat(val);
                            if (!isNaN(num) && num > 0) {
                              setBulkDelay(num);
                            }
                          }}
                          disabled={isBulkAutoPlaying}
                          placeholder="custom"
                          className="w-12 px-1 py-0.5 rounded text-[9px] font-bold border border-gray-200 bg-white text-gray-700 focus:border-emerald-400 focus:outline-none disabled:opacity-50"
                        />
                        <span className="text-[9px] text-gray-400">s</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex gap-2">
                    {/* Run/Off Toggle Button */}
                    {isBulkAutoPlaying ? (
                      <Button
                        onClick={stopBulkAutoPlay}
                        className="flex-1 bg-rose-600 hover:bg-rose-700 text-white"
                        size="sm"
                      >
                        <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-1" />
                        Stop ({bulkAutoPlayProgress.current}/{bulkAutoPlayProgress.total})
                      </Button>
                    ) : (
                      <Button
                        onClick={addBulkSpins}
                        disabled={loading || !bulkInput.trim()}
                        className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white"
                        size="sm"
                      >
                        <Upload className="w-3 h-3 mr-1" />Add All (Sequential) — {bulkDelay}s delay
                      </Button>
                    )}
                    <Button onClick={undo} disabled={loading || totalSpins === 0} variant="outline" size="sm" className="border-gray-300">
                      <RotateCcw className="w-3 h-3 mr-1" />Undo
                    </Button>
                    <Button onClick={clearAll} disabled={loading || totalSpins === 0} variant="outline" size="sm" className="border-red-300 text-red-600 hover:bg-red-50">
                      <Trash2 className="w-3 h-3 mr-1" />Clear
                    </Button>
                  </div>

                  {/* Bulk Auto Play Progress */}
                  {isBulkAutoPlaying && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 space-y-2"
                    >
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse" />
                        <span className="text-[10px] text-emerald-700 font-medium">
                          বাল্ক স্পিন চলছে... {bulkAutoPlayProgress.current}/{bulkAutoPlayProgress.total} (প্রতি {bulkDelay}s)
                        </span>
                      </div>
                      <Progress value={(bulkAutoPlayProgress.current / bulkAutoPlayProgress.total) * 100} className="h-1.5" />
                      <div className="flex items-center justify-between">
                        <span className="text-[9px] text-emerald-600">
                          বাকি: {bulkAutoPlayQueue.length} স্পিন | প্রতিটিতে AI Training হচ্ছে
                        </span>
                        <Button
                          onClick={stopBulkAutoPlay}
                          variant="outline"
                          size="sm"
                          className="h-5 text-[9px] border-red-300 text-red-600 hover:bg-red-50"
                        >
                          Stop
                        </Button>
                      </div>
                    </motion.div>
                  )}

                  {/* Auto Play Controls */}
                  <Separator className="my-2" />
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs text-gray-500 font-medium flex items-center gap-1.5">
                        <Timer className="w-3 h-3" />
                        Auto Play
                      </label>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-gray-400">Delay:</span>
                        <div className="flex items-center gap-1 flex-wrap">
                          {[0.5, 1, 2, 3, 5].map(d => (
                            <button
                              key={d}
                              onClick={() => { setAutoPlayDelay(d); setCustomDelayInput(''); }}
                              className={`px-1.5 py-0.5 rounded text-[9px] font-bold transition-all ${
                                autoPlayDelay === d && !customDelayInput
                                  ? 'bg-emerald-500 text-white'
                                  : 'bg-gray-100 text-gray-500 hover:bg-emerald-50'
                              }`}
                            >
                              {d}s
                            </button>
                          ))}
                          <div className="flex items-center gap-0.5">
                            <input
                              type="number"
                              min="0.1"
                              max="60"
                              step="0.1"
                              value={customDelayInput}
                              onChange={e => {
                                const val = e.target.value;
                                setCustomDelayInput(val);
                                const num = parseFloat(val);
                                if (!isNaN(num) && num > 0) {
                                  setAutoPlayDelay(num);
                                }
                              }}
                              placeholder="custom"
                              className="w-12 px-1 py-0.5 rounded text-[9px] font-bold border border-gray-200 bg-white text-gray-700 focus:border-emerald-400 focus:outline-none"
                            />
                            <span className="text-[9px] text-gray-400">s</span>
                          </div>
                        </div>
                      </div>
                    </div>
                    <Button
                      onClick={toggleAutoPlay}
                      disabled={loading || isBulkAutoPlaying}
                      className={`w-full text-white ${isAutoPlaying ? 'bg-rose-600 hover:bg-rose-700' : 'bg-amber-600 hover:bg-amber-700'}`}
                      size="sm"
                    >
                      {isAutoPlaying ? (
                        <>
                          <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-1" />
                          Stop Auto Play
                        </>
                      ) : (
                        <>
                          <Zap className="w-3 h-3 mr-1" />
                          Auto Play ({autoPlayDelay}s delay)
                        </>
                      )}
                    </Button>
                    {isAutoPlaying && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        className="bg-amber-50 border border-amber-200 rounded-lg p-2 flex items-center gap-2"
                      >
                        <div className="w-2 h-2 bg-amber-500 rounded-full animate-pulse" />
                        <span className="text-[10px] text-amber-700 font-medium">
                          র্যান্ডম স্পিন চলছে... প্রতি {autoPlayDelay} সেকেন্ডে একটি নম্বর যোগ হচ্ছে
                        </span>
                      </motion.div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Last Added Number */}
            <AnimatePresence mode="wait">
              {lastAddedNumber !== null && (
                <motion.div
                  key={lastAddedNumber}
                  initial={{ scale: 0.5, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.5, opacity: 0 }}
                  className="flex items-center justify-center gap-2 py-1"
                >
                  <span className="text-xs text-gray-400">Last entered:</span>
                  <motion.div
                    initial={{ rotateY: 0 }}
                    animate={{ rotateY: 360 }}
                    transition={{ duration: 0.5 }}
                    className={`w-10 h-10 rounded-full flex items-center justify-center text-white font-bold text-sm shadow-lg ${
                      lastAddedNumber === 0 ? 'bg-green-600' : isRed(lastAddedNumber) ? 'bg-red-600' : 'bg-zinc-800'
                    }`}
                  >
                    {lastAddedNumber}
                  </motion.div>
                  <DozenBadge dozen={getDozen(lastAddedNumber)} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* ========== RIGHT COLUMN (7 cols) ========== */}
          <div className="lg:col-span-7 space-y-4">

            {/* ---- AI Combined Prediction Card ---- */}
            <AnimatePresence mode="wait">
              <motion.div key={prediction?.patternKey || 'none'} layout>
                <Card className={`shadow-md border-2 overflow-hidden relative ${
                  previousResult
                    ? previousResult.combined ? 'border-emerald-400' : 'border-rose-400'
                    : prediction ? 'border-emerald-300' : 'border-gray-200'
                }`}>
                  <div className="absolute inset-0 bg-gradient-to-r from-emerald-500/5 via-transparent to-amber-500/5" />
                  <CardHeader className="pb-2 pt-4 px-4 relative">
                    <CardTitle className="text-base flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-emerald-600" />
                      AI Combined Prediction
                      {prediction && (
                        <Badge variant="outline" className="text-[10px] border-gray-300 ml-auto">
                          {patternTypeLabel(prediction.patternType)}
                        </Badge>
                      )}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="relative pb-4 px-4">
                    {prediction ? (
                      <div className="space-y-3">
                        {/* Predicted Dozens */}
                        <div className="flex items-center gap-3 flex-wrap">
                          {prediction.combined.dozens.map(d => (
                            <motion.div
                              key={d}
                              initial={{ scale: 0.8, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              className={`px-5 py-2.5 rounded-xl text-base font-bold shadow-lg ${dozenColor(d)}`}
                            >
                              {dozenShortLabel(d)}
                            </motion.div>
                          ))}
                        </div>

                        {/* Confidence Progress */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-gray-500">Confidence</span>
                            <span className={`font-bold ${
                              combinedConfidence >= 0.7 ? 'text-emerald-600'
                              : combinedConfidence >= 0.5 ? 'text-amber-600'
                              : 'text-gray-500'
                            }`}>
                              {(combinedConfidence * 100).toFixed(0)}%
                            </span>
                          </div>
                          <Progress value={combinedConfidence * 100} className="h-2" />
                        </div>

                        {/* Pattern + Previous Result */}
                        <div className="flex items-center gap-2 flex-wrap">
                          <Badge className="text-xs bg-emerald-100 text-emerald-700 border border-emerald-200">
                            {formatPrediction(prediction.combined.dozens)}
                          </Badge>
                          {prediction.combined.source && (
                            <Badge variant="outline" className="text-[10px] border-gray-300">
                              Source: {prediction.combined.source}
                            </Badge>
                          )}
                          {previousResult && (
                            <motion.div
                              initial={{ scale: 0 }}
                              animate={{ scale: 1 }}
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                                previousResult.combined
                                  ? 'bg-emerald-500 text-white'
                                  : previousResult.hitExcludedNumber
                                    ? 'bg-orange-500 text-white'
                                    : 'bg-rose-500 text-white'
                              }`}
                            >
                              {previousResult.combined ? 'WIN' : previousResult.hitExcludedNumber ? 'MISS' : 'MISS'}
                              {previousResult.hitExcludedNumber && (
                                <span className="ml-1 text-orange-50 text-[9px] font-semibold uppercase tracking-wide">• removed num hit</span>
                              )}
                            </motion.div>
                          )}
                        </div>

                        {/* Meta Info Section */}
                        {metaInfo && (
                          <div className="bg-gray-50 rounded-lg p-3 space-y-2">
                            <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Meta Analysis</p>
                            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                              <div className="flex justify-between">
                                <span className="text-gray-500">Dominant Source</span>
                                <span className="font-medium">{metaInfo.dominantSource}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-gray-500">Agreement</span>
                                <span className="font-medium">{(metaInfo.agreementLevel * 100).toFixed(0)}%</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-gray-500">Entropy</span>
                                <span className="font-medium">{metaInfo.entropyScore.toFixed(3)}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-gray-500">Signal Quality</span>
                                <span className="font-medium">{(metaInfo.signalQuality * 100).toFixed(0)}%</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-gray-500">Bayesian Conf.</span>
                                <span className="font-medium">{(metaInfo.bayesianConfidence * 100).toFixed(0)}%</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-gray-500">Meta System</span>
                                <span className="font-medium">{metaInfo.metaSelectedSystem}</span>
                              </div>
                            </div>
                            {metaInfo.anomalyDetected && (
                              <div className="mt-1">
                                <Badge className="text-[10px] bg-rose-100 text-rose-700 border border-rose-200">
                                  <AlertCircle className="w-3 h-3 mr-1" />Anomaly Detected
                                </Badge>
                              </div>
                            )}
                          </div>
                        )}

                        {/* ---- Smart Excluded Numbers (Adaptive Count) ---- */}
                        {excludeNumbers.length > 0 && (
                          <div className="bg-orange-50 rounded-lg p-3 space-y-2 border border-orange-200">
                            <p className="text-[10px] font-bold text-orange-600 uppercase tracking-wider flex items-center gap-1">
                              <Filter className="w-3 h-3" />
                              Remove These 6 Numbers (Won't Hit)
                            </p>
                            <div className="flex gap-1.5 flex-wrap">
                              {excludeNumbers.map(num => (
                                <motion.span
                                  key={num}
                                  initial={{ scale: 0.5, opacity: 0 }}
                                  animate={{ scale: 1, opacity: 1 }}
                                  className={`inline-flex items-center justify-center w-8 h-8 rounded-lg text-xs font-bold text-white shadow-sm ${
                                    num === 0 ? 'bg-green-700' : isRed(num) ? 'bg-red-500' : 'bg-zinc-600'
                                  } line-through decoration-2 decoration-red-300`}
                                >
                                  {num}
                                </motion.span>
                              ))}
                            </div>
                            <p className="text-[9px] text-orange-500">
                              Smart exclusion: AI removes 6 least-likely numbers (bet on remaining 18)
                            </p>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center justify-center py-8 text-gray-400">
                        <div className="text-center">
                          <Target className="w-12 h-12 mx-auto mb-2 opacity-30" />
                          <p className="text-sm">Enter at least 3 numbers to get AI predictions</p>
                          <p className="text-xs text-gray-300 mt-1">The 19 AI systems will activate after pattern detection</p>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </motion.div>
            </AnimatePresence>

            {/* ---- 3 System Prediction Cards ---- */}
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              {([
                { key: 'system1', label: 'System 1', pred: prediction?.system1, prevWin: previousResult?.system1, color: 'emerald', bgColor: 'bg-emerald-50 border-emerald-200', badgeColor: 'bg-emerald-500', progressColor: '[&>div]:bg-emerald-500' },
                { key: 'system2', label: 'System 2', pred: prediction?.system2, prevWin: previousResult?.system2, color: 'amber', bgColor: 'bg-amber-50 border-amber-200', badgeColor: 'bg-amber-500', progressColor: '[&>div]:bg-amber-500' },
                { key: 'system3', label: 'System 3', pred: prediction?.system3, prevWin: previousResult?.system3, color: 'rose', bgColor: 'bg-rose-50 border-rose-200', badgeColor: 'bg-rose-500', progressColor: '[&>div]:bg-rose-500' },
              ] as const).map(sys => (
                <Card key={sys.key} className={`border shadow-sm ${sys.bgColor}`}>
                  <CardContent className="p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className={`text-xs font-bold text-${sys.color}-700`}>{sys.label}</span>
                      {sys.prevWin !== undefined && (
                        <motion.span
                          initial={{ scale: 0 }}
                          animate={{ scale: 1 }}
                          className={`w-5 h-5 rounded-full flex items-center justify-center ${sys.prevWin ? 'bg-emerald-500' : 'bg-rose-500'}`}
                        >
                          {sys.prevWin ? <CheckCircle2 className="w-3 h-3 text-white" /> : <XCircle className="w-3 h-3 text-white" />}
                        </motion.span>
                      )}
                    </div>
                    {sys.pred ? (
                      <>
                        <div className="flex gap-1 flex-wrap">
                          {sys.pred.dozens.map(d => (
                            <DozenBadge key={d} dozen={d} size="sm" />
                          ))}
                        </div>
                        <Progress value={sys.pred.confidence * 100} className={`h-1.5 ${sys.progressColor}`} />
                        <div className="flex items-center justify-between">
                          <Badge variant="outline" className="text-[9px] border-gray-300 px-1">
                            {patternTypeLabel(sys.pred.patternType)}
                          </Badge>
                          <span className="text-[10px] font-bold text-gray-500">{(sys.pred.confidence * 100).toFixed(0)}%</span>
                        </div>
                      </>
                    ) : (
                      <div className="text-center py-3">
                        <Minus className="w-4 h-4 mx-auto text-gray-300" />
                        <p className="text-[10px] text-gray-400 mt-1">Waiting</p>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>
        </div>

        {/* ===================== BOTTOM TABS ===================== */}
        <Tabs defaultValue="history" className="w-full">
          <TabsList className="grid w-full grid-cols-3 sm:grid-cols-6">
            <TabsTrigger value="history" className="text-xs sm:text-sm">
              <History className="w-3 h-3 sm:w-4 sm:h-4 mr-1 sm:mr-2" />
              History
            </TabsTrigger>
            <TabsTrigger value="statistics" className="text-xs sm:text-sm">
              <BarChart3 className="w-3 h-3 sm:w-4 sm:h-4 mr-1 sm:mr-2" />
              Statistics
            </TabsTrigger>
            <TabsTrigger value="systems" className="text-xs sm:text-sm">
              <Brain className="w-3 h-3 sm:w-4 sm:h-4 mr-1 sm:mr-2" />
              AI Systems
            </TabsTrigger>
            <TabsTrigger value="learning" className="text-xs sm:text-sm">
              <Lightbulb className="w-3 h-3 sm:w-4 sm:h-4 mr-1 sm:mr-2" />
              Learning
            </TabsTrigger>
            <TabsTrigger value="settings" className="text-xs sm:text-sm">
              <Settings className="w-3 h-3 sm:w-4 sm:h-4 mr-1 sm:mr-2" />
              Settings
            </TabsTrigger>
            <TabsTrigger value="simulation" className="text-xs sm:text-sm">
              <Activity className="w-3 h-3 sm:w-4 sm:h-4 mr-1 sm:mr-2" />
              Simulation
            </TabsTrigger>
          </TabsList>

          {/* ---- HISTORY TAB ---- */}
          <TabsContent value="history" className="space-y-4">
            {/* ===== Survivor X (x4) — 63-model ensemble, auto-fed from this history ===== */}
            <SurvivorXPanel
              bits={sxBits}
              entries={sxEntries}
              ensemble={sxEnsemble}
              analysis={sxAnalysis}
              showModels={sxShowModels}
              setShowModels={setSxShowModels}
              showClassical={sxShowClassical}
              setShowClassical={setSxShowClassical}
              onReset={sxReset}
              invert={sxInvert}
              onToggleInvert={() => setSxInvert(v => !v)}
            />

            {/* Recent Spins Visual */}
            {spins.length > 0 && (
              <Card className="border-gray-200 shadow-sm">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm">Recent Spins</CardTitle>
                  <CardDescription className="text-xs">Last 16 numbers</CardDescription>
                </CardHeader>
                <CardContent className="px-4 pb-4">
                  <div className="flex flex-wrap gap-2">
                    {spins.slice(-16).reverse().map((spin, idx) => {
                      const num = spin.number;
                      return (
                        <motion.div
                          key={`${num}-${idx}`}
                          initial={{ scale: 0 }}
                          animate={{ scale: 1 }}
                          transition={{ delay: idx * 0.03 }}
                          className="flex flex-col items-center gap-0.5"
                        >
                          <div className={`w-9 h-9 rounded-full flex items-center justify-center text-white font-bold text-xs shadow-md ${
                            num === 0 ? 'bg-green-600' : isRed(num) ? 'bg-red-600' : 'bg-zinc-800'
                          }`}>
                            {num}
                          </div>
                          <DozenBadge dozen={getDozen(num)} />
                        </motion.div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Prediction History Table */}
            <Card className="border-gray-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="text-sm flex items-center gap-2">
                      <History className="w-4 h-4 text-emerald-600" />
                      Prediction History
                    </CardTitle>
                    <CardDescription className="text-xs">WIN / MISS tracking</CardDescription>
                  </div>
                  <Badge variant="outline" className="border-emerald-300 text-emerald-600 text-xs">
                    Total: {history.length}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="px-4 pb-4">
                {history.length === 0 ? (
                  <div className="text-center py-8 text-gray-500 text-sm">
                    Enter numbers to see prediction history
                  </div>
                ) : (
                  <ScrollArea className="max-h-96">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-white z-10">
                        <tr className="border-b border-gray-200">
                          <th className="text-left py-2 px-2 text-gray-500 font-medium text-xs w-10">#</th>
                          <th className="text-left py-2 px-2 text-gray-500 font-medium text-xs">Result</th>
                          <th className="text-center py-2 px-2 text-gray-500 font-medium text-xs w-16">Score</th>
                          <th className="text-center py-2 px-2 text-gray-500 font-medium text-xs w-14">Trig</th>
                          <th className="text-center py-2 px-2 text-gray-500 font-medium text-xs w-14">Total</th>
                          <th className="text-left py-2 px-2 text-gray-500 font-medium text-xs">Explanation</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...history].reverse().map((entry) => {
                          const rowBg = entry.isWin ? 'bg-green-600' : 'bg-red-600';
                          const textColor = 'text-white';
                          const isExcludedHit = entry.hitExcludedNumber === true;
                          const entryScore = entry.score ?? 0;
                          const scoreDelta = entry.scoreDelta ?? (entry.isWin ? 1 : -1);
                          return (
                            <motion.tr
                              key={entry.uniqueId}
                              initial={{ opacity: 0, x: -10 }}
                              animate={{ opacity: 1, x: 0 }}
                              className={`border-b ${entry.isWin ? 'border-green-500' : isExcludedHit ? 'border-orange-400' : 'border-red-500'} ${isExcludedHit ? 'bg-orange-600' : rowBg}`}
                            >
                              <td className={`py-1.5 px-2 text-xs font-medium ${textColor} opacity-80`}>{entry.uniqueId}</td>
                              <td className="py-1.5 px-2">
                                <span className="inline-flex items-center gap-1 text-xs font-bold text-white">
                                  {entry.isWin ? (
                                    <CheckCircle2 className="w-3 h-3 text-white" />
                                  ) : (
                                    <XCircle className="w-3 h-3 text-white" />
                                  )}
                                  <span className="text-white">
                                    {entry.result}
                                  </span>
                                  {isExcludedHit && (
                                    <span className="ml-1 px-1.5 py-0.5 bg-orange-800 text-orange-100 rounded text-[9px] font-bold">
                                      removed num
                                    </span>
                                  )}
                                </span>
                              </td>
                              <td className="text-center py-1.5 px-2">
                                <span className={`inline-flex flex-col items-center justify-center leading-none`}>
                                  <span className={`text-xs font-bold ${scoreDelta > 0 ? 'text-emerald-200' : 'text-rose-200'}`}>
                                    {scoreDelta > 0 ? `+${scoreDelta}` : scoreDelta}
                                  </span>
                                  <span className="text-[10px] font-semibold text-white opacity-90 mt-0.5">
                                    {entryScore > 0 ? `+${entryScore}` : entryScore}
                                  </span>
                                </span>
                              </td>
                              <td className="text-center py-1.5 px-2">
                                <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-bold text-white ${
                                  entry.triggerNumber === 0 ? 'bg-green-800' : isRed(entry.triggerNumber) ? 'bg-red-800' : 'bg-zinc-800'
                                }`}>
                                  {entry.triggerNumber}
                                </span>
                              </td>
                              <td className={`text-center py-1.5 px-2 text-xs ${textColor} opacity-80`}>{entry.totalNumber}</td>
                              <td className={`py-1.5 px-2 text-xs ${textColor} opacity-90 truncate max-w-[200px]`}>
                                {entry.explanation}
                                {isExcludedHit && entry.combinedSource && (
                                  <span className="ml-1 text-orange-200 text-[9px]">
                                    [{entry.combinedSource}]
                                  </span>
                                )}
                              </td>
                            </motion.tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </ScrollArea>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* ---- STATISTICS TAB ---- */}
          <TabsContent value="statistics" className="space-y-4">
            {/* All-Time Persistent Stats */}
            {persistentStats && (
              <Card className="border-teal-200 shadow-sm">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-teal-600" />
                    All-Time Statistics
                    <Badge className="text-[10px] bg-teal-100 text-teal-700 border border-teal-300 ml-auto">
                      Persistent
                    </Badge>
                  </CardTitle>
                  <CardDescription className="text-xs">Cumulative statistics across all sessions — saved to database</CardDescription>
                </CardHeader>
                <CardContent className="px-4 pb-4">
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                    <div className="bg-teal-50 rounded-lg p-2 text-center">
                      <p className="text-lg font-bold text-teal-700">{persistentStats.totalSpins}</p>
                      <p className="text-[9px] text-teal-600">Total Spins</p>
                    </div>
                    <div className="bg-emerald-50 rounded-lg p-2 text-center">
                      <p className="text-lg font-bold text-emerald-700">{persistentStats.totalPredictions}</p>
                      <p className="text-[9px] text-emerald-600">Total Predictions</p>
                    </div>
                    <div className="bg-amber-50 rounded-lg p-2 text-center">
                      <p className="text-lg font-bold text-amber-700">{(persistentStats.globalWinRate * 100).toFixed(1)}%</p>
                      <p className="text-[9px] text-amber-600">Global Win Rate</p>
                    </div>
                    <div className="bg-purple-50 rounded-lg p-2 text-center">
                      <p className="text-lg font-bold text-purple-700">{persistentStats.totalPatternsLearned}</p>
                      <p className="text-[9px] text-purple-600">Patterns Learned</p>
                    </div>
                    <div className="bg-orange-50 rounded-lg p-2 text-center">
                      <p className="text-lg font-bold text-orange-700">{persistentStats.totalMissPatterns}</p>
                      <p className="text-[9px] text-orange-600">Miss Patterns</p>
                    </div>
                    <div className="bg-rose-50 rounded-lg p-2 text-center">
                      <p className="text-sm font-bold text-rose-700">{persistentStats.bestSystem || '—'}</p>
                      <p className="text-[9px] text-rose-600">Best System</p>
                    </div>
                  </div>
                  {historicalSpinsLoaded > 0 && (
                    <div className="mt-2 flex items-center gap-2 bg-teal-50 rounded-md p-2">
                      <Timer className="w-3 h-3 text-teal-600 shrink-0" />
                      <span className="text-[10px] text-teal-700">
                        Includes {historicalSpinsLoaded} historical spins loaded from previous sessions
                      </span>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Dozen Distribution */}
            <Card className="border-gray-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-emerald-600" />
                  Dozen Distribution
                </CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-3">
                {[1, 2, 3].map(d => {
                  const count = dozenDistribution[d] || 0;
                  const pct = totalDozenSpins > 0 ? (count / totalDozenSpins) * 100 : 0;
                  return (
                    <div key={d} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium">
                          <DozenBadge dozen={d} size="sm" />
                          <span className="ml-2 text-gray-600">{dozenLabel(d)}</span>
                        </span>
                        <span className="text-gray-500">{count} ({pct.toFixed(1)}%)</span>
                      </div>
                      <div className="relative h-3 bg-gray-100 rounded-full overflow-hidden">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${pct}%` }}
                          transition={{ duration: 0.5, ease: 'easeOut' }}
                          className={`absolute inset-y-0 left-0 rounded-full ${dozenColorSolid(d)}`}
                        />
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>

            {/* AI Accuracy Target */}
            <Card className="border-gray-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Target className="w-4 h-4 text-amber-600" />
                  AI Accuracy Target
                </CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <div className="flex items-center justify-center py-4">
                  <div className="text-center">
                    <motion.p
                      key={winRatePercent}
                      initial={{ scale: 0.8 }}
                      animate={{ scale: 1 }}
                      className={`text-5xl font-black ${
                        parseFloat(winRatePercent) >= 66.6 ? 'text-emerald-600'
                        : parseFloat(winRatePercent) >= 50 ? 'text-amber-600'
                        : 'text-rose-600'
                      }`}
                    >
                      {winRatePercent}%
                    </motion.p>
                    <p className="text-xs text-gray-500 mt-2">Target: 66.6%+ (2-dozen coverage)</p>
                    <div className="mt-3 flex items-center justify-center gap-4 text-xs">
                      <span className="text-emerald-600 font-medium">
                        <CheckCircle2 className="w-3 h-3 inline mr-1" />
                        {stats.combined.correct} Wins
                      </span>
                      <span className="text-rose-600 font-medium">
                        <XCircle className="w-3 h-3 inline mr-1" />
                        {stats.combined.total - stats.combined.correct} Losses
                      </span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* System Comparison */}
            <Card className="border-gray-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Gauge className="w-4 h-4 text-emerald-600" />
                  System Comparison
                </CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <ScrollArea className="max-h-64">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-white">
                      <tr className="border-b border-gray-200">
                        <th className="text-left py-2 px-2 text-xs font-medium text-gray-500">System</th>
                        <th className="text-center py-2 px-2 text-xs font-medium text-gray-500">Total</th>
                        <th className="text-center py-2 px-2 text-xs font-medium text-gray-500">Correct</th>
                        <th className="text-center py-2 px-2 text-xs font-medium text-gray-500">Win Rate</th>
                        <th className="text-center py-2 px-2 text-xs font-medium text-gray-500">Streak</th>
                        <th className="text-center py-2 px-2 text-xs font-medium text-gray-500">Best</th>
                      </tr>
                    </thead>
                    <tbody>
                      {([
                        { name: 'Combined', stat: stats.combined, color: 'bg-emerald-500' },
                        { name: 'System 1', stat: stats.system1, color: 'bg-emerald-400' },
                        { name: 'System 2', stat: stats.system2, color: 'bg-amber-400' },
                        { name: 'System 3', stat: stats.system3, color: 'bg-rose-400' },
                      ]).map(row => (
                        <tr key={row.name} className="border-b border-gray-100">
                          <td className="py-2 px-2 text-xs font-medium">
                            <span className={`inline-block w-2 h-2 rounded-full ${row.color} mr-1.5`} />
                            {row.name}
                          </td>
                          <td className="text-center py-2 px-2 text-xs">{row.stat.total}</td>
                          <td className="text-center py-2 px-2 text-xs">{row.stat.correct}</td>
                          <td className="text-center py-2 px-2 text-xs font-bold">
                            {row.stat.total > 0 ? ((row.stat.correct / row.stat.total) * 100).toFixed(1) + '%' : '—'}
                          </td>
                          <td className="text-center py-2 px-2 text-xs">{row.stat.streak}</td>
                          <td className="text-center py-2 px-2 text-xs font-medium text-amber-600">{row.stat.bestStreak}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* ---- AI SYSTEMS TAB ---- */}
          <TabsContent value="systems" className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
              {/* Bayesian Engine */}
              <AISystemCard
                icon={Brain}
                title="Bayesian Engine"
                metric={`Evidence: ${bayesianEvidence} observations`}
                status={bayesianEvidence >= 5 ? 'Active' : 'Warming Up'}
                statusColor={bayesianEvidence >= 5 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}
              />
              {/* Markov Chain */}
              <AISystemCard
                icon={Waves}
                title="Markov Chain"
                metric={`${totalSpins} transitions tracked`}
                status={totalSpins >= 3 ? 'Active' : 'Waiting'}
                statusColor={totalSpins >= 3 ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-500'}
              />
              {/* Gap Analyzer */}
              <AISystemCard
                icon={Filter}
                title="Gap Analyzer"
                metric={`Coldest: D${[1,2,3].sort((a,b) => (dozenDistribution[b]||0) - (dozenDistribution[a]||0))[2] || '-'}`}
                status={totalSpins >= 5 ? 'Active' : 'Waiting'}
                statusColor={totalSpins >= 5 ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-500'}
              />
              {/* Oscillation Detector */}
              <AISystemCard
                icon={Activity}
                title="Oscillation Detector"
                metric="AB/ABA/ABAB patterns"
                status={oscillationDetected ? 'Detected' : 'Scanning'}
                statusColor={oscillationDetected ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-500'}
              />
              {/* Chi-Square */}
              <AISystemCard
                icon={BarChart3}
                title="Chi-Square Test"
                metric="Goodness of fit analysis"
                status={chiSquareSignificant ? 'Significant' : 'Normal'}
                statusColor={chiSquareSignificant ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-500'}
              />
              {/* Entropy */}
              <AISystemCard
                icon={Eye}
                title="Entropy Analyzer"
                metric={`Score: ${entropyScore.toFixed(3)} bits`}
                status={
                  entropyScore < 1.1 ? 'Low Noise'
                  : entropyScore < 1.4 ? 'Medium'
                  : 'High Noise'
                }
                statusColor={
                  entropyScore < 1.1 ? 'bg-emerald-100 text-emerald-700'
                  : entropyScore < 1.4 ? 'bg-amber-100 text-amber-700'
                  : 'bg-rose-100 text-rose-700'
                }
              />
              {/* Meta-Learner */}
              <AISystemCard
                icon={Sparkles}
                title="Meta-Learner"
                metric={`Best: ${metaBestSystem}`}
                status={totalSpins >= 10 ? 'Learning' : 'Collecting'}
                statusColor={totalSpins >= 10 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}
              />
              {/* Anomaly Detector */}
              <AISystemCard
                icon={AlertCircle}
                title="Anomaly Detector"
                metric="Performance monitoring"
                status={anomalyDetected ? 'ANOMALY' : 'Normal'}
                statusColor={anomalyDetected ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}
              />
            </div>

            {/* Additional System Info */}
            <Card className="border-gray-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Shield className="w-4 h-4 text-emerald-600" />
                  All 19 Active Systems
                </CardTitle>
                <CardDescription className="text-xs">Complete AI prediction subsystem list</CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {[
                    { name: 'BEEM Pattern System', active: true },
                    { name: 'Two-Dozen Pattern', active: true },
                    { name: 'Same-Dozen Pattern', active: true },
                    { name: 'Deep4 Pattern System', active: true },
                    { name: '1st Order Markov Chain', active: totalSpins >= 2 },
                    { name: '2nd Order Markov Chain', active: totalSpins >= 3 },
                    { name: 'Bayesian Inference', active: bayesianEvidence >= 5 },
                    { name: 'Gap Analysis Engine', active: totalSpins >= 3 },
                    { name: 'Streak Detection', active: totalSpins >= 3 },
                    { name: 'Oscillation Detector', active: totalSpins >= 4 },
                    { name: 'Chi-Square Test', active: totalSpins >= 10 },
                    { name: 'Meta-Learner', active: totalSpins >= 5 },
                    { name: 'Ensemble Fusion (Borda)', active: totalSpins >= 3 },
                    { name: 'Entropy Filter', active: totalSpins >= 3 },
                    { name: 'Confidence Calibrator', active: totalSpins >= 5 },
                    { name: 'Anomaly Detector', active: totalSpins >= 10 },
                    { name: 'Noise Reduction Filter', active: totalSpins >= 5 },
                    { name: 'EMA Weights', active: totalSpins >= 2 },
                    { name: 'Recovery Mode', active: totalSpins >= 3 },
                  ].map((sys, idx) => (
                    <div key={idx} className="flex items-center gap-2 py-1 px-2 rounded text-xs">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${sys.active ? 'bg-emerald-500' : 'bg-gray-300'}`} />
                      <span className={sys.active ? 'text-gray-700 font-medium' : 'text-gray-400'}>
                        {sys.name}
                      </span>
                      {sys.active ? (
                        <CheckCircle2 className="w-3 h-3 text-emerald-500 ml-auto shrink-0" />
                      ) : (
                        <Minus className="w-3 h-3 text-gray-300 ml-auto shrink-0" />
                      )}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* ===== 100+ AI Systems Registry ===== */}
            <Card className="border-violet-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-violet-600" />
                  100+ AI Systems Registry
                  {aiSystems && (
                    <Badge className="text-[10px] bg-violet-100 text-violet-700 border border-violet-300 ml-auto">
                      {aiSystems.length} Systems
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription className="text-xs">
                  সম্পূর্ণ AI সিস্টেম রেজিস্ট্রি — Bayesian, Markov, Pattern, ML, Ensemble, Adaptive, Entropy, Meta সহ ১২টি ক্যাটাগরিতে। যেগুলো <span className="text-emerald-600 font-medium">🟢 Active</span> সেগুলো এখন চলছে, বাকিগুলো learning/analysis-এ সাহায্য করে।
                </CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-3">
                {!aiSystems ? (
                  <Button
                    onClick={loadAISystems}
                    disabled={aiSystemsLoading}
                    className="w-full bg-violet-600 hover:bg-violet-700 text-white"
                    size="sm"
                  >
                    {aiSystemsLoading ? (
                      <>
                        <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-2" />
                        লোড হচ্ছে...
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5 mr-1.5" />
                        ১০০+ AI Systems দেখুন
                      </>
                    )}
                  </Button>
                ) : (
                  <>
                    {/* Stats summary */}
                    <div className="grid grid-cols-3 gap-2">
                      {(() => {
                        const active = aiSystems.filter(s => s.active).length;
                        const learning = aiSystems.filter(s => s.learnFromOutcome).length;
                        return [
                          { label: 'মোট', value: aiSystems.length, color: 'text-violet-700 bg-violet-50' },
                          { label: 'Active', value: active, color: 'text-emerald-700 bg-emerald-50' },
                          { label: 'Self-Learning', value: learning, color: 'text-amber-700 bg-amber-50' },
                        ].map(s => (
                          <div key={s.label} className={`rounded-lg p-2 text-center ${s.color}`}>
                            <div className="text-lg font-bold">{s.value}</div>
                            <div className="text-[10px] font-medium">{s.label}</div>
                          </div>
                        ));
                      })()}
                    </div>

                    {/* Grouped by category */}
                    <ScrollArea className="h-96 rounded-lg border border-violet-100">
                      <div className="p-3 space-y-3">
                        {Object.entries(
                          aiSystems.reduce((acc, sys) => {
                            if (!acc[sys.category]) acc[sys.category] = [];
                            acc[sys.category].push(sys);
                            return acc;
                          }, {} as Record<string, AISystemEntry[]>)
                        ).map(([category, systems]) => (
                          <div key={category} className="space-y-1.5">
                            <div className="flex items-center gap-2 sticky top-0 bg-white/95 backdrop-blur py-1 z-10">
                              <h4 className="text-xs font-semibold text-violet-800">{category}</h4>
                              <Badge className="text-[9px] bg-violet-100 text-violet-600 border border-violet-200">
                                {systems.length}
                              </Badge>
                            </div>
                            <div className="space-y-1">
                              {systems.map(sys => (
                                <div
                                  key={sys.id}
                                  className="flex items-start gap-2 p-2 rounded-md hover:bg-violet-50/50 transition-colors"
                                >
                                  <span className="text-[9px] font-mono text-gray-400 mt-0.5 shrink-0">{sys.id}</span>
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="text-xs font-medium text-gray-800">{sys.name}</span>
                                      {sys.active && (
                                        <span className="text-[9px] text-emerald-600" title="Active">🟢</span>
                                      )}
                                      {sys.learnFromOutcome && (
                                        <span className="text-[9px] text-amber-600" title="Learns from outcomes">🧠</span>
                                      )}
                                      <Badge
                                        className={`text-[8px] px-1 py-0 ${
                                          sys.complexity === 'Core' ? 'bg-blue-100 text-blue-700' :
                                          sys.complexity === 'Advanced' ? 'bg-cyan-100 text-cyan-700' :
                                          sys.complexity === 'Expert' ? 'bg-purple-100 text-purple-700' :
                                          'bg-rose-100 text-rose-700'
                                        }`}
                                      >
                                        {sys.complexity}
                                      </Badge>
                                    </div>
                                    <p className="text-[10px] text-gray-500 leading-tight mt-0.5">{sys.description}</p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </ScrollArea>

                    <Button
                      onClick={loadAISystems}
                      variant="outline"
                      size="sm"
                      className="w-full text-xs"
                    >
                      <RefreshCw className="w-3 h-3 mr-1.5" />
                      রিফ্রেশ করুন
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* ---- LEARNING TAB ---- */}
          <TabsContent value="learning" className="space-y-4">
            {/* Session vs Database Comparison */}
            <Card className="border-teal-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Link2 className="w-4 h-4 text-teal-600" />
                  Session vs Database Comparison
                  {historicalSpinsLoaded > 0 && (
                    <Badge className="text-[10px] bg-teal-100 text-teal-700 border border-teal-300 ml-auto">
                      Cross-Session Learning Active
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription className="text-xs">Compare current session data with all-time database totals</CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <div className="grid grid-cols-2 gap-4">
                  {/* Session Column */}
                  <div className="space-y-2">
                    <div className="text-center">
                      <Badge className="text-[10px] bg-emerald-100 text-emerald-700 border border-emerald-200">
                        Current Session
                      </Badge>
                    </div>
                    <div className="bg-emerald-50 rounded-lg p-3 text-center">
                      <p className="text-2xl font-bold text-emerald-700">{totalSpins}</p>
                      <p className="text-[10px] text-emerald-600">Session Spins</p>
                    </div>
                    <div className="bg-emerald-50 rounded-lg p-2 text-center">
                      <p className="text-sm font-bold text-emerald-700">{stats.combined.total}</p>
                      <p className="text-[10px] text-emerald-600">Session Predictions</p>
                    </div>
                    <div className="bg-emerald-50 rounded-lg p-2 text-center">
                      <p className="text-sm font-bold text-emerald-700">{stats.combined.correct}</p>
                      <p className="text-[10px] text-emerald-600">Session Wins</p>
                    </div>
                    <div className="bg-emerald-50 rounded-lg p-2 text-center">
                      <p className="text-sm font-bold text-emerald-700">
                        {stats.combined.total > 0 ? ((stats.combined.correct / stats.combined.total) * 100).toFixed(1) + '%' : '—'}
                      </p>
                      <p className="text-[10px] text-emerald-600">Session Win Rate</p>
                    </div>
                  </div>
                  {/* Database Column */}
                  <div className="space-y-2">
                    <div className="text-center">
                      <Badge className="text-[10px] bg-purple-100 text-purple-700 border border-purple-200">
                        All Time (DB)
                      </Badge>
                    </div>
                    <div className="bg-purple-50 rounded-lg p-3 text-center">
                      <p className="text-2xl font-bold text-purple-700">{persistentStats?.totalSpins ?? 0}</p>
                      <p className="text-[10px] text-purple-600">Total Database Spins</p>
                    </div>
                    <div className="bg-purple-50 rounded-lg p-2 text-center">
                      <p className="text-sm font-bold text-purple-700">{persistentStats?.totalPredictions ?? 0}</p>
                      <p className="text-[10px] text-purple-600">Total Predictions</p>
                    </div>
                    <div className="bg-purple-50 rounded-lg p-2 text-center">
                      <p className="text-sm font-bold text-purple-700">{persistentStats?.totalWins ?? 0}</p>
                      <p className="text-[10px] text-purple-600">Total Wins</p>
                    </div>
                    <div className="bg-purple-50 rounded-lg p-2 text-center">
                      <p className="text-sm font-bold text-purple-700">
                        {persistentStats ? (persistentStats.globalWinRate * 100).toFixed(1) + '%' : '—'}
                      </p>
                      <p className="text-[10px] text-purple-600">Global Win Rate</p>
                    </div>
                  </div>
                </div>
                {/* Historical spins loaded indicator */}
                {historicalSpinsLoaded > 0 && (
                  <div className="mt-3 bg-teal-50 rounded-lg p-2 flex items-center gap-2">
                    <Database className="w-4 h-4 text-teal-600 shrink-0" />
                    <span className="text-[10px] text-teal-700 font-medium">
                      {historicalSpinsLoaded} historical spins loaded into engine — Cross-Session Learning is active
                    </span>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Persistent Stats */}
            <Card className="border-purple-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Database className="w-4 h-4 text-purple-600" />
                  Persistent Database Stats
                  <Badge className="text-[10px] bg-purple-100 text-purple-700 border border-purple-200 ml-auto">
                    Survives Restart
                  </Badge>
                </CardTitle>
                <CardDescription className="text-xs">All data saved to Supabase cloud database — survives server restart & new sessions</CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4">
                {persistentStats ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div className="bg-purple-50 rounded-lg p-3 text-center">
                      <p className="text-2xl font-bold text-purple-700">{persistentStats.totalSpins}</p>
                      <p className="text-[10px] text-purple-600">All-Time Spins</p>
                    </div>
                    <div className="bg-emerald-50 rounded-lg p-3 text-center">
                      <p className="text-2xl font-bold text-emerald-700">{persistentStats.totalWins}</p>
                      <p className="text-[10px] text-emerald-600">All-Time Wins</p>
                    </div>
                    <div className="bg-rose-50 rounded-lg p-3 text-center">
                      <p className="text-2xl font-bold text-rose-700">{persistentStats.totalMisses}</p>
                      <p className="text-[10px] text-rose-600">All-Time Misses</p>
                    </div>
                    <div className="bg-amber-50 rounded-lg p-3 text-center">
                      <p className="text-2xl font-bold text-amber-700">{(persistentStats.globalWinRate * 100).toFixed(1)}%</p>
                      <p className="text-[10px] text-amber-600">Global Win Rate</p>
                    </div>
                    <div className="bg-blue-50 rounded-lg p-3 text-center">
                      <p className="text-2xl font-bold text-blue-700">{persistentStats.totalPatternsLearned}</p>
                      <p className="text-[10px] text-blue-600">Patterns Learned</p>
                    </div>
                    <div className="bg-orange-50 rounded-lg p-3 text-center">
                      <p className="text-2xl font-bold text-orange-700">{persistentStats.totalMissPatterns}</p>
                      <p className="text-[10px] text-orange-600">Miss Patterns Tracked</p>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-4 text-gray-400 text-sm">
                    Enter numbers to start building persistent learning data
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Miss Prevention System */}
            <Card className="border-orange-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-orange-600" />
                  Miss Pattern Prevention
                  <Badge className="text-[10px] bg-orange-100 text-orange-700 border border-orange-200 ml-auto">
                    Learns from Mistakes
                  </Badge>
                </CardTitle>
                <CardDescription className="text-xs">AI analyzes WHY misses happen and generates rules to prevent them</CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-3">
                {learningInsights ? (
                  <>
                    {/* Dozen Blacklist/Boost */}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="bg-rose-50 rounded-lg p-3">
                        <p className="text-[10px] font-bold text-rose-600 uppercase mb-2">Dozens to AVOID</p>
                        {learningInsights.dozenBlacklist.length > 0 ? (
                          <div className="flex gap-2">
                            {learningInsights.dozenBlacklist.map(d => (
                              <span key={d} className="px-3 py-1.5 rounded-lg bg-rose-200 text-rose-800 text-sm font-bold">D{d}</span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-rose-400">No blacklist yet</p>
                        )}
                      </div>
                      <div className="bg-emerald-50 rounded-lg p-3">
                        <p className="text-[10px] font-bold text-emerald-600 uppercase mb-2">Dozens to BOOST</p>
                        {learningInsights.dozenBoost.length > 0 ? (
                          <div className="flex gap-2">
                            {learningInsights.dozenBoost.map(d => (
                              <span key={d} className="px-3 py-1.5 rounded-lg bg-emerald-200 text-emerald-800 text-sm font-bold">D{d}</span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-emerald-400">No boost yet</p>
                        )}
                      </div>
                    </div>

                    {/* Confidence Adjustment */}
                    <div className="bg-gray-50 rounded-lg p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-gray-600 font-medium">Confidence Adjustment</span>
                        <span className={`text-sm font-bold ${learningInsights.confidenceAdjustment < 0 ? 'text-rose-600' : learningInsights.confidenceAdjustment > 0 ? 'text-emerald-600' : 'text-gray-600'}`}>
                          {learningInsights.confidenceAdjustment > 0 ? '+' : ''}{(learningInsights.confidenceAdjustment * 100).toFixed(0)}%
                        </span>
                      </div>
                      <p className="text-[10px] text-gray-500 mt-1">
                        {learningInsights.confidenceAdjustment < -0.05 ? 'Losing streak — AI is being more cautious' : learningInsights.confidenceAdjustment > 0.05 ? 'Winning trend — AI confidence boosted' : 'Normal confidence levels'}
                      </p>
                    </div>

                    {/* Prevention Rules */}
                    {learningInsights.preventionRules.length > 0 && (
                      <div className="bg-orange-50 rounded-lg p-3">
                        <p className="text-[10px] font-bold text-orange-600 uppercase mb-2">Active Prevention Rules</p>
                        <div className="space-y-2">
                          {learningInsights.preventionRules.map((rule, idx) => (
                            <div key={idx} className="bg-white rounded-md p-2 text-xs">
                              <div className="flex items-center justify-between mb-1">
                                <span className="font-medium text-orange-700">Rule #{idx + 1}</span>
                                <Badge className="text-[9px] bg-orange-100 text-orange-700">{(rule.confidence * 100).toFixed(0)}% conf</Badge>
                              </div>
                              <p className="text-[10px] text-gray-600">IF: {rule.condition}</p>
                              <p className="text-[10px] text-orange-700 font-medium">THEN: {rule.action}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Stats summary */}
                    <div className="flex gap-3 text-center">
                      <div className="flex-1 bg-purple-50 rounded-lg p-2">
                        <p className="text-lg font-bold text-purple-700">{learningInsights.totalPatterns}</p>
                        <p className="text-[10px] text-purple-600">Patterns</p>
                      </div>
                      <div className="flex-1 bg-orange-50 rounded-lg p-2">
                        <p className="text-lg font-bold text-orange-700">{learningInsights.totalMissPatterns}</p>
                        <p className="text-[10px] text-orange-600">Miss Types</p>
                      </div>
                      <div className="flex-1 bg-blue-50 rounded-lg p-2">
                        <p className="text-lg font-bold text-blue-700">{learningInsights.preventionRules.length}</p>
                        <p className="text-[10px] text-blue-600">Rules</p>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="text-center py-4 text-gray-400 text-sm">
                    Enter numbers to start learning from patterns
                  </div>
                )}
              </CardContent>
            </Card>

            {/* How It Works */}
            <Card className="border-gray-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-gray-600" />
                  How Learning Works
                </CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <div className="space-y-2 text-xs text-gray-600">
                  <div className="flex gap-2 items-start">
                    <span className="bg-emerald-100 text-emerald-700 rounded-full w-5 h-5 flex items-center justify-center text-[10px] font-bold shrink-0">1</span>
                    <p><strong>Save</strong> — Each spin & prediction permanently saved to Supabase cloud database</p>
                  </div>
                  <div className="flex gap-2 items-start">
                    <span className="bg-amber-100 text-amber-700 rounded-full w-5 h-5 flex items-center justify-center text-[10px] font-bold shrink-0">2</span>
                    <p><strong>Track</strong> — When prediction MISS, AI records: which context, which pattern, why it failed</p>
                  </div>
                  <div className="flex gap-2 items-start">
                    <span className="bg-orange-100 text-orange-700 rounded-full w-5 h-5 flex items-center justify-center text-[10px] font-bold shrink-0">3</span>
                    <p><strong>Analyze</strong> — Miss patterns analyzed to generate Prevention Rules</p>
                  </div>
                  <div className="flex gap-2 items-start">
                    <span className="bg-rose-100 text-rose-700 rounded-full w-5 h-5 flex items-center justify-center text-[10px] font-bold shrink-0">4</span>
                    <p><strong>Prevent</strong> — Same context again? AI knows which dozens to AVOID and BOOST</p>
                  </div>
                  <div className="flex gap-2 items-start">
                    <span className="bg-purple-100 text-purple-700 rounded-full w-5 h-5 flex items-center justify-center text-[10px] font-bold shrink-0">5</span>
                    <p><strong>Persist</strong> — Server restart or new session? Database remembers everything</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* ---- SETTINGS TAB ---- */}
          <TabsContent value="settings" className="space-y-4">
            {/* Data Management — date-range delete */}
            <Card className="border-rose-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-rose-600" />
                  Data Management (তারিখ অনুযায়ী মুছুন)
                  <Badge className="text-[10px] bg-rose-100 text-rose-700 border border-rose-300 ml-auto">
                    SQLite
                  </Badge>
                </CardTitle>
                <CardDescription className="text-xs">
                  নির্দিষ্ট তারিখের ব্যবধানের সব data (spin, prediction, history, pattern, miss) মুছে ফেলুন। <strong>Refresh-এ data মুছবে না</strong> — শুধু এই বোতাম থেকেই।
                </CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="del-start" className="text-xs font-medium text-rose-700">শুরুর তারিখ (From)</Label>
                    <Input
                      id="del-start"
                      type="date"
                      value={deleteStartDate}
                      onChange={(e) => setDeleteStartDate(e.target.value)}
                      className="text-sm"
                      disabled={deletingData}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="del-end" className="text-xs font-medium text-rose-700">শেষ তারিখ (To)</Label>
                    <Input
                      id="del-end"
                      type="date"
                      value={deleteEndDate}
                      onChange={(e) => setDeleteEndDate(e.target.value)}
                      className="text-sm"
                      disabled={deletingData}
                    />
                  </div>
                </div>

                {deleteResult && (
                  <Alert className={deleteResult.type === 'success' ? 'border-emerald-300 bg-emerald-50' : 'border-rose-300 bg-rose-50'}>
                    <AlertCircle className="w-4 h-4" />
                    <AlertDescription className="text-xs">{deleteResult.text}</AlertDescription>
                  </Alert>
                )}

                {!deleteConfirmOpen ? (
                  <Button
                    onClick={() => {
                      if (!deleteStartDate || !deleteEndDate) {
                        setDeleteResult({ type: 'error', text: 'অনুগ্রহ করে শুরু ও শেষ তারিখ দিন' });
                        return;
                      }
                      if (deleteStartDate > deleteEndDate) {
                        setDeleteResult({ type: 'error', text: 'শুরুর তারিখ শেষের তারিখের আগে হতে হবে' });
                        return;
                      }
                      setDeleteConfirmOpen(true);
                    }}
                    disabled={deletingData || !deleteStartDate || !deleteEndDate}
                    className="w-full bg-rose-600 hover:bg-rose-700 text-white"
                    size="sm"
                  >
                    <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                    {deletingData ? 'মুছে ফেলা হচ্ছে...' : 'এই তারিখের data মুছুন'}
                  </Button>
                ) : (
                  <div className="space-y-2 p-3 bg-rose-50 border border-rose-300 rounded-lg">
                    <p className="text-xs font-medium text-rose-800">
                      ⚠️ নিশ্চিত করুন: <strong>{deleteStartDate}</strong> থেকে <strong>{deleteEndDate}</strong> পর্যন্ত সব spin/prediction/history স্থায়ীভাবে মুছে যাবে। এটা ফেরানো যাবে না।
                    </p>
                    <div className="flex gap-2">
                      <Button
                        onClick={handleDeleteDataByDateRange}
                        disabled={deletingData}
                        className="flex-1 bg-rose-600 hover:bg-rose-700 text-white"
                        size="sm"
                      >
                        {deletingData ? (
                          <>
                            <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-1.5" />
                            মুছছি...
                          </>
                        ) : (
                          <>হ্যাঁ, মুছে ফেলো</>
                        )}
                      </Button>
                      <Button
                        onClick={() => setDeleteConfirmOpen(false)}
                        disabled={deletingData}
                        variant="outline"
                        size="sm"
                        className="flex-1"
                      >
                        বাতিল
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* ===== SAVED RANGES + PERSISTENT DELETE + API SECRETS ===== */}
            <Card className="border-purple-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-purple-600" />
                  Saved Date Range + API Delete (Persistent)
                  <Button variant="ghost" size="sm" className="ml-auto h-7 text-xs" onClick={() => { refreshSavedRanges(); refreshDeleteSecrets(); }}>
                    <RefreshCw className="w-3 h-3 mr-1" /> Load
                  </Button>
                </CardTitle>
                <CardDescription className="text-xs">
                  তারিখ সেভ করুন (date-to-date বা date-to-now)। একবার সেভ করলে বারবার range select করতে হবে না — শুধু <strong>Delete</strong> বোতামে ক্লিক করলেই মুছবে। এছাড়া <strong>API secret</strong> তৈরি করে বাইরে থেকেও call করে data মুছতে পারবেন।
                </CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-4">
                {rangeDeleteMsg && (
                  <Alert className={`py-2 ${rangeDeleteMsg.type === 'success' ? 'border-green-500 bg-green-50 dark:bg-green-950/20' : rangeDeleteMsg.type === 'error' ? 'border-red-500 bg-red-50 dark:bg-red-950/20' : 'border-purple-500 bg-purple-50 dark:bg-purple-950/20'}`}>
                    <AlertDescription className="text-xs">{rangeDeleteMsg.text}</AlertDescription>
                  </Alert>
                )}

                {/* === Save a new date range === */}
                <div className="space-y-2 p-3 rounded-lg border border-purple-200 bg-purple-50/40 dark:bg-purple-950/10">
                  <p className="text-xs font-semibold text-purple-700 dark:text-purple-300">১. নতুন তারিখ সেভ করুন</p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <Label className="text-[10px] text-muted-foreground">Label (ঐচ্ছিক)</Label>
                      <Input value={newRangeLabel} onChange={(e) => setNewRangeLabel(e.target.value)} placeholder="যেমন: গত সপ্তাহ" className="h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-[10px] text-muted-foreground">From (তারিখ)</Label>
                      <Input type="date" value={newRangeStart} onChange={(e) => setNewRangeStart(e.target.value)} className="h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-[10px] text-muted-foreground">To (তারিখ বা 'now')</Label>
                      <Input type="text" value={newRangeEnd} onChange={(e) => setNewRangeEnd(e.target.value)} placeholder="now বা yyyy-mm-dd" className="h-8 text-xs" />
                    </div>
                  </div>
                  <p className="text-[10px] text-muted-foreground">'now' দিলে যেকোনো সময় Delete ক্লিক করলে সেই মুহূর্ত পর্যন্ত data মুছবে।</p>
                  <Button size="sm" onClick={handleSaveRange} className="bg-purple-600 hover:bg-purple-700 text-white">
                    <Clipboard className="w-3.5 h-3.5 mr-1.5" /> Save Range
                  </Button>
                </div>

                {/* === Saved ranges list with persistent delete buttons === */}
                {savedRanges.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-purple-700 dark:text-purple-300">২. সেভ করা Range — যেকোনো সময় Delete ক্লিক করুন</p>
                    <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scroll pr-1">
                      {savedRanges.map((r) => (
                        <div key={r.id} className="flex items-center gap-2 p-2 rounded-md border border-purple-200 bg-white dark:bg-gray-900 text-xs">
                          <div className="flex-1 min-w-0">
                            <p className="font-semibold truncate">{r.label}</p>
                            <p className="text-[10px] text-muted-foreground">{r.startDate} → {r.endDate === 'now' ? 'এখন (now)' : r.endDate}</p>
                          </div>
                          <Button
                            size="sm"
                            onClick={() => handleDeleteBySavedRange(r.id)}
                            disabled={deletingData}
                            className="h-7 px-3 text-[10px] bg-rose-600 hover:bg-rose-700 text-white"
                          >
                            {deletingData ? <><div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-1" /> মুছছি...</> : <><Trash2 className="w-3 h-3 mr-1" /> Delete</>}
                          </Button>
                          <Button variant="ghost" size="sm" className="h-7 px-2 text-[10px] text-muted-foreground" onClick={() => handleDeleteSavedRange(r.id)}>
                            <X className="w-3 h-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* === Generate API secret === */}
                <div className="space-y-2 p-3 rounded-lg border border-amber-200 bg-amber-50/40 dark:bg-amber-950/10">
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-1">
                    <KeyRound className="w-3.5 h-3.5" /> ৩. API Secret তৈরি করুন (বাইরে থেকে delete করার জন্য)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <Label className="text-[10px] text-muted-foreground">Label</Label>
                      <Input value={secretLabel} onChange={(e) => setSecretLabel(e.target.value)} placeholder="যেমন: Cron job" className="h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-[10px] text-muted-foreground">Range (খালি = সব data)</Label>
                      <select value={secretRangeId} onChange={(e) => setSecretRangeId(e.target.value)} className="h-8 text-xs w-full rounded-md border border-input bg-background px-2">
                        <option value="">⚠️ সব data মুছবে (unlimited)</option>
                        {savedRanges.map(r => <option key={r.id} value={r.id}>{r.label} ({r.startDate} → {r.endDate})</option>)}
                      </select>
                    </div>
                    <div>
                      <Label className="text-[10px] text-muted-foreground">মেয়াদ (খালি = অনন্তকাল)</Label>
                      <Input type="date" value={secretExpiry} onChange={(e) => setSecretExpiry(e.target.value)} className="h-8 text-xs" />
                    </div>
                  </div>
                  <Button size="sm" onClick={handleGenerateSecret} className="bg-amber-600 hover:bg-amber-700 text-white">
                    <KeyRound className="w-3.5 h-3.5 mr-1.5" /> Generate Secret
                  </Button>
                </div>

                {/* === Secrets list with full API URL === */}
                {deleteSecrets.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">৪. আপনার API Secrets — এই URL দিয়ে যেকোনো জায়গা থেকে delete করতে পারবেন</p>
                    <div className="space-y-2 max-h-64 overflow-y-auto custom-scroll pr-1">
                      {deleteSecrets.map((s) => (
                        <div key={s.secret} className="p-2.5 rounded-md border border-amber-200 bg-white dark:bg-gray-900 text-xs space-y-1.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold">{s.label}</span>
                            <Badge className="text-[9px] bg-amber-100 text-amber-700 border border-amber-300">{s.rangeId ? 'Range-bound' : '⚠️ UNLIMITED'}</Badge>
                            <Badge className="text-[9px] bg-gray-100 text-gray-700 border border-gray-300">{s.expiresAt ? `expires ${new Date(s.expiresAt).toLocaleDateString()}` : 'অনন্তকাল'}</Badge>
                            <Badge className="text-[9px] bg-blue-100 text-blue-700 border border-blue-300">{s.uses} use{s.uses !== 1 ? 's' : ''}</Badge>
                            <Button variant="ghost" size="sm" className="h-6 px-2 text-[10px] text-red-600 ml-auto" onClick={() => handleDeleteSecret(s.secret)}>
                              <Trash2 className="w-3 h-3" />
                            </Button>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <code className="flex-1 text-[10px] bg-gray-100 dark:bg-gray-800 px-2 py-1 rounded font-mono break-all text-purple-700 dark:text-purple-300">
                              {s.apiUrl}
                            </code>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-[10px] shrink-0"
                              onClick={() => { if (typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(s.apiUrl); }}
                            >
                              <Copy className="w-3 h-3 mr-1" /> Copy
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Cross-Session / Reload History */}
            <Card className="border-teal-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Link2 className="w-4 h-4 text-teal-600" />
                  Cross-Session Learning
                  {historicalSpinsLoaded > 0 ? (
                    <Badge className="text-[10px] bg-teal-100 text-teal-700 border border-teal-300 ml-auto">
                      Active
                    </Badge>
                  ) : (
                    <Badge className="text-[10px] bg-gray-100 text-gray-500 border border-gray-200 ml-auto">
                      No History
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription className="text-xs">
                  Reload historical spins from previous sessions to enhance AI predictions
                </CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-3">
                <div className="flex items-center gap-3 bg-teal-50 rounded-lg p-3">
                  <Database className="w-5 h-5 text-teal-600 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-teal-700">Historical spins loaded: {historicalSpinsLoaded}</p>
                    <p className="text-[10px] text-teal-600">These spins are replayed through the AI engine for better predictions</p>
                  </div>
                </div>
                <Button
                  onClick={loadHistory}
                  disabled={loadingHistory}
                  className="w-full bg-teal-600 hover:bg-teal-700 text-white"
                  size="sm"
                >
                  {loadingHistory ? (
                    <>
                      <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-2" />
                      Loading History...
                    </>
                  ) : (
                    <>
                      <RefreshCw className="w-3 h-3 mr-1" />
                      Reload History from Database
                    </>
                  )}
                </Button>
                {loadHistoryResult && (
                  <div className={`rounded-lg p-3 ${loadHistoryResult.success ? 'bg-emerald-50 border border-emerald-200' : 'bg-rose-50 border border-rose-200'}`}>
                    {loadHistoryResult.success ? (
                      <div className="flex items-center gap-2 text-xs">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span className="text-emerald-700 font-medium">
                          Loaded {loadHistoryResult.spinsLoaded} spins from history
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2 text-xs">
                          <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                          <span className="text-rose-700">{loadHistoryResult.error || 'Failed to load history'}</span>
                        </div>
                        {(loadHistoryResult.error?.includes('table') || loadHistoryResult.error?.includes('schema') || loadHistoryResult.error?.includes('Database')) && (
                          <Button
                            onClick={setupDatabase}
                            disabled={loadingSetupDb}
                            className="w-full bg-amber-600 hover:bg-amber-700 text-white"
                            size="sm"
                          >
                            {loadingSetupDb ? (
                              <>
                                <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-2" />
                                Setting up...
                              </>
                            ) : (
                              <>
                                <ShieldCheck className="w-3 h-3 mr-1" />
                                Setup Database Tables
                              </>
                            )}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {setupDbResult && (
                  <div className={`rounded-lg p-3 ${setupDbResult.success ? 'bg-emerald-50 border border-emerald-200' : 'bg-rose-50 border border-rose-200'}`}>
                    {setupDbResult.success ? (
                      <div className="flex items-center gap-2 text-xs">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span className="text-emerald-700 font-medium">{setupDbResult.message || 'Database setup complete!'}</span>
                      </div>
                    ) : (
                      <div className="space-y-1 text-xs">
                        <div className="flex items-center gap-2">
                          <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                          <span className="text-rose-700">{setupDbResult.error}</span>
                        </div>
                        {setupDbResult.hint && (
                          <p className="text-rose-600 ml-6 text-[10px]">{setupDbResult.hint}</p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Prediction History Persistence Notice */}
            <Card className="border-amber-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <History className="w-4 h-4 text-amber-600" />
                  Prediction History Persistence
                  <Badge className="text-[10px] bg-amber-100 text-amber-700 border border-amber-300 ml-auto">
                    New
                  </Badge>
                </CardTitle>
                <CardDescription className="text-xs">
                  Ensure WIN/MISS history stays consistent across page refreshes
                </CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-2">
                <div className="bg-amber-50 rounded-lg p-3 text-xs space-y-2">
                  <p className="text-amber-800 font-medium">
                    ⚡ For best results, create the <code className="bg-amber-100 px-1 rounded">prediction_history</code> table in your Supabase Dashboard:
                  </p>
                  <ol className="text-amber-700 space-y-1 ml-3 list-decimal">
                    <li>Go to Supabase Dashboard → SQL Editor</li>
                    <li>Run the updated <code className="bg-amber-100 px-1 rounded">supabase-schema.sql</code> from the project</li>
                    <li>This creates the <code className="bg-amber-100 px-1 rounded">prediction_history</code> table with indexes and RLS</li>
                  </ol>
                  <p className="text-amber-600 text-[10px]">
                    Without this table, history is recomputed on reload (predictions may differ from live session). The app works fine either way — this just makes it perfect.
                  </p>
                </div>
              </CardContent>
            </Card>

            {/* XGBoost Server Configuration */}
            <Card className="border-gray-200 shadow-sm">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Server className="w-4 h-4 text-emerald-600" />
                  XGBoost AI Server Configuration
                  {/* Connection indicator */}
                  {xgboostStatus?.status === 'ok' ? (
                    <Badge className="text-[10px] bg-emerald-100 text-emerald-700 border border-emerald-300 ml-auto">
                      <Wifi className="w-3 h-3 mr-1" />Connected
                    </Badge>
                  ) : xgboostStatus ? (
                    <Badge className="text-[10px] bg-rose-100 text-rose-700 border border-rose-300 ml-auto">
                      <WifiOff className="w-3 h-3 mr-1" />Disconnected
                    </Badge>
                  ) : (
                    <Badge className="text-[10px] bg-gray-100 text-gray-500 border border-gray-200 ml-auto">
                      Not Tested
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription className="text-xs">
                  Connect to Python XGBoost service for ML-powered predictions
                </CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-4">
                {/* Server URL Input */}
                <div className="space-y-2">
                  <label className="text-xs font-medium text-gray-700">Server URL</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={xgboostServerUrl}
                      onChange={e => setXgboostServerUrl(e.target.value)}
                      placeholder="http://localhost:3030"
                      className="flex-1 rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                    <Button
                      onClick={testConnection}
                      disabled={testingConnection || !xgboostServerUrl}
                      variant="outline"
                      size="sm"
                      className="border-emerald-300 text-emerald-600 hover:bg-emerald-50"
                    >
                      {testingConnection ? (
                        <>
                          <div className="w-3 h-3 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin mr-1" />
                          Testing
                        </>
                      ) : (
                        <>
                          <Wifi className="w-3 h-3 mr-1" />
                          Test Connection
                        </>
                      )}
                    </Button>
                  </div>
                  <p className="text-[10px] text-gray-400">
                    Run start.bat or start.sh in mini-services/xgboost-service/ to start the Python server
                  </p>
                </div>

                {/* Connection Status & Model Info */}
                {xgboostStatus && (
                  <div className={`rounded-lg p-3 ${xgboostStatus.status === 'ok' ? 'bg-emerald-50 border border-emerald-200' : 'bg-rose-50 border border-rose-200'}`}>
                    <div className="flex items-center gap-2 mb-2">
                      {xgboostStatus.status === 'ok' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-600" />
                      )}
                      <span className={`text-sm font-semibold ${xgboostStatus.status === 'ok' ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {xgboostStatus.status === 'ok' ? 'Connected' : 'Connection Failed'}
                      </span>
                    </div>
                    {xgboostStatus.model && (
                      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs mt-2">
                        <div className="flex justify-between">
                          <span className="text-gray-500">Model Trained</span>
                          <span className="font-medium">{(xgboostStatus.model as Record<string, unknown>).is_trained ? 'Yes' : 'No'}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-gray-500">Version</span>
                          <span className="font-medium">{(xgboostStatus.model as Record<string, unknown>).model_version as string}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-gray-500">Accuracy</span>
                          <span className="font-medium">{(xgboostStatus.model as Record<string, unknown>).training_accuracy ? `${((xgboostStatus.model as Record<string, unknown>).training_accuracy as number * 100).toFixed(1)}%` : 'N/A'}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-gray-500">Training Spins</span>
                          <span className="font-medium">{((xgboostStatus.model as Record<string, unknown>).training_spins as number) || 0}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-gray-500">XGBoost Available</span>
                          <span className="font-medium">{xgboostStatus.xgboost_available ? 'Yes' : 'No'}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-gray-500">Features</span>
                          <span className="font-medium">{((xgboostStatus.model as Record<string, unknown>).feature_count as number) || 0}</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Enable/Disable Toggle */}
                <div className="flex items-center justify-between py-2 border-t border-gray-100">
                  <div>
                    <p className="text-sm font-medium flex items-center gap-2">
                      Enable XGBoost AI Predictions
                      {xgboostEnabled ? (
                        <Badge className="text-[9px] bg-emerald-100 text-emerald-700">ON</Badge>
                      ) : (
                        <Badge className="text-[9px] bg-gray-100 text-gray-500">OFF</Badge>
                      )}
                    </p>
                    <p className="text-[10px] text-gray-400">Use Python XGBoost model alongside built-in 19 systems</p>
                  </div>
                  <button
                    onClick={() => setXgboostEnabled(!xgboostEnabled)}
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                      xgboostEnabled ? 'bg-emerald-500' : 'bg-gray-300'
                    }`}
                  >
                    <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      xgboostEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`} />
                  </button>
                </div>

                {/* Save Button */}
                <Button
                  onClick={saveSettings}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white"
                  size="sm"
                >
                  Save Settings
                </Button>

                {/* Train Model Section */}
                <div className="border-t border-gray-100 pt-4 space-y-3">
                  <div className="bg-amber-50 rounded-lg p-3 border border-amber-200">
                    <p className="text-sm font-semibold flex items-center gap-2">
                      <Brain className="w-4 h-4 text-amber-600" />
                      Train XGBoost Model
                    </p>
                    <p className="text-[10px] text-amber-700 mt-1">
                      Train the model using historical spins from the database. More spins = better learning! Requires 20+ spins.
                    </p>
                  </div>

                  {/* Training Spin Count Selector */}
                  <div className="bg-gray-50 rounded-lg p-3 border border-gray-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-semibold text-gray-700 flex items-center gap-1.5">
                        <Timer className="w-3.5 h-3.5 text-gray-500" />
                        Training Spins
                      </p>
                      <Badge className={`text-[10px] ${
                        trainingSpinCount === 0 
                          ? 'bg-emerald-100 text-emerald-700 border border-emerald-300' 
                          : 'bg-amber-100 text-amber-700 border border-amber-300'
                      }`}>
                        {trainingSpinCount === 0 ? 'ALL Spins (Unlimited)' : `${trainingSpinCount.toLocaleString()} Spins`}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {[
                        { value: 0, label: 'ALL' },
                        { value: 5000, label: '5K' },
                        { value: 10000, label: '10K' },
                        { value: 20000, label: '20K' },
                      ].map(opt => (
                        <button
                          key={opt.value}
                          onClick={() => setTrainingSpinCount(opt.value)}
                          className={`px-2 py-1.5 rounded-md text-[10px] font-bold transition-all ${
                            trainingSpinCount === opt.value
                              ? 'bg-emerald-500 text-white shadow-sm'
                              : 'bg-white text-gray-600 border border-gray-200 hover:border-emerald-300 hover:bg-emerald-50'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {[
                        { value: 50000, label: '50K' },
                        { value: 100000, label: '100K' },
                        { value: 500000, label: '500K' },
                        { value: 1000000, label: '1M' },
                      ].map(opt => (
                        <button
                          key={opt.value}
                          onClick={() => setTrainingSpinCount(opt.value)}
                          className={`px-2 py-1.5 rounded-md text-[10px] font-bold transition-all ${
                            trainingSpinCount === opt.value
                              ? 'bg-emerald-500 text-white shadow-sm'
                              : 'bg-white text-gray-600 border border-gray-200 hover:border-emerald-300 hover:bg-emerald-50'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[9px] text-gray-400">
                      💡 ALL = ডাটাবেসে যত spins আছে সব দিয়ে train হবে। বেশি data = ভালো accuracy!
                    </p>
                  </div>

                  <Button
                    onClick={trainXGBoost}
                    disabled={xgboostTraining || !xgboostServerUrl}
                    className="w-full bg-amber-600 hover:bg-amber-700 text-white"
                    size="sm"
                  >
                    {xgboostTraining ? (
                      <>
                        <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-2" />
                        Training Model...
                      </>
                    ) : (
                      <>
                        <Zap className="w-3 h-3 mr-1" />
                        Train Model Now ({trainingSpinCount === 0 ? 'ALL Spins' : `${trainingSpinCount.toLocaleString()} Spins`})
                      </>
                    )}
                  </Button>

                  {/* Training Result */}
                  {xgboostTrainResult && (
                    <div className={`rounded-lg p-3 ${xgboostTrainResult.success ? 'bg-emerald-50 border border-emerald-200' : 'bg-rose-50 border border-rose-200'}`}>
                      {xgboostTrainResult.success ? (
                        <div className="text-xs space-y-1">
                          <p className="font-semibold text-emerald-700 flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" />Training Successful!
                          </p>
                          <p>Accuracy: {((xgboostTrainResult.accuracy || 0) * 100).toFixed(1)}%</p>
                          <p>Training spins: {xgboostTrainResult.trainingSpins?.toLocaleString() || 'N/A'}</p>
                        </div>
                      ) : (
                        <p className="text-xs text-rose-700">{xgboostTrainResult.error || 'Training failed'}</p>
                      )}
                    </div>
                  )}
                </div>

                {/* How to Setup */}
                <div className="border-t border-gray-100 pt-4">
                  <p className="text-xs font-semibold text-gray-600 mb-2">Setup Instructions:</p>
                  <div className="space-y-1.5 text-[10px] text-gray-500">
                    <div className="flex gap-2 items-start">
                      <span className="bg-emerald-100 text-emerald-700 rounded-full w-4 h-4 flex items-center justify-center text-[9px] font-bold shrink-0">1</span>
                      <p>Navigate to <code className="bg-gray-100 px-1 rounded">mini-services/xgboost-service/</code></p>
                    </div>
                    <div className="flex gap-2 items-start">
                      <span className="bg-amber-100 text-amber-700 rounded-full w-4 h-4 flex items-center justify-center text-[9px] font-bold shrink-0">2</span>
                      <p>Run <code className="bg-gray-100 px-1 rounded">start.bat</code> (Windows) or <code className="bg-gray-100 px-1 rounded">start.sh</code> (Linux/Mac)</p>
                    </div>
                    <div className="flex gap-2 items-start">
                      <span className="bg-orange-100 text-orange-700 rounded-full w-4 h-4 flex items-center justify-center text-[9px] font-bold shrink-0">3</span>
                      <p>Copy the server URL (e.g., http://localhost:3030) and paste above</p>
                    </div>
                    <div className="flex gap-2 items-start">
                      <span className="bg-rose-100 text-rose-700 rounded-full w-4 h-4 flex items-center justify-center text-[9px] font-bold shrink-0">4</span>
                      <p>Click &quot;Test Connection&quot; to verify, then &quot;Save Settings&quot;</p>
                    </div>
                    <div className="flex gap-2 items-start">
                      <span className="bg-purple-100 text-purple-700 rounded-full w-4 h-4 flex items-center justify-center text-[9px] font-bold shrink-0">5</span>
                      <p>After 20+ spins, click &quot;Train Model Now&quot; to train XGBoost</p>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Persistent Database Stats */}
            {persistentStats && (
              <Card className="border-gray-200 shadow-sm">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Database className="w-4 h-4 text-purple-600" />
                    Database Statistics (Persistent)
                  </CardTitle>
                  <CardDescription className="text-xs">All data permanently saved in Supabase cloud database</CardDescription>
                </CardHeader>
                <CardContent className="px-4 pb-4">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div className="bg-gray-50 rounded-lg p-3 text-center">
                      <p className="text-lg font-bold text-emerald-600">{persistentStats.totalSpins}</p>
                      <p className="text-[10px] text-gray-500">Total Spins</p>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-3 text-center">
                      <p className="text-lg font-bold text-amber-600">{persistentStats.totalPredictions}</p>
                      <p className="text-[10px] text-gray-500">Predictions</p>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-3 text-center">
                      <p className="text-lg font-bold text-emerald-600">{persistentStats.totalWins}</p>
                      <p className="text-[10px] text-gray-500">Wins</p>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-3 text-center">
                      <p className="text-lg font-bold text-rose-600">{persistentStats.totalMisses}</p>
                      <p className="text-[10px] text-gray-500">Misses</p>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-3 text-center">
                      <p className="text-lg font-bold text-purple-600">{(persistentStats.globalWinRate * 100).toFixed(1)}%</p>
                      <p className="text-[10px] text-gray-500">Global Win Rate</p>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-3 text-center">
                      <p className="text-lg font-bold text-gray-600">{persistentStats.totalPatternsLearned}</p>
                      <p className="text-[10px] text-gray-500">Patterns Learned</p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* ---- SIMULATION TAB ---- */}
          <TabsContent value="simulation" className="space-y-4">
            <Card className="border-2 border-purple-200 shadow-md bg-gradient-to-r from-purple-50/50 to-emerald-50/50">
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Activity className="w-4 h-4 text-purple-600" />
                  Self-Learning Simulation — 10,000 Spin A/B Test
                </CardTitle>
                <CardDescription className="text-xs">
                  AdaptiveLearner ON vs OFF তুলনা করুন — প্রমাণ করুন learning কাজ করে
                </CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-4">
                <div className="flex gap-2">
                  <Button
                    onClick={() => runSimulation(10000)}
                    disabled={simulationRunning}
                    className="bg-purple-600 hover:bg-purple-700 text-white"
                    size="sm"
                  >
                    {simulationRunning ? (
                      <><div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-1" />Running 10K Spins...</>
                    ) : (
                      <><Zap className="w-3 h-3 mr-1" />Run 10,000 Spin Simulation</>
                    )}
                  </Button>
                  <Button
                    onClick={fetchAdaptiveMetrics}
                    variant="outline"
                    size="sm"
                    className="border-purple-300 text-purple-600"
                  >
                    <Brain className="w-3 h-3 mr-1" />Live Adaptive Metrics
                  </Button>
                </div>

                {/* Simulation Results */}
                {simulationResult && (
                  <div className="space-y-4">
                    {/* A/B Comparison */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Learning ON */}
                      <Card className="border-emerald-200 bg-emerald-50/50">
                        <CardHeader className="pb-1 pt-3 px-3">
                          <CardTitle className="text-xs flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                            Learning ON (AdaptiveLearner)
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="px-3 pb-3">
                          <div className="space-y-1 text-[11px]">
                            <div className="flex justify-between"><span className="text-gray-500">Overall Accuracy</span><span className="font-bold text-emerald-700">{((simulationResult.learningOn.overallAccuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Rolling 100</span><span className="font-medium">{((simulationResult.learningOn.rolling100Accuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Rolling 500</span><span className="font-medium">{((simulationResult.learningOn.rolling500Accuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Early (0-2K)</span><span className="font-medium">{((simulationResult.learningOn.earlyAccuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Mid (2K-5K)</span><span className="font-medium">{((simulationResult.learningOn.midAccuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Late (5K-10K)</span><span className="font-bold text-emerald-700">{((simulationResult.learningOn.lateAccuracy as number) * 100).toFixed(1)}%</span></div>
                            <Separator className="my-1" />
                            <div className="flex justify-between"><span className="text-gray-500">Avg Miss Streak</span><span className="font-medium">{(simulationResult.learningOn.averageMissStreak as number).toFixed(2)}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Longest Miss Streak</span><span className="font-bold text-rose-600">{simulationResult.learningOn.longestMissStreak as number}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">3+ Streaks</span><span className="font-medium">{simulationResult.learningOn.streaks3Plus as number}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">5+ Streaks</span><span className="font-medium">{simulationResult.learningOn.streaks5Plus as number}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">7+ Streaks</span><span className="font-medium">{simulationResult.learningOn.streaks7Plus as number}</span></div>
                            <Separator className="my-1" />
                            <div className="flex justify-between"><span className="text-gray-500">Decisions Changed</span><span className="font-bold text-purple-700">{simulationResult.learningOn.decisionsChangedByLearning as number}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Exploration Count</span><span className="font-medium">{simulationResult.learningOn.explorationCount as number}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Patterns Learned</span><span className="font-medium">{simulationResult.learningOn.patternsLearned as number}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Prevention Rules</span><span className="font-medium">{simulationResult.learningOn.preventionRulesCreated as number}</span></div>
                          </div>
                        </CardContent>
                      </Card>

                      {/* Learning OFF */}
                      <Card className="border-rose-200 bg-rose-50/50">
                        <CardHeader className="pb-1 pt-3 px-3">
                          <CardTitle className="text-xs flex items-center gap-1">
                            <XCircle className="w-3 h-3 text-rose-600" />
                            Learning OFF (Baseline)
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="px-3 pb-3">
                          <div className="space-y-1 text-[11px]">
                            <div className="flex justify-between"><span className="text-gray-500">Overall Accuracy</span><span className="font-bold text-rose-700">{((simulationResult.learningOff.overallAccuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Rolling 100</span><span className="font-medium">{((simulationResult.learningOff.rolling100Accuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Rolling 500</span><span className="font-medium">{((simulationResult.learningOff.rolling500Accuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Early (0-2K)</span><span className="font-medium">{((simulationResult.learningOff.earlyAccuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Mid (2K-5K)</span><span className="font-medium">{((simulationResult.learningOff.midAccuracy as number) * 100).toFixed(1)}%</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Late (5K-10K)</span><span className="font-bold text-rose-700">{((simulationResult.learningOff.lateAccuracy as number) * 100).toFixed(1)}%</span></div>
                            <Separator className="my-1" />
                            <div className="flex justify-between"><span className="text-gray-500">Avg Miss Streak</span><span className="font-medium">{(simulationResult.learningOff.averageMissStreak as number).toFixed(2)}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">Longest Miss Streak</span><span className="font-bold text-rose-600">{simulationResult.learningOff.longestMissStreak as number}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">3+ Streaks</span><span className="font-medium">{simulationResult.learningOff.streaks3Plus as number}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">5+ Streaks</span><span className="font-medium">{simulationResult.learningOff.streaks5Plus as number}</span></div>
                            <div className="flex justify-between"><span className="text-gray-500">7+ Streaks</span><span className="font-medium">{simulationResult.learningOff.streaks7Plus as number}</span></div>
                          </div>
                        </CardContent>
                      </Card>
                    </div>

                    {/* Verdict */}
                    <Card className="border-2 border-amber-200 bg-amber-50/50">
                      <CardContent className="px-4 py-3">
                        {(() => {
                          const onAcc = (simulationResult.learningOn.overallAccuracy as number) * 100;
                          const offAcc = (simulationResult.learningOff.overallAccuracy as number) * 100;
                          const onStreak = simulationResult.learningOn.averageMissStreak as number;
                          const offStreak = simulationResult.learningOff.averageMissStreak as number;
                          const accDiff = onAcc - offAcc;
                          const streakDiff = offStreak - onStreak;
                          const learningWins = accDiff > 0;
                          const streakWins = streakDiff > 0;
                          return (
                            <div className="space-y-2">
                              <h3 className="text-sm font-bold flex items-center gap-2">
                                {learningWins && streakWins ? (
                                  <><CheckCircle2 className="w-4 h-4 text-emerald-600" />✅ Learning IMPROVES predictions!</>
                                ) : (
                                  <><AlertCircle className="w-4 h-4 text-amber-600" />⚠️ Learning needs more tuning</>
                                )}
                              </h3>
                              <div className="grid grid-cols-2 gap-4 text-xs">
                                <div>
                                  <p className="text-gray-500">Accuracy Improvement</p>
                                  <p className={`font-bold text-lg ${accDiff >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                    {accDiff >= 0 ? '+' : ''}{accDiff.toFixed(2)}%
                                  </p>
                                </div>
                                <div>
                                  <p className="text-gray-500">Avg Streak Reduction</p>
                                  <p className={`font-bold text-lg ${streakDiff >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                    {streakDiff >= 0 ? '-' : '+'}{Math.abs(streakDiff).toFixed(2)} spins
                                  </p>
                                </div>
                                <div>
                                  <p className="text-gray-500">3+ Streak Reduction</p>
                                  <p className={`font-bold ${((simulationResult.learningOff.streaks3Plus as number) - (simulationResult.learningOn.streaks3Plus as number)) >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                    {(simulationResult.learningOff.streaks3Plus as number) - (simulationResult.learningOn.streaks3Plus as number)} fewer
                                  </p>
                                </div>
                                <div>
                                  <p className="text-gray-500">Decisions Changed by Learning</p>
                                  <p className="font-bold text-purple-700">{simulationResult.learningOn.decisionsChangedByLearning as number}</p>
                                </div>
                              </div>
                            </div>
                          );
                        })()}
                      </CardContent>
                    </Card>
                  </div>
                )}

                {/* Live Adaptive Metrics */}
                {adaptiveMetrics && (
                  <Card className="border-purple-200 bg-purple-50/30">
                    <CardHeader className="pb-1 pt-3 px-3">
                      <CardTitle className="text-xs flex items-center gap-1">
                        <Brain className="w-3 h-3 text-purple-600" />
                        Live AdaptiveLearner Metrics
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="px-3 pb-3">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                        <div><span className="text-gray-500">Spins</span><p className="font-bold">{adaptiveMetrics.spinCount as number}</p></div>
                        <div><span className="text-gray-500">Win Rate</span><p className="font-bold text-emerald-600">{((adaptiveMetrics.winRate as number) * 100).toFixed(1)}%</p></div>
                        <div><span className="text-gray-500">Epsilon</span><p className="font-bold">{(adaptiveMetrics.epsilon as number).toFixed(3)}</p></div>
                        <div><span className="text-gray-500">Learning Rate</span><p className="font-bold">{(adaptiveMetrics.learningRate as number).toFixed(3)}</p></div>
                        <div><span className="text-gray-500">Features Active</span><p className="font-bold text-purple-600">{adaptiveMetrics.activeFeatures as number}</p></div>
                        <div><span className="text-gray-500">Contexts Learned</span><p className="font-bold">{adaptiveMetrics.activeContexts as number}</p></div>
                        <div><span className="text-gray-500">Decisions Changed</span><p className="font-bold text-purple-600">{adaptiveMetrics.decisionsChangedByLearning as number} ({((adaptiveMetrics.decisionsChangedPct as number) * 100).toFixed(1)}%)</p></div>
                        <div><span className="text-gray-500">Exploration</span><p className="font-bold">{adaptiveMetrics.explorationCount as number} ({((adaptiveMetrics.explorationPct as number) * 100).toFixed(1)}%)</p></div>
                        <div><span className="text-gray-500">Prevention Rules</span><p className="font-bold text-orange-600">{adaptiveMetrics.activePreventionRules as number}</p></div>
                        <div><span className="text-gray-500">Patterns Removed</span><p className="font-bold">{adaptiveMetrics.patternsRemoved as number}</p></div>
                        <div><span className="text-gray-500">Consecutive Misses</span><p className={`font-bold ${(adaptiveMetrics.consecutiveMisses as number) >= 3 ? 'text-rose-600' : 'text-gray-700'}`}>{adaptiveMetrics.consecutiveMisses as number}</p></div>
                        <div><span className="text-gray-500">Recent Win Rate</span><p className="font-bold">{((adaptiveMetrics.recentWinRate as number) * 100).toFixed(1)}%</p></div>
                      </div>
                    </CardContent>
                  </Card>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </main>

      {/* ===================== FOOTER ===================== */}
      <footer className="border-t bg-white border-gray-200 mt-auto">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between">
          <p className="text-xs text-gray-400">
            Danger Dozen v6.0 — 22 AI Systems + AdaptiveLearner + Auto-Train + Miss Avoid + Exploration
          </p>
          <div className="flex items-center gap-2">
            <Badge className="text-[10px] bg-emerald-100 text-emerald-700 border border-emerald-200">
              <Zap className="w-2.5 h-2.5 mr-0.5" />
              22 Active
            </Badge>
            <Badge className="text-[10px] bg-purple-100 text-purple-700 border border-purple-200">
              <Database className="w-2.5 h-2.5 mr-0.5" />
              DB Persist
            </Badge>
            <Badge className="text-[10px] bg-orange-100 text-orange-700 border border-orange-200">
              <ShieldCheck className="w-2.5 h-2.5 mr-0.5" />
              Miss Avoid
            </Badge>
          </div>
        </div>
      </footer>
    </div>
  );
}

// =============================================================================
// ===== SURVIVOR X PANEL (x4 integration — 63-model ensemble + classical analysis) =====
// Auto-fed from dozenv38's prediction history. Every WIN/MISS outcome the user
// logs via the main number pad flows here automatically — no manual entry.
// =============================================================================
function SurvivorXPanel({
  bits, entries, ensemble, analysis, showModels, setShowModels, showClassical, setShowClassical, onReset, invert, onToggleInvert,
}: {
  bits: number[];
  entries: { outcome: 'WIN' | 'MISS'; number: number; triggerNumber: number; uniqueId: number }[];
  ensemble: EnsembleResult | null;
  analysis: SurvivorAnalysisResult;
  showModels: boolean;
  setShowModels: (v: boolean | ((s: boolean) => boolean)) => void;
  showClassical: boolean;
  setShowClassical: (v: boolean | ((s: boolean) => boolean)) => void;
  onReset: () => void;
  invert: boolean;
  onToggleInvert: () => void;
}) {
  const sxWins = bits.filter(b => b === 1).length;
  const sxMisses = bits.filter(b => b === 0).length;
  const sxHistoryRef = useRef<HTMLDivElement>(null);

  // x4-style streak + win rate for the verification summary line
  const sxStreak = useMemo(() => {
    if (bits.length === 0) return { label: '—', len: 0 };
    const last = bits[bits.length - 1];
    let len = 1;
    for (let i = bits.length - 2; i >= 0; i--) {
      if (bits[i] === last) len++; else break;
    }
    return { label: last === 1 ? 'WIN' : 'MISS', len };
  }, [bits]);
  const sxWinRate = bits.length > 0 ? (sxWins / bits.length) * 100 : 0;

  // ===== HIT POINTS =====
  // For each spin, check what the ensemble PREDICTED before it happened (run on
  // all previous bits), then compare to the actual outcome:
  //   BET WIN  + WIN  → +1 (correct)     BET WIN  + MISS → -1 (wrong)
  //   BET MISS + MISS → +1 (correct)     BET MISS + WIN  → -1 (wrong)
  //   WAIT/SKIP       →  0 (no bet)
  // Cumulative tracks the running score across all spins.
  const sxHitPoints = useMemo(() => {
    // Pass 1: compute decision + hitPoint per spin (no mutation)
    // When `invert` is ON, the effective decision is FLIPPED before scoring.
    const perSpin = bits.map((actual, i) => {
      const prevBits = bits.slice(0, i);
      let decision: 'BET WIN' | 'BET MISS' | 'WAIT' | 'SKIP' = 'WAIT';
      let hitPoint = 0;
      if (prevBits.length >= 2) {
        try {
          const ens = runEnsemble(prevBits, createModels());
          decision = ens.decision;
          // Apply inversion: flip BET WIN <-> BET MISS
          const effective = invert
            ? (decision === 'BET WIN' ? 'BET MISS' : decision === 'BET MISS' ? 'BET WIN' : decision)
            : decision;
          if (effective === 'BET WIN') hitPoint = actual === 1 ? 1 : -1;
          else if (effective === 'BET MISS') hitPoint = actual === 0 ? 1 : -1;
        } catch { /* ignore */ }
      }
      return { decision, actual, hitPoint };
    });
    // Pass 2: cumulative via reduce (pure, no mutation of outer scope)
    return perSpin.reduce<typeof perSpin & { cumulative: number }[]>((acc, s) => {
      const prev = acc.length > 0 ? acc[acc.length - 1].cumulative : 0;
      acc.push({ ...s, cumulative: prev + s.hitPoint });
      return acc;
    }, []);
  }, [bits, invert]);
  const sxCumulative = sxHitPoints.length > 0 ? sxHitPoints[sxHitPoints.length - 1].cumulative : 0;
  const sxCorrectCount = sxHitPoints.filter(h => h.hitPoint === 1).length;
  const sxWrongCount = sxHitPoints.filter(h => h.hitPoint === -1).length;

  // Auto-scroll the history bar to the latest entry whenever it grows
  useEffect(() => {
    if (sxHistoryRef.current) {
      sxHistoryRef.current.scrollLeft = sxHistoryRef.current.scrollWidth;
    }
  }, [entries.length]);

  return (
    <>
      {/* Info banner — explains the auto-feed */}
      <Card className="border-fuchsia-200 bg-fuchsia-50/50 dark:bg-fuchsia-950/20">
        <CardContent className="p-3 sm:p-4">
          <div className="flex items-start gap-2.5 text-xs sm:text-sm">
            <Disc3 className="w-4 h-4 text-fuchsia-500 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold text-fuchsia-700 dark:text-fuchsia-300">
                Survivor X · {TOTAL_MODELS} AI Models — Auto-fed from your prediction history
              </p>
              <p className="text-muted-foreground">
                আপনার মূল স্পিন (0-36) এন্ট্রি করলে, প্রতিটি WIN/MISS ফলাফল স্বয়ংক্রিয়ভাবে এই {TOTAL_MODELS}-model ensemble-এ চলে আসে।
                ম্যানুয়ালি কিছু করতে হবে না — স্পিন যোগ করুন, এই 63 AI মডেল রিয়েল-টাইমে প্যাটার্ন শনাক্ত করবে ও শিখবে।
              </p>
              <p className="text-[11px] text-muted-foreground">
                Auto-fed sequence: <strong>{bits.length}</strong> outcomes ({sxWins}W / {sxMisses}M) ·
                Categories: {MODEL_CATEGORIES.join(', ')}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ===== AUTO-CLICK HISTORY BAR ===== */}
      {/* Shows every spin that auto-fed from dozenv38 — number + WIN/MISS badge.
          The latest entry is highlighted and the bar auto-scrolls. */}
      <Card className="border-fuchsia-500/30">
        <CardHeader className="pb-2 pt-4 px-4">
          <CardTitle className="text-sm flex items-center gap-2">
            <Activity className="w-4 h-4 text-fuchsia-500" />
            Auto-Click History
            <span className="text-xs text-muted-foreground font-normal ml-auto">
              {entries.length > 0
                ? `dozenv38 → Survivor X · ${entries.length} clicks (oldest → newest)`
                : 'no clicks yet'}
            </span>
          </CardTitle>
          <CardDescription className="text-xs">
            নিচের প্রতিটি বক্স = dozenv38-এ ক্লিক করা একটি স্পিন। নাম্বার + WIN/MISS স্বয়ংক্রিয়ভাবে এখানে দেখা যাচ্ছে।
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-0 px-4 pb-4">
          {entries.length > 0 ? (
            <div ref={sxHistoryRef} className="flex gap-2 overflow-x-auto pb-2 custom-scroll">
              {entries.map((e, i) => {
                const isWin = e.outcome === 'WIN';
                const isLatest = i === entries.length - 1;
                const num = e.number;
                const numCls = num === 0
                  ? 'bg-emerald-500'
                  : RED_NUMBERS.includes(num) ? 'bg-rose-500' : 'bg-zinc-700';
                const hp = sxHitPoints[i] || { decision: 'WAIT', hitPoint: 0, cumulative: 0 };
                // Color by the CUMULATIVE running total (green ≥0, red <0, gray =0)
                const cumCls = hp.cumulative > 0
                  ? 'bg-emerald-400 text-emerald-950'
                  : hp.cumulative < 0
                    ? 'bg-rose-400 text-rose-950'
                    : 'bg-zinc-500/80 text-white';
                // Cumulative label (the running score the user wants to see)
                const cumLabel = hp.cumulative > 0 ? `+${hp.cumulative}` : `${hp.cumulative}`;
                // Delta indicator (tiny +1/−1/0 for THIS spin)
                const deltaLabel = hp.hitPoint > 0 ? '↑1' : hp.hitPoint < 0 ? '↓1' : '·';
                const deltaCls = hp.hitPoint > 0
                  ? 'text-emerald-200'
                  : hp.hitPoint < 0
                    ? 'text-rose-200'
                    : 'text-white/60';
                return (
                  <div
                    key={`${e.uniqueId}-${i}`}
                    title={`Spin #${i + 1} · ${e.outcome} ${num} · X predicted: ${hp.decision} → ${hp.hitPoint > 0 ? 'CORRECT (+1)' : hp.hitPoint < 0 ? 'WRONG (−1)' : 'no bet (0)'} · running total: ${hp.cumulative}`}
                    className={`shrink-0 w-14 h-16 rounded-lg flex flex-col items-center justify-center text-white relative transition-all ${
                      isWin ? 'bg-emerald-600' : 'bg-rose-600'
                    } ${isLatest ? 'ring-2 ring-amber-400 ring-offset-1 ring-offset-background scale-105 shadow-lg' : ''}`}
                  >
                    {/* Row 1: W/M letter + red/black/green color dot + delta */}
                    <div className="flex items-center gap-0.5">
                      <span className="text-[10px] font-bold leading-none">{isWin ? 'W' : 'M'}</span>
                      <span className={`size-1.5 rounded-full ring-1 ring-white/50 ${numCls}`} />
                      <span className={`text-[7px] font-bold leading-none ${deltaCls}`}>{deltaLabel}</span>
                    </div>
                    {/* Row 2: the actual roulette number (big) */}
                    {num >= 0 && (
                      <span className="text-[15px] font-black leading-none mt-0.5">{num}</span>
                    )}
                    {/* Row 3: cumulative running total badge (BIG) */}
                    <span className={`mt-1 px-2 py-0.5 rounded text-[11px] font-black leading-none ${cumCls}`}>
                      {cumLabel}
                    </span>
                    {/* decision indicator (tiny, bottom) */}
                    {hp.decision !== 'WAIT' && (
                      <span className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 text-[7px] font-bold opacity-70 whitespace-nowrap">
                        {hp.decision === 'BET WIN' ? '↑W' : hp.decision === 'BET MISS' ? '↓M' : ''}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="py-6 text-center text-xs text-muted-foreground">
              <Disc3 className="w-8 h-8 mx-auto mb-2 opacity-40" />
              dozenv38-এ স্পিন (0-36) এন্ট্রি করুন — প্রতিটি ক্লিক অটোমেটিক এখানে দেখা যাবে।
            </div>
          )}
          {entries.length > 0 && (
            <div className="flex flex-wrap gap-3 mt-3 text-xs text-muted-foreground">
              <span>Latest: <strong className="text-foreground">{entries[entries.length - 1].outcome} {entries[entries.length - 1].number >= 0 ? entries[entries.length - 1].number : ''}</strong></span>
              <span>Current streak: <strong className="text-foreground">{sxStreak.len} {sxStreak.label}</strong></span>
              <span>Win rate: <strong className="text-foreground">{sxWinRate.toFixed(1)}%</strong></span>
              <span className="ml-auto">Hit Points: <strong className={sxCumulative >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>{sxCumulative >= 0 ? '+' : ''}{sxCumulative}</strong> <span className="opacity-70">({sxCorrectCount}✓ / {sxWrongCount}✗)</span></span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* AI Ensemble Recommendation Card */}
      <SurvivorEnsembleCard ensemble={ensemble} bitsLen={bits.length} onToggleModels={() => setShowModels(s => !s)} showModels={showModels} invert={invert} />

      {/* Action buttons */}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={onReset} className="text-fuchsia-600 dark:text-fuchsia-400">
          <RotateCcw className="w-3.5 h-3.5 mr-1.5" /> Reset X Learning
        </Button>
        {/* INVERT toggle — flips the ensemble's BET WIN/BET MISS prediction */}
        <button
          onClick={onToggleInvert}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold border transition-all ${
            invert
              ? 'bg-amber-500 text-white border-amber-600 shadow-md shadow-amber-500/30'
              : 'bg-transparent text-muted-foreground border-border hover:bg-muted'
          }`}
          title="When ON, the ensemble's prediction is FLIPPED: BET MISS becomes BET WIN and vice versa. Hit points are scored against the inverted call."
        >
          <Repeat className="w-3.5 h-3.5" />
          {invert ? 'INVERT ON' : 'Invert'}
        </button>
        {bits.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setShowClassical(s => !s)} className="ml-auto">
            {showClassical ? <><ChevronUp className="w-3.5 h-3.5 mr-1.5" /> Hide</> : <><ChevronDown className="w-3.5 h-3.5 mr-1.5" /> Show</>} classical analysis
          </Button>
        )}
      </div>

      {/* Model votes panel */}
      {showModels && ensemble && bits.length >= 2 && (
        <SurvivorModelVotes ensemble={ensemble} />
      )}

      {/* Classical analysis */}
      {showClassical && bits.length > 0 && !analysis.error && (
        <SurvivorClassicalAnalysis analysis={analysis} />
      )}
    </>
  );
}

// ===== Ensemble Recommendation Card =====
function SurvivorEnsembleCard({ ensemble, bitsLen, onToggleModels, showModels, invert }: {
  ensemble: EnsembleResult | null;
  bitsLen: number;
  onToggleModels: () => void;
  showModels: boolean;
  invert: boolean;
}) {
  if (bitsLen === 0) {
    return (
      <Card className="border-dashed border-fuchsia-500/40">
        <CardContent className="p-5 text-center">
          <Disc3 className="w-8 h-8 mx-auto mb-2 text-fuchsia-500" />
          <p className="text-sm font-semibold">Survivor X Ready · {TOTAL_MODELS} Models</p>
          <p className="text-xs text-muted-foreground mt-1">
            মূল পেজে স্পিন (0-36) এন্ট্রি করুন — WIN/MISS ফলাফল অটোমেটিক এখানে এসে যোগ হবে।
          </p>
        </CardContent>
      </Card>
    );
  }
  if (!ensemble || bitsLen < 2) {
    return (
      <Card className="border-dashed border-fuchsia-500/40">
        <CardContent className="p-5 text-center">
          <Disc3 className="w-8 h-8 mx-auto mb-2 text-fuchsia-500" />
          <p className="text-sm font-semibold">Collecting data… ({bitsLen}/2)</p>
          <p className="text-xs text-muted-foreground mt-1">আরো {2 - bitsLen} টি স্পিন দিন ensemble চালু করতে।</p>
        </CardContent>
      </Card>
    );
  }

  const e = ensemble;
  // The RAW decision is what the AI actually predicted. Everything visual —
  // direction badge (↑ WIN / ↓ MISS), background color, icon, subtitle — stays
  // tied to the RAW decision so the AI's analysis is always shown as-is.
  // When `invert` is ON, ONLY the big decision TEXT ("BET MISS" / "BET WIN")
  // is flipped, so the user sees the contrarian action to take.
  const rawDecision = e.decision;
  const displayDecision = invert
    ? (rawDecision === 'BET WIN' ? 'BET MISS' : rawDecision === 'BET MISS' ? 'BET WIN' : rawDecision)
    : rawDecision;
  // All visuals use the RAW (original) decision — unchanged by invert
  const isBetWin = rawDecision === 'BET WIN';
  const isBetMiss = rawDecision === 'BET MISS';
  const isWait = rawDecision === 'WAIT';
  const bg = isBetWin ? 'from-emerald-600 to-emerald-700'
    : isBetMiss ? 'from-rose-600 to-rose-700'
      : isWait ? 'from-amber-500 to-amber-600'
        : 'from-zinc-600 to-zinc-700';
  const icon = isBetWin ? <Target className="w-7 h-7" />
    : isBetMiss ? <TrendingDown className="w-7 h-7" />
      : isWait ? <Clock className="w-7 h-7" />
        : <Ban className="w-7 h-7" />;
  const subtitle = isBetWin ? 'AI consensus: bet WIN (wins clustering)'
    : isBetMiss ? 'AI consensus: bet MISS (misses clustering)'
      : isWait ? 'AI models warming up — wait for stronger signal'
        : 'No AI consensus — skip this round';
  const dirBadge = isBetWin
    ? <span className="inline-flex items-center gap-1 bg-white/25 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider">↑ WIN</span>
    : isBetMiss
      ? <span className="inline-flex items-center gap-1 bg-white/25 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider">↓ MISS</span>
      : null;
  // When inverted, show an "INVERTED" tag so the user knows the prediction was flipped
  const invertedTag = invert ? (
    <span className="inline-flex items-center gap-1 bg-amber-400 text-amber-950 px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider ml-1">
      <Repeat className="w-3 h-3" /> INVERTED
    </span>
  ) : null;

  const winPct = e.totalWeighted > 0 ? (e.winWeighted / e.totalWeighted) * 100 : 0;
  const missPct = e.totalWeighted > 0 ? (e.missWeighted / e.totalWeighted) * 100 : 0;

  return (
    <Card className={`border-0 bg-gradient-to-br ${bg} text-white shadow-xl overflow-hidden`}>
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-center gap-3 sm:gap-4">
          <div className="size-12 sm:size-14 rounded-full bg-white/20 flex items-center justify-center shrink-0">{icon}</div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-[10px] sm:text-xs uppercase tracking-widest opacity-80 flex items-center gap-1">
                <Disc3 className="w-3 h-3" /> AI Ensemble · {e.activeModels}/{e.totalModels} models voting
              </p>
              {dirBadge}
              {invertedTag}
            </div>
            <p className="text-2xl sm:text-3xl font-black leading-none">{displayDecision}</p>
            <p className="text-xs sm:text-sm opacity-90 mt-0.5">{subtitle}</p>
          </div>
          <div className="hidden sm:grid grid-cols-3 gap-3 text-center shrink-0">
            <SxMiniScore label="Confidence" value={e.confidence} />
            <SxMiniScore label="Consensus" value={e.consensus} />
            <SxMiniScore label="AI Accuracy" value={e.ensembleAccuracy} />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3 mt-3 sm:hidden text-center">
          <SxMiniScore label="Conf." value={e.confidence} />
          <SxMiniScore label="Consensus" value={e.consensus} />
          <SxMiniScore label="Accuracy" value={e.ensembleAccuracy} />
        </div>
        {/* Vote breakdown bar */}
        <div className="mt-3 pt-3 border-t border-white/20">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-wider opacity-80 mb-1.5">
            <span className="flex items-center gap-1"><TrendingUp className="w-3 h-3" /> WIN votes: {e.winModels} ({winPct.toFixed(0)}%)</span>
            <span className="flex items-center gap-1">MISS votes: {e.missModels} ({missPct.toFixed(0)}%) <TrendingDown className="w-3 h-3" /></span>
          </div>
          <div className="flex h-3 rounded-full overflow-hidden bg-white/20">
            <div className="bg-emerald-300 transition-all" style={{ width: `${winPct}%` }} />
            <div className="bg-rose-300 transition-all" style={{ width: `${missPct}%` }} />
          </div>
          <div className="flex justify-between text-[10px] opacity-70 mt-1">
            <span>weighted: {e.winWeighted.toFixed(0)}</span>
            <span>{e.missWeighted.toFixed(0)} :weighted</span>
          </div>
        </div>
        {/* Learning stats */}
        <div className="mt-3 pt-3 border-t border-white/20 grid grid-cols-3 gap-3 text-center text-[11px]">
          <div><p className="opacity-70 uppercase tracking-wider">Predictions Evaluated</p><p className="text-lg font-bold tabular-nums">{e.totalEvaluated}</p></div>
          <div><p className="opacity-70 uppercase tracking-wider">Ensemble Accuracy</p><p className="text-lg font-bold tabular-nums">{e.ensembleAccuracy}%</p></div>
          <div><p className="opacity-70 uppercase tracking-wider">Active Models</p><p className="text-lg font-bold tabular-nums">{e.activeModels}/{e.totalModels}</p></div>
        </div>
        <button onClick={onToggleModels} className="mt-3 w-full text-xs opacity-90 hover:opacity-100 flex items-center justify-center gap-1.5 py-1.5 rounded-md bg-white/10 hover:bg-white/20 transition-colors">
          <Cpu className="w-3.5 h-3.5" />
          {showModels ? 'Hide' : 'Show'} all {e.totalModels} model votes
          {showModels ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </CardContent>
    </Card>
  );
}

function SxMiniScore({ label, value }: { label: string; value: number }) {
  const tone = value > 60 ? 'text-emerald-100' : value > 40 ? 'text-amber-100' : 'text-rose-200';
  return (
    <div>
      <p className="text-[9px] uppercase tracking-wider opacity-80">{label}</p>
      <p className={`text-xl font-bold tabular-nums ${tone}`}>{value}</p>
    </div>
  );
}

// ===== Model Votes Panel =====
function SurvivorModelVotes({ ensemble }: { ensemble: EnsembleResult }) {
  const e = ensemble;
  const sorted = [...e.votes].sort((a, b) => {
    if (a.output.prediction !== 'HOLD' && b.output.prediction === 'HOLD') return -1;
    if (a.output.prediction === 'HOLD' && b.output.prediction !== 'HOLD') return 1;
    return b.effectiveWeight - a.effectiveWeight;
  });
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2"><Disc3 className="w-4 h-4 text-fuchsia-500" /> AI Model Votes &amp; Learning</CardTitle>
        <CardDescription className="text-xs">{e.totalModels} models · {e.activeModels} voting · {e.holdModels} on hold · ensemble accuracy {e.ensembleAccuracy}%</CardDescription>
      </CardHeader>
      <CardContent>
        {/* Top performers */}
        <div className="mb-3">
          <p className="text-xs font-semibold text-muted-foreground mb-1.5 flex items-center gap-1.5"><Trophy className="w-3.5 h-3.5 text-amber-500" /> Top Performers (min 5 predictions)</p>
          <div className="flex flex-wrap gap-1.5">
            {e.votes.filter(v => v.stats.total >= 5).sort((a, b) => {
              const aAcc = a.stats.recent.length ? a.stats.recent.reduce((x, y) => x + y, 0) / a.stats.recent.length : 0;
              const bAcc = b.stats.recent.length ? b.stats.recent.reduce((x, y) => x + y, 0) / b.stats.recent.length : 0;
              return bAcc - aAcc;
            }).slice(0, 8).map(v => {
              const acc = v.stats.recent.length ? v.stats.recent.reduce((x, y) => x + y, 0) / v.stats.recent.length * 100 : 0;
              return <Badge key={v.id} variant="outline" className="text-[10px] gap-1">{v.name}<span className={acc >= 50 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>{acc.toFixed(0)}%</span></Badge>;
            })}
            {e.votes.filter(v => v.stats.total >= 5).length === 0 && <p className="text-[11px] text-muted-foreground italic">Keep logging spins — models need ≥5 predictions to rank.</p>}
          </div>
        </div>
        <Separator className="mb-3" />
        {/* All models list — scrollable */}
        <div className="max-h-96 overflow-y-auto space-y-1 pr-1 custom-scroll">
          {sorted.map(v => {
            const acc = v.stats.recent.length ? v.stats.recent.reduce((x, y) => x + y, 0) / v.stats.recent.length * 100 : 0;
            const predColor = v.output.prediction === 'WIN' ? 'bg-emerald-500' : v.output.prediction === 'MISS' ? 'bg-rose-500' : 'bg-zinc-400';
            return (
              <div key={v.id} className="flex items-center gap-2 text-xs py-1 px-2 rounded hover:bg-muted/50">
                <span className={`size-2 rounded-full shrink-0 ${predColor}`} title={v.output.prediction} />
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate">{v.name}</p>
                  <p className="text-[10px] text-muted-foreground truncate">{v.description}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-bold tabular-nums">{v.output.prediction === 'HOLD' ? <span className="text-muted-foreground">HOLD</span> : v.output.prediction}{v.output.confidence > 0 && <span className="text-[10px] text-muted-foreground ml-1">{v.output.confidence.toFixed(0)}%</span>}</p>
                  <p className="text-[10px] text-muted-foreground tabular-nums">w={v.stats.weight.toFixed(2)} · acc={acc.toFixed(0)}% · n={v.stats.total}</p>
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

// ===== Classical Analysis (x4 engine) =====
function SurvivorClassicalAnalysis({ analysis: r }: { analysis: SurvivorAnalysisResult }) {
  return (
    <div className="space-y-4 pt-2">
      <Separator />
      <h2 className="text-sm font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-2"><FlaskConical className="w-4 h-4" /> Detailed Analysis (x4 Engine)</h2>
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Scale className="w-4 h-4 text-rose-500" /> Final Survivor Verdict</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div>
            <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 mb-1 flex items-center gap-1.5"><TrendingUp className="w-3.5 h-3.5" /> Strongest Historical Edge</p>
            <p className="text-muted-foreground">{r.verdict.strongestEdge}</p>
          </div>
          <div>
            <p className="text-xs font-semibold text-rose-600 dark:text-rose-400 mb-1 flex items-center gap-1.5"><TrendingDown className="w-3.5 h-3.5" /> Biggest Trap</p>
            <p className="text-muted-foreground">{r.verdict.biggestTrap}</p>
          </div>
        </CardContent>
      </Card>
      <div className="grid md:grid-cols-2 gap-4">
        <Card>
          <CardHeader><CardTitle className="text-base flex items-center gap-2"><Layers className="w-4 h-4 text-rose-500" /> Sequence Overview</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div><p className="text-xs text-muted-foreground">Total Samples</p><p className="font-semibold tabular-nums">{r.overview.total.toLocaleString()}</p></div>
              <div><p className="text-xs text-muted-foreground">Win Count</p><p className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">{r.overview.winCount.toLocaleString()}</p></div>
              <div><p className="text-xs text-muted-foreground">Miss Count</p><p className="font-semibold tabular-nums text-rose-600 dark:text-rose-400">{r.overview.missCount.toLocaleString()}</p></div>
              <div><p className="text-xs text-muted-foreground">Win Rate</p><p className="font-semibold tabular-nums">{r.overview.winRate.toFixed(2)}%</p></div>
            </div>
            <div>
              <div className="flex justify-between text-xs mb-1"><span className="text-emerald-600 dark:text-emerald-400">Win {r.overview.winRate.toFixed(1)}%</span><span className="text-rose-600 dark:text-rose-400">Miss {r.overview.missRate.toFixed(1)}%</span></div>
              <div className="h-2.5 rounded-full bg-rose-500/30 overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${r.overview.winRate}%` }} /></div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base flex items-center gap-2"><Activity className="w-4 h-4 text-rose-500" /> Current State</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div><p className="text-xs text-muted-foreground">Current Streak</p><p className="font-semibold">{r.current.currentStreak}</p></div>
            <div>
              <p className="text-xs text-muted-foreground mb-1">Last 5 (oldest → newest)</p>
              <div className="flex gap-1.5 flex-wrap">{r.current.last5.map((o, i) => <span key={i} className={`size-7 rounded flex items-center justify-center text-xs font-bold ${o === 'WIN' ? 'bg-emerald-500 text-white' : 'bg-rose-500 text-white'}`}>{o === 'WIN' ? 'W' : 'M'}</span>)}</div>
            </div>
            <div><p className="text-xs text-muted-foreground">Momentum</p><p className="font-semibold">{r.current.momentumLabel} ({r.current.momentumDelta >= 0 ? '+' : ''}{r.current.momentumDelta.toFixed(1)} pts)</p></div>
            <div><p className="text-xs text-muted-foreground">Phase</p><p className="font-semibold">{r.current.phase}</p></div>
          </CardContent>
        </Card>
      </div>
      {/* Streak Analysis */}
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><Repeat className="w-4 h-4 text-rose-500" /> Streak Analysis</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            <div><p className="text-xs text-muted-foreground">Longest Win</p><p className="font-bold text-emerald-600 dark:text-emerald-400">{r.streak.longestWin}</p></div>
            <div><p className="text-xs text-muted-foreground">Longest Miss</p><p className="font-bold text-rose-600 dark:text-rose-400">{r.streak.longestMiss}</p></div>
            <div><p className="text-xs text-muted-foreground">Avg Win Streak</p><p className="font-semibold">{r.streak.avgWin.toFixed(2)}</p></div>
            <div><p className="text-xs text-muted-foreground">Avg Miss Streak</p><p className="font-semibold">{r.streak.avgMiss.toFixed(2)}</p></div>
          </div>
        </CardContent>
      </Card>
      {/* Transitions */}
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><Gauge className="w-4 h-4 text-rose-500" /> Transition Analysis</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm mb-3">
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/15 p-3"><p className="text-xs opacity-80">Win → Win</p><p className="text-xl font-bold tabular-nums">{r.transitions.WW}</p><p className="text-xs opacity-80 tabular-nums">{r.transitions.pWW.toFixed(1)}%</p></div>
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/15 p-3"><p className="text-xs opacity-80">Win → Miss</p><p className="text-xl font-bold tabular-nums">{r.transitions.WM}</p><p className="text-xs opacity-80 tabular-nums">{r.transitions.pWM.toFixed(1)}%</p></div>
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/15 p-3"><p className="text-xs opacity-80">Miss → Win</p><p className="text-xl font-bold tabular-nums">{r.transitions.MW}</p><p className="text-xs opacity-80 tabular-nums">{r.transitions.pMW.toFixed(1)}%</p></div>
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/15 p-3"><p className="text-xs opacity-80">Miss → Miss</p><p className="text-xl font-bold tabular-nums">{r.transitions.MM}</p><p className="text-xs opacity-80 tabular-nums">{r.transitions.pMM.toFixed(1)}%</p></div>
          </div>
          <div className="grid sm:grid-cols-3 gap-3 text-sm">
            <div><p className="text-xs text-muted-foreground">Transition Bias</p><p className="font-semibold">{r.transitions.bias}</p></div>
            <div><p className="text-xs text-muted-foreground">Persistence Avg</p><p className="font-semibold">{r.transitions.persistenceAvg.toFixed(1)}%</p></div>
            <div><p className="text-xs text-muted-foreground">Edge P(W|W)−P(W|M)</p><p className={`font-semibold ${r.transitions.edge >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{r.transitions.edge >= 0 ? '+' : ''}{r.transitions.edge.toFixed(2)} pts</p></div>
          </div>
        </CardContent>
      </Card>
      {/* Risk */}
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><AlertTriangle className="w-4 h-4 text-rose-500" /> Risk Assessment</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Risk Level</span>
            <Badge className={r.risk.level === 'LOW' ? 'bg-emerald-600' : r.risk.level === 'MODERATE' ? 'bg-amber-500' : 'bg-rose-600'}>{r.risk.level}</Badge>
          </div>
          {r.risk.dangerZones.length > 0 && (
            <div><p className="text-xs font-semibold mb-1.5">Danger Zones</p><ul className="space-y-1 text-muted-foreground">{r.risk.dangerZones.map((d, i) => <li key={i} className="flex gap-2"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 text-rose-500 shrink-0" /><span>{d}</span></li>)}</ul></div>
          )}
          {r.risk.avoidConditions.length > 0 && (
            <div><p className="text-xs font-semibold mb-1.5">Avoid Conditions</p><ul className="space-y-1 text-muted-foreground">{r.risk.avoidConditions.map((d, i) => <li key={i} className="flex gap-2"><Ban className="w-3.5 h-3.5 mt-0.5 text-rose-500 shrink-0" /><span>{d}</span></li>)}</ul></div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
