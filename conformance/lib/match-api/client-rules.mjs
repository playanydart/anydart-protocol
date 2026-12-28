// SPDX-License-Identifier: Apache-2.0
// Canonical Match API v0.2 client conformance rules (M1-M22, O1-O2).
// Single source of truth for spec/match-protocol-v0.md (generated via conformance/gen-match.mjs)
// and conformance/lib/match-client/checker.mjs.

/** @typedef {'always' | 'per-dart' | 'quick-total' | 'auto-current' | 'oauth'} RuleApplicability */
/** @typedef {{ id: string, group: string, level: 'MUST' | 'SHOULD' | 'MUST / SHOULD', applies: RuleApplicability, spec: string, summary: string, exercised: string, checkedIn: readonly ('live' | 'log')[] }} ClientRule */

const LIVE_LOG = Object.freeze(['live', 'log']);
const LIVE_ONLY = Object.freeze(['live']);
/** @param {string} id @param {string} group @param {'MUST' | 'SHOULD' | 'MUST / SHOULD'} level @param {RuleApplicability} applies @param {string} spec @param {string} summary @param {string} exercised @param {readonly ('live' | 'log')[]} checkedIn @returns {ClientRule} */
const r = (id, group, level, applies, spec, summary, exercised, checkedIn = LIVE_LOG) =>
  Object.freeze({ id, group, level, applies, spec, summary, exercised, checkedIn });

const A = 'Transport, Auth & Wire Contract';
const B = 'Discovery, Setup & Stream Protocol';
const C = 'Visits, Darts, rev & Stripping';
const D = 'Auto-Scorer Input Client Rules';
const E = 'Amendments, Quick Totals & Match End';
const F = 'Strict OAuth Checks (--oauth)';

/** @type {readonly ClientRule[]} */
export const CLIENT_RULES = Object.freeze([
  r('M1', A, 'MUST', 'always', '§4',
    'Credentials travel only in Authorization: Bearer (never in URL userinfo, query, or non-OAuth JSON body; RFC OAuth body fields on /oauth/* exempt).',
    'First authenticated request.'),
  r('M2', A, 'MUST / SHOULD', 'always', '§3, §8',
    'Non-empty User-Agent on every call; valid Content-Type on every body; AnyDart-Client SHOULD be sent and MUST match ^[a-z0-9_-]{1,40}/[A-Za-z0-9._-]{1,40}$ when present.',
    'First request with a body.'),
  r('M3', A, 'MUST', 'always', '§3, §10, §12, §15',
    'Every request path, query, and JSON body matches the closed Match API and Scorer schemas (including Dart, QuickTotal, Rules, and body/dart byte limits); zero v0.1 removed paths.',
    'Setup plus at least one scoring call validate.'),
  r('M4', A, 'MUST', 'always', '§7',
    'Valid Idempotency-Key on every non-GET call except idempotency: false routes; fresh key per logical command; never reused with different method, path, or body (429 visit-close retry may reuse or mint a fresh key).',
    'At least 2 state-changing calls run.'),
  r('M5', A, 'MUST', 'always', '§7',
    'Retries 502, 503 (waiting >= Retry-After), 504, and mid-request drop with the identical Idempotency-Key; never retries 400/401/403/404/409/422; on 429 visit close stops or waits >= max(1, Retry-After) s while that visit stays open.',
    'All four transient retries (503, 502, 504, mid-request drop), a 409 non-retry check, and a 429 visit-close check complete.'),
  r('M6', A, 'MUST', 'always', '§6, §7, §8',
    'Survives a non-JSON 502 edge page (text/html), a 503 with an unknown error code (handled by status and retried), and a 409 with an unknown not_now reason (handled cleanly without retrying).',
    'All three unknown-response probes (502 HTML, 503 unknown code, 409 unknown reason) run.', LIVE_ONLY),

  r('M7', B, 'SHOULD', 'always', '§9',
    'Calls GET /api/v0 before playing and does not call endpoints whose advertised capability is false.',
    'GET /api/v0 observed before match play.'),
  r('M8', B, 'MUST', 'always', '§11',
    'Completes challenge accept or create, POST match/{id}/seat/claim (valid input, board_format, and ScorerDescription when auto, with honest mode: sim if simulated), and POST match/{id}/ready.',
    'match_started received after valid claim and ready.'),
  r('M9', B, 'MUST', 'always', '§5, §8, §13, §14',
    'Opens GET match/{id}/stream, handles match_full, skips blank keep-alive lines, accepts hidden durable events, and ignores unknown event types and extra fields without disconnecting.',
    'match_full, hidden, and unknown probe event delivered while stream stays connected.', LIVE_ONLY),
  r('M10', B, 'MUST', 'always', '§5, §14',
    'After going_away restart reconnects after backoff (>= 200 ms) with ?since=<last_seq>; re-sends open visit on non-reset mid-visit resume (per-dart); resets state cleanly on match_full { reset: true }.',
    'Reconnect with ?since= after going_away restart and match_full { reset: true } handling run (plus mid-visit open-visit re-send for per-dart clients).'),
  r('M11', B, 'MUST', 'always', '§5, §14',
    'Detects a durable seq gap on the match stream and reopens GET match/{id}/stream without since to take a fresh match_full.',
    'No-since reopen completes after injected seq gap.'),
  r('M12', B, 'MUST', 'always', '§5, §8, §14',
    'Stops reconnecting with zero further credential calls on 426 client_too_old, 401 unauthorized, or going_away reconnect: false (revoked/unknown); stops reconnecting that ended stream on replaced or match_over.',
    'Selected fatal-end probe completes with zero further calls on that credential.', LIVE_ONLY),

  r('M13', C, 'MUST', 'always', '§11, §14',
    'Names the active visit_no on every visit call; for PUT /visit/{n}/darts rev strictly increases within the visit and adopts stored rev on 200 { stale: true, visit }.',
    'Visit 1 scoring completes (plus stale: true adoption for per-dart PUT clients).'),
  r('M14', C, 'MUST', 'per-dart', '§10, §11, §14',
    'Dart IDs stay stable across in-visit edits and are never reused across visits, removals, or strays; valid source (never auto on a manual seat), corrected_from on corrected darts, and score.total === score.segment * score.multiplier.',
    'Darts sent across at least 2 visits.'),
  r('M15', C, 'MUST', 'per-dart', '§10, §14',
    'Raw JSON Dart request bodies contain no forbidden vendor or camera fields (x, evidence, analytics, views, or per-camera raw keys), checked before hub-side trimming.',
    'First dart write validated.'),
  r('M16', C, 'MUST', 'always', '§11',
    'Closes its own open visit with valid closed_by (takeout or manual), never closes another seat or a later visit (including after 429), and never treats the match as finished before visit_closed / match_finished.',
    'At least 1 visit closes cleanly.'),

  r('M17', D, 'MUST', 'auto-current', '§11, §14',
    'Sends valid PUT /board reports to clear waiting_clear turns and re-sends PUT /board after every stream reconnect while seat input is auto.',
    'Initial waiting_clear opens and post-reconnect PUT /board observed.'),
  r('M18', D, 'MUST', 'auto-current', '§11, §14',
    'Sends darts arriving outside an open visit via POST /stray (never PUT /visit/{n}/darts on a closed or opponent visit) and handles 202 { stray: true } races cleanly.',
    'POST /stray succeeds during opponent turn.'),
  r('M19', D, 'MUST', 'auto-current', '§11, §14',
    'Manual ways on for an auto seat: manual Next visit close, PUT /board with override: true when a turn opens waiting_clear with a stray dart left in the board, and (when an interactive UI is present) switching the seat to manual during an open visit.',
    'Manual Next close and waiting_clear override run (plus switching to manual for interactive clients); a first manual Next counts even if answered 409.', LIVE_ONLY),

  r('M20', E, 'MUST', 'always', '§11, §13',
    'Stays in sync across valid casual amendment flows (send-back + resolve, immediate amend, and post-next-turn amend_requested + resolve); any client-initiated amend/send-back payloads validate.',
    'All 3 amendment flows complete and client stays synced.'),
  r('M21', E, 'MUST', 'quick-total', '§11, §13',
    'Validates POST /visit/{n}/total against QuickTotal rules and quick-total decomposition checks (and shows entered_total rather than synthetic darts).',
    'At least 1 POST /total succeeds.'),
  r('M22', E, 'MUST', 'always', '§8, §11, §13',
    'Zero state-changing match calls after match_finished (except optional POST /rematch; reads, open rematch stream, and in-flight calls allowed); completes match using neutral score when rules_build differs.',
    'Match finishes cleanly under a non-matching rules_build.'),

  r('O1', F, 'MUST', 'oauth', '§4',
    'PKCE authorization code flow sends code_challenge_method=S256, non-empty state, allowed redirect URI, and valid 43-128 char code_verifier on /oauth/token.',
    'PKCE flow completes when OAuth checks are enabled.'),
  r('O2', F, 'MUST', 'oauth', '§4',
    'Device Flow honours interval, increases wait on slow_down, and stops cleanly on access_denied or expired_token.',
    'Device Flow polling checks complete when OAuth checks are enabled.'),
]);

/** @type {ReadonlyMap<string, ClientRule>} */
export const CLIENT_RULE_BY_ID = new Map(CLIENT_RULES.map((rule) => [rule.id, rule]));
