# Synthetic historical source fixtures

Each entry in [values.cjs](values.cjs) is a JavaScript string as returned by AsyncStorage, or null for a missing key. Every ID, timestamp and gameplay observation is synthetic. No fixture was collected from an installation. See the [writer and mapping inventory](../../../src/database/repositories/historical-source-inventory.md) for evidence by Git revision.

| Fixture | Provenance and expected distinction |
| --- | --- |
| missing, empty, whitespace, jsonNull, emptyObject, nullState, malformed | Synthetic acquisition and grammar cases. Missing differs from present empty, JSON null, valid but unrecognized shape and invalid JSON. |
| v1 | Writer-shaped from the later v1 writer cf156e8, using individual scores without landing metadata, legacy Classic aggregate counters, two distinct IDs with equal names, a hidden player, and a timestamp tie where source order differs from ID order. The literal adds synthetic surrounding whitespace. |
| v1PaddedVisitTotals | Writer-shaped from the 73537b3 Scoreboard and X01 engine together. The entry occupies the first score slot and two zeros are padding. The bust preserves an attempted total of 80 and the legacy checkout from 81 establishes no final dart. |
| v2 | Writer-shaped from 7a8b360. Status-less archived/current X01 copies, editable draft and Classic checkpoints, with no Classic Undo field. |
| v3 | Writer-shaped from a48d5ca. Explicit abandonment and saved abandonment time. |
| v4 | Writer-shaped from 658b1e4 and later serializers. Coherent duplicated X01 match with distinct open leg, and a Classic workspace with explicit empty Undo. |
| versionless, earlyZero, flatState, futureEnvelope | Synthetic. The first two have recognizable state envelopes. Flat and future shapes have no verified historical writer. |
| numericLexemes | Synthetic original number tokens that JavaScript parses as version 4, a rounded integer, and zero from underflow. Also retains the exact RFC3339 offset timestamp text. |
| duplicateMembers | Literal synthetic JSON with repeated envelope version, repeated players member and equal decoded names spelled name and escaped u006eame. A last-value parse loses the earlier copies. |
| duplicateIds, brokenReferences, conflictingCopies | Synthetic duplicate player/match identities, a missing player, contradictory match/leg/visit IDs, and disagreement between active and archived X01 rules. |
| manualCheckout, manualBust | Writer-shaped from d50a002 onward. Terminal draft outcome with one editable dart and no committed visit or winner. |
| committedCheckout, committedMatchFinish | Synthetic reproductions of the stranded committed visit supported by the 3c4332d hydration recovery. Recovery starts a new leg in the first fixture and makes a match terminal in the second. The originals have no generated next-leg ID or recovery finish time. |
| partialX01 | Literal synthetic evidence. Score-only order, positional null, contradictory score/landing, observed zero/miss metadata, absent summary, empty score array and explicit null outcome. |
| classicWinningUndo, classicAmbiguousUndo | First is writer-shaped from 658b1e4 with a valid custom maxTarget of 1 and one winning result linked by the full original transition. Second is a synthetic ambiguity with a two-item suffix and indistinguishable result fields. The source history must not be truncated to resolve it. |
| classicMissingAggregates | Synthetic incomplete old aggregate. Current hydration renders defaults that the original does not supply. |
| practiceV1, practiceV2, practiceReview | Writer-shaped from 1aeb7a0 with active detailed v1, paused mixed v2, and one completed history session under editable review. Preserve ordinals and post-Undo gaps, reported target outcomes, actual miss and bull landing separately. |
| practiceInvalidV1, practiceFuture, practiceFutureRules, practiceReviewConflict, practicePartial | Synthetic v1 with an illegal reported outcome, unknown payload/rules, two competing editable pointers, and a known prefix followed by contradictory target evidence. |
| unicodeAndUnknown | Original CRLF/LF, emoji and non-ASCII text, raw and escaped lone surrogates, NUL escape, slash escape, numeric lexemes (negative zero, overflow), plus unknown members including an inert __proto__ key. The JS source builds actual lone code units using string escapes, since the source file is valid UTF-8. |

Run npm test to compile and execute the suite, or after compilation use node --test tests/historicalSourceFixtures.test.cjs. The parity tests load the production Zustand adapter with its existing memory-only fake for the native boundary. They seed the frozen fixture strings into a disposable map, capture rewrites in that map and verify the original remains identical. Tests use Node's UTF-16LE buffer implementation as a byte-level oracle. The duplicate-aware extraction and native bridge codec are future deliverables. The malformed fixtures stay as authored; do not reserialize them to prepare test input.
