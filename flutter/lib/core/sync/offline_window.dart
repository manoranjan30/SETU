/// What the offline download keeps on the device for the Quality module.
///
/// Rule (same for RFIs and Snag/De-snag):
///   • everything still open / awaiting action — always, whatever its age
///     (an engineer must be able to act on it offline), plus
///   • everything created or touched in the last [days] days.
/// Older finished records are left on the server — that keeps storage and
/// download time down without hiding anything the user still has to do.
class OfflineWindow {
  OfflineWindow._();

  static const days = 30;

  static DateTime cutoff([DateTime? now]) =>
      (now ?? DateTime.now()).subtract(const Duration(days: days));

  static DateTime? _date(dynamic v) {
    if (v == null) return null;
    if (v is DateTime) return v;
    return DateTime.tryParse(v.toString());
  }

  /// Latest of the given JSON date fields, or null when none parse.
  static DateTime? latest(Map<String, dynamic> j, List<String> keys) {
    DateTime? best;
    for (final k in keys) {
      final d = _date(j[k]);
      if (d != null && (best == null || d.isAfter(best))) best = d;
    }
    return best;
  }

  // ── RFI (quality inspections) ──────────────────────────────────────────

  /// Statuses where the RFI is finished and needs no further action.
  static const _rfiFinal = {'APPROVED', 'REJECTED', 'CANCELED', 'CANCELLED', 'REVERSED'};

  static const _rfiDateKeys = [
    'updatedAt', 'inspectionDate', 'requestDate', 'createdAt',
  ];

  static bool rfiIsOpen(Map<String, dynamic> j) =>
      !_rfiFinal.contains('${j['status'] ?? 'PENDING'}'.toUpperCase());

  /// RFIs whose details (checklist, observations, workflow) should be on
  /// the device: open ones + any from the last [days] days, newest first.
  /// An RFI with no usable date is kept (can't prove it's old).
  static List<Map<String, dynamic>> selectRfis(
      Iterable<Map<String, dynamic>> list, {DateTime? now}) {
    final from = cutoff(now);
    final picked = <(DateTime?, Map<String, dynamic>)>[];
    for (final j in list) {
      final d = latest(j, _rfiDateKeys);
      if (rfiIsOpen(j) || d == null || !d.isBefore(from)) picked.add((d, j));
    }
    // Newest first, so a storage cap trims the oldest.
    picked.sort((a, b) {
      final x = a.$1, y = b.$1;
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return y.compareTo(x);
    });
    return [for (final p in picked) p.$2];
  }

  // ── Snag / De-snag ─────────────────────────────────────────────────────

  static const _snagItemDateKeys = [
    'updatedAt', 'closedAt', 'rectifiedAt', 'raisedAt', 'createdAt',
  ];

  /// Whether a snag point's photos belong on the device: still pending in
  /// the unit's current round (needed to rectify / verify / close), or
  /// raised / rectified / closed / updated in the last [days] days (a
  /// photo uploaded in that window also counts).
  static bool keepSnagItemPhotos(Map<String, dynamic> item,
      {required bool currentRound, DateTime? now}) {
    final status = item['status'];
    final pending = status != 'closed' && status != 'desnag_confirmed';
    if (currentRound && pending) return true;
    final from = cutoff(now);
    final d = latest(item, _snagItemDateKeys);
    if (d != null && !d.isBefore(from)) return true;
    for (final ph in (item['photos'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()) {
      final pd = _date(ph['createdAt']);
      if (pd != null && !pd.isBefore(from)) return true;
    }
    // No dates at all (older server) → keep current-round points only.
    return d == null && currentRound;
  }
}
