package com.dartstracker.harness

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.system.StructStat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.DataInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.channels.FileLock
import java.util.UUID

private const val namespace = "darts-sqlite-harness-v1"
private const val recordLimit = 262144

private class Lease(val game: File, val record: File, val fd: RandomAccessFile, val lock: FileLock) {
  var revoked = false
}

// Survives bridge reload. Only explicit close releases a live process's writer lock.
private val leases = mutableMapOf<String, Lease>()
private fun nonce() = UUID.randomUUID().toString().replace("-", "")
private fun stat(file: File): StructStat? = try {
  Os.lstat(file.absolutePath)
} catch (error: ErrnoException) {
  if (error.errno == OsConstants.ENOENT) null else throw error
}
private fun regular(file: File): StructStat? = stat(file)?.also {
  check(OsConstants.S_ISREG(it.st_mode) && it.st_nlink == 1L) { "Unsupported harness file identity" }
}
private fun sidecar(game: File, suffix: String) = File(game.absolutePath + suffix)
private fun requireVacant(game: File) {
  check(listOf("", "-wal", "-shm", "-journal").all { stat(sidecar(game, it)) == null }) { "Harness database or sidecar already exists" }
}
private fun syncDir(dir: File) {
  val flags = OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or OsConstants.O_NONBLOCK or OsConstants.O_CLOEXEC
  val fd = Os.open(dir.absolutePath, flags, 0)
  try {
    check(OsConstants.S_ISDIR(Os.fstat(fd).st_mode)) { "Expected a harness directory for sync" }
    Os.fsync(fd)
  } finally {
    Os.close(fd)
  }
}
private fun createDir(dir: File) {
  if (dir.isDirectory) return
  val parent = checkNotNull(dir.parentFile)
  createDir(parent)
  check(dir.mkdir() || dir.isDirectory) { "Cannot create harness directory" }
  syncDir(parent)
}
private fun readRecord(record: File): String? {
  val info = regular(record) ?: return null
  check(info.st_size in 1L..recordLimit.toLong()) { "Invalid harness evidence size" }
  return record.readText(Charsets.UTF_8)
}
private fun durableWrite(target: File, bytes: ByteArray) {
  val dir = checkNotNull(target.parentFile)
  val temporary = File.createTempFile(".darts-", ".next", dir)
  try {
    FileOutputStream(temporary).use { out -> out.write(bytes); out.fd.sync() }
    Os.rename(temporary.absolutePath, target.absolutePath)
    syncDir(dir)
  } finally {
    temporary.delete()
  }
}
private fun <T> withLease(token: String, operation: (Lease) -> T): T = synchronized(leases) {
  val lease = checkNotNull(leases[token]) { "Native writer lease is missing" }
  check(lease.lock.isValid && !lease.revoked) { "Native writer lease is revoked" }
  operation(lease)
}
private fun witness(game: File): Map<String, Any> {
  val main = checkNotNull(regular(game)) { "Established harness database is missing" }
  val walFile = sidecar(game, "-wal")
  val wal = regular(walFile)
  val shm = regular(sidecar(game, "-shm"))
  check(stat(sidecar(game, "-journal")) == null && (shm == null || wal != null)) { "Inconsistent SQLite sidecars" }
  val header = if (wal != null && wal.st_size > 0) {
    val bytes = ByteArray(32)
    DataInputStream(walFile.inputStream()).use { it.readFully(bytes) }
    bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
  } else ""
  fun stamp(info: StructStat?) = info?.let { "${it.st_dev}:${it.st_ino}:${it.st_size}:${it.st_mtime}" } ?: "-"
  return mapOf("stamp" to stamp(main) + "/" + stamp(wal), "wal" to (wal != null),
    "walSize" to (wal?.st_size ?: 0L), "header" to header)
}

class DartsHarnessOwnershipModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DartsHarnessOwnership")

    // This probe never creates evidence. Enrollment still checks vacancy under the writer lock.
    AsyncFunction("gameplayIsNew") {
      val context = checkNotNull(appContext.reactContext)
      check(context.packageName == "com.dartstracker.sqliteplay.dev")
      check((context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0)
      val root = File(context.noBackupFilesDir.canonicalFile, namespace)
      stat(root) == null
    }

    AsyncFunction("acquire") { scenario: String, enroll: Boolean ->
      require(Regex("[a-z][a-z0-9-]{0,30}").matches(scenario))
      val context = checkNotNull(appContext.reactContext)
      // Android can expose the app directory through a user-storage symlink.
      // Resolve only that trusted prefix; SQLite still rejects symlinked fixture paths.
      val root = File(context.noBackupFilesDir.canonicalFile, namespace)
      val game = File(File(root, scenario), "game.db")
      val owner = File(File(root, "owners"), scenario)
      val gate = File(owner, "writer.lock")
      val record = File(owner, "installation.json")
      val logicalPath = "$namespace/$scenario/game.db"
      synchronized(leases) {
        check(leases.values.none { it.game == game }) { "Native writer lease is busy" }
        if (!enroll) check(regular(gate) != null) { "No established native installation evidence" }
        createDir(checkNotNull(game.parentFile))
        createDir(owner)
        val fresh = gate.createNewFile()
        check(regular(gate) != null)
        val fd = RandomAccessFile(gate, "rw")
        var transferred = false
        try {
          val lock = checkNotNull(fd.channel.tryLock()) { "Native writer lease is busy" }
          if (readRecord(record) == null) {
            check(fresh && enroll) { "Native installation record is missing" }
            requireVacant(game)
            check(stat(File(owner, "record.saved")) == null && stat(sidecar(game, ".baseline")) == null)
            fd.fd.sync()
            syncDir(owner)
            val initial = JSONObject().put("state", "new").put("path", logicalPath).put("revision", 0)
            durableWrite(record, initial.toString().toByteArray(Charsets.UTF_8))
          }
          val token = nonce()
          leases[token] = Lease(game, record, fd, lock)
          transferred = true
          mapOf("token" to token, "path" to logicalPath, "file" to game.absolutePath, "idPrefix" to nonce())
        } finally {
          if (!transferred) fd.close()
        }
      }
    }

    AsyncFunction("newEpoch") { nonce() }
    AsyncFunction("readRecord") { token: String -> withLease(token) { readRecord(it.record) } }
    AsyncFunction("replaceRecord") { token: String, expected: String, next: String ->
      withLease(token) {
        val bytes = next.toByteArray(Charsets.UTF_8)
        require(bytes.size in 1..recordLimit)
        if (readRecord(it.record) != expected) false
        else { durableWrite(it.record, bytes); true }
      }
    }
    AsyncFunction("requireVacant") { token: String -> withLease(token) { requireVacant(it.game); null } }
    AsyncFunction("createEmpty") { token: String -> withLease(token) {
      requireVacant(it.game)
      val fd = Os.open(it.game.absolutePath, OsConstants.O_CREAT or OsConstants.O_EXCL or OsConstants.O_WRONLY, 384)
      try { Os.fsync(fd) } finally { Os.close(fd) }
      syncDir(checkNotNull(it.game.parentFile))
      null
    } }
    AsyncFunction("witness") { token: String -> withLease(token) { witness(it.game) } }
    AsyncFunction("revoke") { token: String -> withLease(token) { it.revoked = true; null } }
    AsyncFunction("release") { token: String ->
      synchronized(leases) {
        val lease = checkNotNull(leases[token]) { "Native writer lease is missing" }
        lease.fd.close() // closes the channel and releases its lock
        leases.remove(token)
      }
      Unit
    }

    // Called by the synthetic launcher only after closing all SQLite connections.
    AsyncFunction("fixture") { token: String, action: String -> withLease(token) {
      val game = it.game
      val baseline = sidecar(game, ".baseline")
      val saved = sidecar(game, ".saved")
      check(listOf("-wal", "-shm", "-journal").all { suffix -> stat(sidecar(game, suffix)) == null }) { "Close and checkpoint the harness before altering a fixture" }
      check(regular(game) != null) { "Fixture database is missing" }
      when (action) {
        "snapshot" -> durableWrite(baseline, game.readBytes())
        "restore" -> {
          check(regular(baseline) != null) { "No revision-zero fixture snapshot" }
          durableWrite(game, baseline.readBytes())
        }
        "missing", "corrupt" -> {
          check(stat(saved) == null)
          Os.rename(game.absolutePath, saved.absolutePath)
          syncDir(checkNotNull(game.parentFile))
          if (action == "corrupt") durableWrite(game, ByteArray(256) { 19 })
        }
        "sidecar" -> durableWrite(sidecar(game, "-shm"), ByteArray(32768))
        "record-missing" -> {
          val parked = File(it.record.parentFile, "record.saved")
          check(stat(parked) == null && regular(it.record) != null)
          Os.rename(it.record.absolutePath, parked.absolutePath)
          syncDir(checkNotNull(it.record.parentFile))
        }
        "mismatch" -> {
          val data = JSONObject(checkNotNull(readRecord(it.record)))
          data.put("epoch", nonce())
          durableWrite(it.record, data.toString().toByteArray(Charsets.UTF_8))
        }
        else -> error("Unknown synthetic fixture action")
      }
      null
    } }
  }
}
