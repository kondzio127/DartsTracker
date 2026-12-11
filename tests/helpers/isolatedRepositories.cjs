const base = '../../build/engine-tests/src/database/';
const { createCommandAuthority } = require(base + 'repositories/commandProtocol.js');
const context = (schemaVersion = 5) => ({ kind: 'isolated-legacy', schemaVersion });
const isolated = (factory) => (database, version) => factory(createCommandAuthority(database, context(version)));

exports.createPlayerRepository = isolated(require(base + 'repositories/playerRepository.js').createPlayerRepository);
exports.createX01Repository = isolated(require(base + 'repositories/x01Repository.js').createX01Repository);
exports.createClassicRepository = isolated(require(base + 'repositories/classicRepository.js').createClassicRepository);
exports.createStandardPracticeRepository = isolated(require(base + 'repositories/standardPracticeRepository.js').createStandardPracticeRepository);
exports.createRepositoryPorts = (database) => require(base + 'repositoryPersistence.js').createRepositoryPorts(database, context());
