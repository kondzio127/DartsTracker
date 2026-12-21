# DartsTracker master handover — milestones 2.6c.3 and 2.6c.4 closed

## Product vision

DartsTracker is an offline-first commercial React Native application for Android and iOS. Current functionality covers X01, Around the Clock practice, Standard practice, player management, match history, player statistics, recommendations and dartboard input. Planned capabilities include additional practice games, advanced deterministic statistics, dartboard heatmaps, Smart Insights, personalised training and AI-assisted coaching. Potential premium features must build on accurate, inspectable gameplay evidence.

The product has never been externally distributed and has no customers. Individual dart and practice-attempt evidence therefore remains the product foundation: persistence may change when information is committed, but it must not replace detailed observations with aggregates or fabricate targets, coordinates or outcomes.

## Developer and working relationship

Independent developer works on Windows with VS Code, Codex and Claude Code. ChatGPT serves as architectural adviser, correctness reviewer, product-planning partner and mentor. Coding agents perform implementation and executable testing. Work should balance correctness, maintainability, delivery speed and usage allowance; prefer simple designs over unnecessary infrastructure.

Use a new conversation for an independent review or meaningful scope change; use an existing conversation when continuity matters. Treat implementation claims as evidence-backed only when commands, artifacts or test output support them.

## Current technical architecture

- React Native 0.88.1, Expo 58.1.1, TypeScript 6.0.3, React 19.3.0, Expo SQLite 58.0.18, React Navigation 7.1.28, react-native-svg 15.16.0, react-native-safe-area-context 5.11.1.
- Pure domain rules live under [src/engine/](src/engine/) and application transitions under [src/application/](src/application/). X01 scoring uses [x01Operations.ts](src/application/x01Operations.ts) and [x01.ts](src/engine/x01.ts). Practice uses [practiceOperations.ts](src/application/practiceOperations.ts) and the practice engines.
- Ordinary gameplay state remains the AsyncStorage-backed store in [src/store/gameStore.ts](src/store/gameStore.ts). Ordinary Android, iOS and web behavior was not cut over to commercial SQLite.
- The development Android entry is [android-gameplay/index.tsx](android-gameplay/index.tsx), with [android-gameplay/store.ts](android-gameplay/store.ts) and [android-gameplay/controller.ts](android-gameplay/controller.ts). It is gated to Android development builds and redirects only the Android debug bundle.
- Fresh SQLite schema and runtime are under [src/database/](src/database/), with migrations 001–006 unchanged. [databaseOwner.ts](src/database/databaseOwner.ts) serializes native access, configures foreign keys/WAL/FULL synchronization, guards transactions and quarantines uncertain outcomes.
- Repositories are [x01Repository.ts](src/database/repositories/x01Repository.ts), [classicRepository.ts](src/database/repositories/classicRepository.ts), [standardPracticeRepository.ts](src/database/repositories/standardPracticeRepository.ts) and [playerRepository.ts](src/database/repositories/playerRepository.ts). Repository write plans preserve individual dart and attempt rows.
- [persistenceCoordinator.ts](src/application/persistenceCoordinator.ts), [gameCommandJournal.ts](src/database/gameCommandJournal.ts), canonical receipts and revision evidence provide exact command identity, pending-slot recovery, acknowledgement/sealing, stale-input rejection and fail-closed uncertainty handling.
- Native installation identity, writer ownership and independent revision evidence are implemented through [nativeFreshGameRuntime.ts](src/database/nativeFreshGameRuntime.ts), [nativeRevisionEvidence.ts](src/database/nativeRevisionEvidence.ts), [freshGameRuntime.ts](src/database/freshGameRuntime.ts) and the native ownership module under [native-harness/modules/](native-harness/modules/).
- Milestone 2.6c.3 adds an ordered local working projection in [controller.ts](android-gameplay/controller.ts). It permits ordinary darts and practice attempts to update before durable acknowledgement, bounds pending work at nine, retains one writer, preserves exact contexts and blocks at required boundaries. It does not change ordinary app storage.

## Milestone history and decisions

Previous milestones inventoried historical sources, implemented staged import/reconciliation work and completed independent verification. Historical certification and commercial migration remain deferred because there are no external users and no approved customer-data cutover.

The fresh SQLite runtime was built as an isolated, authority-bound store. Native harness work added writer ownership, installation identity, WAL checks, revision evidence and fault exercises. Android SQLite gameplay integration then proved the debug-only entry, native build, restoration, match/practice operations and recovery on an API 37 emulator.

Personal UAT found 200–500 ms input delays, Android SVG dartboard label defects, Automatic X01 Undo inconsistency, Classic layout redundancy and deprecated SafeAreaView usage. Milestone 2.6c.3 addresses these through a development-only responsiveness experiment rather than weakening SQLite durability.

## Latest persistence design

The Android development adapter retains an immediate working projection and one ordered background writer. X01 darts and visit completion are saved atomically with record-visit. Ordinary Automatic and Manual visits progress without waiting for acknowledgement. The nine-operation queue counts durable groups, including individual practice attempts. At capacity, input is refused with visible backpressure until space returns. Partial visits checkpoint after 1.5 seconds of inactivity or at lifecycle boundaries. Continuous input, backlog or suspension can delay persistence. Process termination can lose unsent work.

Exact command receipts reconcile interrupted commits. Rejected prefixes preserve dependent work for explicit recovery decisions. Gesture contexts prevent stale input across turns, corrections and navigation. A deferred pause uses an ordinary slot when capacity returns.

Final match results await durable acknowledgement. Immediate Match Summary offers Undo Last Dart, restoring the original match, leg, player and previous darts in one guarded correction. Automatic and Manual scoring are supported. The ordinary AsyncStorage adapter uses its serialized confirmation writer. Done or restart expires the immediate correction opportunity. Historical details are read-only. The redesigned summary includes authoritative statistics, multiplayer comparison and a credited-visit distribution chart.

## Statistical and intelligent-training requirements

Future analytics require individual dart scores, segment, multiplier, throw order, player/match/leg/visit/session relationships, explicit misses and busts, checkout evidence, timestamps, practice target/outcome/progression data, multiplayer order and genuine landing coordinates with provenance when the input method supplies them. Unknown observations must remain unknown; zero is not a substitute. Intended targets and physical coordinates must never be fabricated.

The latest implementation preserves these capabilities by reusing repository write plans and storing each accepted dart/attempt separately. Local projection is temporary; permanent statistics are based on committed records. Relevant files include [x01Writes.ts](src/database/repositories/x01Writes.ts), [standardPracticeCommands.ts](src/database/repositories/standardPracticeCommands.ts), [x01Records.ts](src/database/repositories/x01Records.ts), [standardPracticeRecords.ts](src/database/repositories/standardPracticeRecords.ts), [src/utils/stats.ts](src/utils/stats.ts), [src/utils/practiceStats.ts](src/utils/practiceStats.ts), and [tests/androidResponsiveness.test.cjs](tests/androidResponsiveness.test.cjs).

## Current checkpoint and verification

Milestones 2.6c.3 and 2.6c.4 are approved for development by the product owner following focused independent ChatGPT review. Normal gameplay responsiveness and Match Summary are accepted. The dedicated persistence development phase is closed. Historical migration certification and commercial activation remain deferred.

- Parent checkpoint 294509c (review/milestone-2.6c.2).
- Implementation branch feat/milestone-2.6c.3, worktree build/review-worktrees/milestone-2.6c.3. Publication target feat/sqlite-repositories.
- Reported implementation verification: 626/626 full regression tests on Node 22.17.0 and 24.16.0, TypeScript and whitespace checks, Android API 37 recovery and all four browser audits.
- Independent approval supplied by the product owner: 125 TypeScript modules freshly transpiled with TypeScript 6.0.3 and 107/107 targeted tests passed using file-backed SQLite.
- Detailed evidence: [responsiveness review](src/database/repositories/android-gameplay-responsiveness-review.md) and [Match Summary review](src/database/repositories/match-summary-gameplay-polish-review.md).
- Development SQLite remains opt-in. Commercial release gates include physical-device verification, release performance, signed upgrades, backup and transfer, physical power-loss limitations, native iOS verification and commercial activation approval. The bounded unsaved input window remains a product durability consideration.

## Roadmap

1. Milestone 2.7 — Settings and Data Management.
2. Additional practice games, deterministic advanced statistics and visualisations.
3. Smart Insights and AI coaching built on committed evidence.
4. Physical-device testing, signed upgrades, backup/restore and transfer policy, native iOS verification, beta testing and commercial release readiness.