import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

/// Append-only, on-device backup of every snag/de-snag mutation.
///
/// The Drift [SyncQueue] is the delivery mechanism, but it is not a record:
/// rows are deleted once synced, and a database wipe, a corrupted install or
/// a queue row cleared by hand from the Sync Queue screen would lose a
/// signed snag closure for good. This journal keeps a second, independent
/// copy as JSON Lines (one self-contained JSON object per line, so a
/// truncated last line never corrupts the earlier ones) in two places:
///
/// * the app's private documents folder (always available), and
/// * the app's external files folder
///   (`Android/data/<package>/files/snag_backup/`), which can be copied off
///   the phone over USB even if the app itself no longer opens.
///
/// Each entry carries the full request payload, so any action can be
/// re-entered (or replayed by support) from the file alone. Writing never
/// throws — a failed backup write must never block the user's actual action.
class SnagOfflineJournal {
  SnagOfflineJournal._();

  static const _folder = 'snag_backup';
  static const _fileName = 'snag_journal.jsonl';

  static Future<void> _pending = Future.value();

  /// Records one event. [status] is one of `queued_offline`,
  /// `submitted_online`, `synced`, `sync_failed`, `rejected_online`.
  static Future<void> record({
    required String action,
    required String status,
    Map<String, dynamic>? payload,
    int? queueId,
    String? error,
  }) {
    final entry = <String, dynamic>{
      'recordedAt': DateTime.now().toIso8601String(),
      'action': action,
      'status': status,
      if (queueId != null) 'queueId': queueId,
      if (error != null) 'error': error,
      if (payload != null) 'payload': payload,
    };
    final line = '${jsonEncode(entry)}\n';
    // Serialise writes so concurrent events never interleave inside a line.
    _pending = _pending.then((_) => _append(line)).catchError((Object e) {
      debugPrint('[SnagOfflineJournal] write failed: $e');
    });
    return _pending;
  }

  static Future<List<File>> _journalFiles() async {
    final files = <File>[];
    final docs = await getApplicationDocumentsDirectory();
    files.add(File(p.join(docs.path, _folder, _fileName)));
    if (Platform.isAndroid) {
      try {
        final ext = await getExternalStorageDirectory();
        if (ext != null) files.add(File(p.join(ext.path, _folder, _fileName)));
      } catch (_) {
        // External storage unavailable (e.g. unmounted) — the private copy
        // is still written.
      }
    }
    return files;
  }

  static Future<void> _append(String line) async {
    for (final file in await _journalFiles()) {
      try {
        await file.parent.create(recursive: true);
        await file.writeAsString(line, mode: FileMode.append, flush: true);
      } catch (e) {
        debugPrint('[SnagOfflineJournal] could not write ${file.path}: $e');
      }
    }
  }

  /// Reads every entry from the private journal (skipping any unreadable
  /// line) — used by [exportSnapshot].
  static Future<List<Map<String, dynamic>>> readAll() async {
    await _pending;
    final files = await _journalFiles();
    final source = files.firstWhere((f) => f.existsSync(), orElse: () => files.first);
    if (!source.existsSync()) return [];
    final entries = <Map<String, dynamic>>[];
    for (final line in await source.readAsLines()) {
      if (line.trim().isEmpty) continue;
      try {
        entries.add(jsonDecode(line) as Map<String, dynamic>);
      } catch (_) {}
    }
    return entries;
  }

  /// Writes a single readable JSON backup file (pretty-printed array of all
  /// journal entries, newest last) and returns its path. Placed in the
  /// external folder when available so it can be copied off the device.
  static Future<String> exportSnapshot() async {
    final entries = await readAll();
    final stamp = DateTime.now().toIso8601String().replaceAll(RegExp(r'[:.]'), '-');
    final files = await _journalFiles();
    final dir = files.last.parent;
    await dir.create(recursive: true);
    final out = File(p.join(dir.path, 'snag_backup_$stamp.json'));
    await out.writeAsString(
      const JsonEncoder.withIndent('  ').convert({
        'exportedAt': DateTime.now().toIso8601String(),
        'entryCount': entries.length,
        'entries': entries,
      }),
      flush: true,
    );
    return out.path;
  }
}
