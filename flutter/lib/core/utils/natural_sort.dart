/// Human ordering for labels that contain numbers.
///
/// Plain `String.compareTo` puts "10th Floor" before "2nd Floor" and
/// "Flat 1001" before "Flat 201"; these helpers compare digit runs by value.
library;

final _chunk = RegExp(r'(\d+)|(\D+)');

/// "Floor 2" < "Floor 10", "A-101" < "A-1001". Case-insensitive, with a
/// stable case-sensitive tie-break.
int naturalCompare(String a, String b) {
  final ca = _chunk.allMatches(a.trim().toLowerCase()).toList();
  final cb = _chunk.allMatches(b.trim().toLowerCase()).toList();
  for (var i = 0; i < ca.length && i < cb.length; i++) {
    final x = ca[i], y = cb[i];
    final xn = x.group(1), yn = y.group(1);
    int c;
    if (xn != null && yn != null) {
      c = BigInt.parse(xn).compareTo(BigInt.parse(yn));
      if (c == 0) c = xn.length.compareTo(yn.length); // "01" after "1"
    } else {
      c = x.group(0)!.compareTo(y.group(0)!);
    }
    if (c != 0) return c;
  }
  final c = ca.length.compareTo(cb.length);
  return c != 0 ? c : a.compareTo(b);
}

/// Building order for floor labels: basements (deepest first) → lower
/// ground → ground / stilt → upper floors (1, 2 … 10, 11) → terrace / roof.
/// Labels with no recognisable floor go last, in natural order.
int compareFloorLabels(String a, String b) {
  final c = floorRank(a).compareTo(floorRank(b));
  return c != 0 ? c : naturalCompare(a, b);
}

/// Numeric position of a floor label in the building (see [compareFloorLabels]).
double floorRank(String label) {
  final l = label.trim().toUpperCase();
  int? num() {
    final m = RegExp(r'(\d+)').firstMatch(l);
    return m == null ? null : int.parse(m.group(1)!);
  }

  // Basement: "B", "B1", "B-2", "Basement 1", "2nd Basement", "LB".
  if (l.contains('BASEMENT') ||
      RegExp(r'^(L?B)\s*-?\s*\d*$').hasMatch(l) ||
      RegExp(r'^B\d+\b').hasMatch(l)) {
    return -1000.0 - (num() ?? 1);
  }
  if (l.contains('LOWER GROUND') || RegExp(r'^LGF?\b').hasMatch(l)) return -1;
  if (l.contains('UPPER GROUND') || RegExp(r'^UGF?\b').hasMatch(l)) return 0.5;
  if (l.contains('GROUND') || RegExp(r'^(G|GF|GRD)\b').hasMatch(l)) return 0;
  if (l.contains('STILT')) return 0.2;
  if (l.contains('PODIUM') || RegExp(r'^P\d*$').hasMatch(l)) {
    return 0.3 + (num() ?? 0) / 100;
  }
  if (l.contains('TERRACE') ||
      l.contains('ROOF') ||
      l.contains('OHT') ||
      l.contains('HEAD ROOM') ||
      l.contains('MUMTY') ||
      l.contains('LMR')) {
    return 100000;
  }
  final n = num();
  if (n != null) return n.toDouble();
  return 200000; // unknown → after everything, natural order among themselves
}
