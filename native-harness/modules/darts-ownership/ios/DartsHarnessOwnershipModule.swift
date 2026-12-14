import Darwin
import ExpoModulesCore
import Foundation

private let namespace = "darts-sqlite-harness-v1"
private let recordLimit = 262_144

private func failure(_ message: String) -> NSError {
  NSError(domain: "DartsHarnessOwnership", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: message])
}

private func nonce() -> String { UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "") }

private func entry(_ url: URL) throws -> stat? {
  var info = stat()
  if lstat(url.path, &info) == 0 { return info }
  if errno == ENOENT { return nil }
  throw failure("Cannot inspect harness file")
}

private func regular(_ url: URL) throws -> stat? {
  guard let info = try entry(url) else { return nil }
  guard (info.st_mode & mode_t(S_IFMT)) == mode_t(S_IFREG), info.st_nlink == 1 else {
    throw failure("Unsupported harness file identity")
  }
  return info
}

private func sidecar(_ game: URL, _ suffix: String) -> URL { URL(fileURLWithPath: game.path + suffix) }

private func requireVacant(_ game: URL) throws {
  for suffix in ["", "-wal", "-shm", "-journal"] {
    if try entry(sidecar(game, suffix)) != nil { throw failure("Harness database or sidecar already exists") }
  }
}

private func syncDir(_ dir: URL) throws {
  let fd = Darwin.open(dir.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
  guard fd >= 0 else { throw failure("Cannot open harness directory for sync") }
  defer { Darwin.close(fd) }
  guard fsync(fd) == 0 else { throw failure("Cannot sync harness directory") }
}

private func createDir(_ dir: URL) throws {
  if try entry(dir) != nil { return }
  let parent = dir.deletingLastPathComponent()
  try createDir(parent)
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
  try syncDir(parent)
}

private func readRecord(_ record: URL) throws -> String? {
  guard let info = try regular(record) else { return nil }
  guard info.st_size > 0, info.st_size <= recordLimit else { throw failure("Invalid harness evidence size") }
  return try String(contentsOf: record, encoding: .utf8)
}

private func durableWrite(_ target: URL, _ data: Data) throws {
  let dir = target.deletingLastPathComponent()
  let temporary = dir.appendingPathComponent(".darts-" + nonce())
  defer { try? FileManager.default.removeItem(at: temporary) }
  try data.write(to: temporary, options: .withoutOverwriting)
  let fd = Darwin.open(temporary.path, O_RDONLY | O_CLOEXEC)
  guard fd >= 0 else { throw failure("Cannot open harness record for sync") }
  defer { Darwin.close(fd) }
  guard fsync(fd) == 0, rename(temporary.path, target.path) == 0 else { throw failure("Cannot install harness record") }
  try syncDir(dir)
}

private final class Lease {
  let game: URL
  let record: URL
  let fd: Int32
  var revoked = false

  init(game: URL, record: URL, fd: Int32) {
    self.game = game
    self.record = record
    self.fd = fd
  }
}

// Retain ownership across JS bridge reloads until explicit close or process exit.
private final class LockedLeases: @unchecked Sendable {
  let mutex = NSLock()
  var leases: [String: Lease] = [:]

  func withLease<T>(_ token: String, _ operation: (Lease) throws -> T) throws -> T {
    mutex.lock()
    defer { mutex.unlock() }
    guard let lease = leases[token], !lease.revoked else { throw failure("Native writer lease is missing or revoked") }
    return try operation(lease)
  }
}

private let owners = LockedLeases()

private func witness(_ game: URL) throws -> [String: Any] {
  guard let main = try regular(game) else { throw failure("Established harness database is missing") }
  let walFile = sidecar(game, "-wal")
  let wal = try regular(walFile)
  let shm = try regular(sidecar(game, "-shm"))
  guard try entry(sidecar(game, "-journal")) == nil, shm == nil || wal != nil else {
    throw failure("Inconsistent SQLite sidecars")
  }
  var header = ""
  if let wal, wal.st_size > 0 {
    let stream = try FileHandle(forReadingFrom: walFile)
    defer { try? stream.close() }
    header = try (stream.read(upToCount: 32) ?? Data()).map { String(format: "%02x", $0) }.joined()
  }
  func stamp(_ info: stat?) -> String {
    guard let info else { return "-" }
    return "\(info.st_dev):\(info.st_ino):\(info.st_size):\(info.st_mtimespec.tv_sec):\(info.st_mtimespec.tv_nsec)"
  }
  return ["stamp": stamp(main) + "/" + stamp(wal), "wal": wal != nil, "walSize": wal?.st_size ?? 0, "header": header]
}

public final class DartsHarnessOwnershipModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DartsHarnessOwnership")

    AsyncFunction("acquire") { (scenario: String, enroll: Bool) -> [String: String] in
      guard scenario.range(of: "^[a-z][a-z0-9-]{0,30}$", options: .regularExpression) != nil,
            let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
        throw failure("Invalid synthetic namespace")
      }
      var root = support.appendingPathComponent(namespace, isDirectory: true)
      let game = root.appendingPathComponent(scenario).appendingPathComponent("game.db")
      let owner = root.appendingPathComponent("owners").appendingPathComponent(scenario)
      let gate = owner.appendingPathComponent("writer.lock")
      let record = owner.appendingPathComponent("installation.json")
      let logicalPath = namespace + "/" + scenario + "/game.db"
      owners.mutex.lock()
      defer { owners.mutex.unlock() }
      guard !owners.leases.values.contains(where: { $0.game == game }) else { throw failure("Native writer lease is busy") }
      if !enroll {
        guard try regular(gate) != nil else { throw failure("No established native installation evidence") }
      }
      try createDir(game.deletingLastPathComponent())
      try createDir(owner)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true  // applies exclusively to synthetic fixtures in this host
      try root.setResourceValues(values)
      var fresh = false
      var fd = Darwin.open(gate.path, O_RDWR | O_CLOEXEC | O_NOFOLLOW)
      if fd < 0 && errno == ENOENT && enroll {
        fd = Darwin.open(gate.path, O_RDWR | O_CLOEXEC | O_NOFOLLOW | O_CREAT | O_EXCL, mode_t(0o600))
        fresh = fd >= 0
        if fd < 0 && errno == EEXIST { fd = Darwin.open(gate.path, O_RDWR | O_CLOEXEC | O_NOFOLLOW) }
      }
      guard fd >= 0 else { throw failure("Cannot open the native ownership lock") }
      var transferred = false
      defer { if !transferred { Darwin.close(fd) } }
      guard try regular(gate) != nil, flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw failure("Native writer lease is busy") }
      if try readRecord(record) == nil {
        guard fresh, enroll else { throw failure("Native installation record is missing") }
        try requireVacant(game)
        guard try entry(owner.appendingPathComponent("record.saved")) == nil, try entry(sidecar(game, ".baseline")) == nil,
              fsync(fd) == 0 else { throw failure("Cannot confirm fresh native installation") }
        try syncDir(owner)
        let initial: [String: Any] = ["state": "new", "path": logicalPath, "revision": 0]
        try durableWrite(record, JSONSerialization.data(withJSONObject: initial))
      }
      let token = nonce()
      owners.leases[token] = Lease(game: game, record: record, fd: fd)
      transferred = true
      return ["token": token, "path": logicalPath, "file": game.path, "idPrefix": nonce()]
    }

    AsyncFunction("newEpoch") { () -> String in nonce() }
    AsyncFunction("readRecord") { (token: String) -> String? in try owners.withLease(token) { try readRecord($0.record) } }
    AsyncFunction("replaceRecord") { (token: String, expected: String, next: String) -> Bool in
      try owners.withLease(token) {
        let data = Data(next.utf8)
        guard !data.isEmpty, data.count <= recordLimit else { throw failure("Invalid harness evidence size") }
        guard try readRecord($0.record) == expected else { return false }
        try durableWrite($0.record, data)
        return true
      }
    }
    AsyncFunction("requireVacant") { (token: String) in try owners.withLease(token) { try requireVacant($0.game) } }
    AsyncFunction("createEmpty") { (token: String) in
      try owners.withLease(token) {
        try requireVacant($0.game)
        let fd = Darwin.open($0.game.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, mode_t(0o600))
        guard fd >= 0 else { throw failure("Cannot exclusively create harness database") }
        defer { Darwin.close(fd) }
        guard fsync(fd) == 0 else { throw failure("Cannot sync harness database") }
        try syncDir($0.game.deletingLastPathComponent())
      }
    }
    AsyncFunction("witness") { (token: String) -> [String: Any] in try owners.withLease(token) { try witness($0.game) } }
    AsyncFunction("revoke") { (token: String) in try owners.withLease(token) { $0.revoked = true } }
    AsyncFunction("release") { (token: String) in
      owners.mutex.lock()
      defer { owners.mutex.unlock() }
      guard let lease = owners.leases[token], Darwin.close(lease.fd) == 0 else { throw failure("Cannot release native writer lease") }
      owners.leases.removeValue(forKey: token)
    }

    // The synthetic launcher calls this only with SQLite fully closed.
    AsyncFunction("fixture") { (token: String, action: String) in
      try owners.withLease(token) {
        let game = $0.game
        let record = $0.record
        let baseline = sidecar(game, ".baseline")
        let saved = sidecar(game, ".saved")
        for suffix in ["-wal", "-shm", "-journal"] {
          if try entry(sidecar(game, suffix)) != nil { throw failure("Close and checkpoint the harness before altering a fixture") }
        }
        guard try regular(game) != nil else { throw failure("Fixture database is missing") }
        switch action {
        case "snapshot":
          try durableWrite(baseline, Data(contentsOf: game))
        case "restore":
          guard try regular(baseline) != nil else { throw failure("No revision-zero fixture snapshot") }
          try durableWrite(game, Data(contentsOf: baseline))
        case "missing", "corrupt":
          guard try entry(saved) == nil, rename(game.path, saved.path) == 0 else { throw failure("Cannot park fixture database") }
          try syncDir(game.deletingLastPathComponent())
          if action == "corrupt" { try durableWrite(game, Data(repeating: 19, count: 256)) }
        case "sidecar":
          try durableWrite(sidecar(game, "-shm"), Data(count: 32768))
        case "record-missing":
          let parked = record.deletingLastPathComponent().appendingPathComponent("record.saved")
          guard try entry(parked) == nil, try regular(record) != nil, rename(record.path, parked.path) == 0 else {
            throw failure("Cannot park fixture record")
          }
          try syncDir(record.deletingLastPathComponent())
        case "mismatch":
          guard let raw = try readRecord(record),
                var value = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] else {
            throw failure("Native installation record is missing")
          }
          value["epoch"] = nonce()
          try durableWrite(record, JSONSerialization.data(withJSONObject: value))
        default:
          throw failure("Unknown synthetic fixture action")
        }
      }
    }
  }
}
