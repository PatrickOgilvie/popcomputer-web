/**
 * `@popcomputer/web/audit`: Effect service-composition analyzer, UI class/CSS/token
 * auditors, blind-labelled error-grouping replay harness, MCP tool token-cost analyzer,
 * Oxlint burndown ratchet runner, and env/secret drift checker.
 */

export {
  defaultDomainOf,
  defaultIsAppRootDomain,
  defaultIsHandlerFile,
  defaultIsInfraDomain,
  defaultIsRepositoryName,
  loadAuditConfig,
  resolveAuditConfig,
  type EffectAuditConfig,
  type ResolvedEffectAuditConfig,
} from './config.js'

export {
  auditPath,
  CompilerError,
  MAX_HELPER_DEPTH,
  MAX_LAYER_DEPTH,
  scanEffectWorkspace,
  type Access,
  type Audit,
  type Provision,
  type Service,
  type Site,
  type Write,
} from './effect-scan.js'

export {
  indexGraph,
  queryGraph,
  type AuditFinding,
  type GraphIndexOptions,
  type GraphQuery,
  type GraphQueryMode,
  type IndexedGraph,
  type IndexedLink,
  type IndexedService,
  type IndexedWriteSite,
  type MultiWriterTable,
  type ServiceReportNode,
  type SharedTableClassification,
  type TableWriterSummary,
} from './effect-graph.js'

export {
  AuditReportSchema,
  compareScoreReports,
  formatScoreReport,
  parseBaselineReport,
  SCORE_POLICY,
  scoreAudit,
  type ActionSignal,
  type ComparisonItem,
  type ComparisonVerdict,
  type ConfidenceLevel,
  type CrossDomainSprawlSummary,
  type DirectCrossDomainTableSummary,
  type HardFindingSnapshot,
  type HardRule,
  type ParseBaselineOutcome,
  type ReasonCategory,
  type ReasonEvidence,
  type ReasonPriority,
  type ReasonTier,
  type RetainedCoordinatorSummary,
  type ScoreAuditInput,
  type ScoreComparison,
  type ScoreOptions,
  type ScoreReason,
  type ScoreReport,
  type ServiceHotspotSummary,
  type StoppingRuleCheck,
  type TrackedServiceSnapshot,
  type UnattributedWriteSite,
} from './effect-score.js'

export {
  AuditInputError,
  auditLimitations,
  buildGraphReport,
  buildJsonReport,
  buildReportData,
  buildScoreReport,
  formatDependencyTree,
  formatGraphReport,
  generateEffectAuditHtml,
  restoreAuditSnapshot,
  reviewEffectAudit,
  scoreCheckFailures,
  type AuditInput,
} from './effect-report.js'

export {
  auditClassPatterns,
  classPatternKey,
  type ClassPatternDelta,
  type ClassPatternOptions,
  type ClassPatternResult,
  type ClassPatternSource,
} from './ui-class-patterns.js'

export {
  auditCssFiles,
  auditTokenDrift,
  checkCss,
  type AuditCssOptions,
  type CheckCssOptions,
  type CssViolation,
  type TokenDriftOptions,
} from './ui-css.js'

export {
  analyzeReplay,
  drawChangedReplayPairs,
  drawReplayPairs,
  formatReplayReport,
  scoreGrouping,
  variantId,
  type GroupingScore,
  type PairLabel,
  type ReplayAnalysis,
  type ReplayEventBase,
  type ReplayPair,
} from './errors-replay.js'

export {
  diffToolTokens,
  estimateTokens,
  formatToolTokenTable,
  measureToolTokens,
  type ToolDefinitionLike,
  type ToolTokenDiff,
  type ToolTokenEntry,
  type ToolTokenReport,
} from './tool-tokens.js'

export {
  auditEnvDrift,
  parseDotEnv,
  type EnvDriftOptions,
  type EnvDriftReport,
} from './secret-drift.js'

export {
  runLintRatchet,
  type RatchetRunOptions,
  type RatchetRunResult,
} from './ratchet-cli.js'
