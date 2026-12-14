const fs = require('node:fs');
const path = require('node:path');

const android = 'android/src/main/java/expo/modules/sqlite/';
const cpp = 'android/src/main/cpp/';
const edits = [
  [android + 'SQLiteOptions.kt', 'val finalizeUnusedStatementsBeforeClosing: Boolean = true',
    'val finalizeUnusedStatementsBeforeClosing: Boolean = true,\n  val dartsHarnessMode: String = "normal"'],
  ['ios/SQLiteOptions.swift', 'var finalizeUnusedStatementsBeforeClosing: Bool = true',
    'var finalizeUnusedStatementsBeforeClosing: Bool = true\n  var dartsHarnessMode: String = "normal"'],
  [android + 'NativeDatabaseBinding.kt', 'external fun sqlite3_open(dbPath: String): Int',
    'external fun sqlite3_open(dbPath: String): Int\n  external fun dartsOpenExisting(path: String, mode: String): Int'],
  [cpp + 'NativeDatabaseBinding.h', 'int sqlite3_open(const std::string &dbPath);',
    'int sqlite3_open(const std::string &dbPath);\n  int dartsOpenExisting(const std::string &path, const std::string &mode);'],
  [cpp + 'NativeDatabaseBinding.cpp', '      makeNativeMethod("sqlite3_open", NativeDatabaseBinding::sqlite3_open),',
    '      makeNativeMethod("sqlite3_open", NativeDatabaseBinding::sqlite3_open),\n      makeNativeMethod("dartsOpenExisting", NativeDatabaseBinding::dartsOpenExisting),'],
  [cpp + 'NativeDatabaseBinding.cpp', 'int NativeDatabaseBinding::sqlite3_prepare_v2(',
    [
      'int NativeDatabaseBinding::dartsOpenExisting(const std::string &path, const std::string &mode) {',
      '  if (mode != "writer" && mode != "readonly" && mode != "immutable") return SQLITE_MISUSE;',
      '  const int flags = mode == "writer" ? SQLITE_OPEN_READWRITE : SQLITE_OPEN_READONLY;',
      '  int rc = ::exsqlite3_open_v2(path.c_str(), &db, flags | SQLITE_OPEN_NOFOLLOW |',
      '      (mode == "immutable" ? SQLITE_OPEN_URI : 0), nullptr);',
      '  if (rc == SQLITE_OK && mode == "writer" && ::exsqlite3_db_readonly(db, "main") != 0) {',
      '    rc = SQLITE_READONLY;',
      '  }',
      '  if (rc != SQLITE_OK && db) {',
      '    const int extended = ::exsqlite3_extended_errcode(db);',
      '    if (extended != SQLITE_OK) rc = extended;',
      '    ::exsqlite3_close(db);',
      '    db = nullptr;',
      '  }',
      '  return rc;',
      '}',
      '',
      'int NativeDatabaseBinding::sqlite3_prepare_v2(',
    ].join('\n')],
  [android + 'SQLiteModule.kt', '  // region JavaScript members',
    '  @JS\n  fun dartsHarnessOpenModes(): Int = 1\n\n  // region JavaScript members'],
  [android + 'SQLiteModule.kt',
    '      val dbPath = ensureDatabasePathExists(databasePath)\n      connection = DatabaseConnection(databasePath, options)\n      if (connection.ref.sqlite3_open(dbPath) != NativeDatabaseBinding.SQLITE_OK) {\n        throw OpenDatabaseException(databasePath)\n      }',
    [
      '      connection = DatabaseConnection(databasePath, options)',
      '      val mode = options.dartsHarnessMode',
      '      val result = if (mode == "normal") connection.ref.sqlite3_open(ensureDatabasePathExists(databasePath)) else {',
      '        val path = if (mode == "immutable") android.net.Uri.fromFile(File(databasePath)).toString() + "?immutable=1" else databasePath',
      '        connection.ref.dartsOpenExisting(path, mode)',
      '      }',
      '      if (result != NativeDatabaseBinding.SQLITE_OK) {',
      '        throw OpenDatabaseException(databasePath, "SQLite open result $result ($mode)")',
      '      }',
    ].join('\n')],
  ['ios/SQLiteModule.swift', '  // MARK: - Module functions',
    '  @JS\n  func dartsHarnessOpenModes() -> Int { 1 }\n\n  // MARK: - Module functions'],
  ['ios/SQLiteModule.swift',
    '          let path = try ensureDatabasePathExists(path: databasePath)\n          if exsqlite3_open(path.toFilePath(), &db) != SQLITE_OK {\n            throw DatabaseException()\n          }',
    [
      '          let mode = options.dartsHarnessMode',
      '          if mode == "normal" {',
      '            let path = try ensureDatabasePathExists(path: databasePath)',
      '            if exsqlite3_open(path.toFilePath(), &db) != SQLITE_OK { throw DatabaseException() }',
      '          } else {',
      '            var flags: Int32 = SQLITE_OPEN_NOFOLLOW',
      '            var path = databasePath',
      '            switch mode {',
      '            case "writer": flags |= SQLITE_OPEN_READWRITE',
      '            case "readonly": flags |= SQLITE_OPEN_READONLY',
      '            case "immutable":',
      '              flags |= SQLITE_OPEN_READONLY | SQLITE_OPEN_URI',
      '              path = URL(fileURLWithPath: databasePath).absoluteString + "?immutable=1"',
      '            default: throw DatabaseException()',
      '            }',
      '            let result = exsqlite3_open_v2(path, &db, flags, nil)',
      '            if result != SQLITE_OK || (mode == "writer" && exsqlite3_db_readonly(db, "main") != 0) {',
      '              if let db { exsqlite3_close(db) }',
      '              throw DatabaseException()',
      '            }',
      '          }',
    ].join('\n')],
];

// The host always builds this version from source. Prepare all replacements before writing any.
function planPatches(sqlite) {
  const data = JSON.parse(fs.readFileSync(path.join(sqlite, 'package.json'), 'utf8'));
  if (data.version !== '58.0.18') throw new Error('This harness open-mode patch requires expo-sqlite 58.0.18');
  const output = new Map();
  for (const [relative, before, after] of edits) {
    const file = path.join(sqlite, relative);
    const original = output.get(file) ?? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    if (original.includes(after)) continue;
    if (original.split(before).length !== 2) throw new Error('Unexpected SQLite source at ' + relative);
    output.set(file, original.replace(before, () => after));
  }
  return output;
}

module.exports = { planPatches };

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const sqlite = path.join(root, 'node_modules', 'expo-sqlite');
  if (process.argv[2] !== '--isolated-host' || path.resolve(process.cwd()) !== root ||
      !path.basename(root).startsWith('darts-native-harness-host') ||
      fs.realpathSync(sqlite) !== fs.realpathSync(root) + path.sep + path.join('node_modules', 'expo-sqlite')) {
    throw new Error('Run with --isolated-host inside a disposable darts-native-harness-host checkout with its own npm ci');
  }
  if (['android', 'ios'].some(dir => fs.existsSync(path.join(root, dir)))) {
    throw new Error('Prepare the isolated host before Expo generates native projects');
  }
  const patches = planPatches(sqlite);
  const manifestPath = path.join(root, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.main = 'native-harness/index.tsx';
  manifest.expo = { ...manifest.expo, autolinking: {
    ...manifest.expo?.autolinking,
    nativeModulesDir: './native-harness/modules',
    buildFromSource: ['expo-sqlite'],
  } };
  for (const [file, output] of patches) fs.writeFileSync(file, output);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log('Prepared isolated source-build host. Supply approved identifiers only in this copy if Expo requires them.');
}
