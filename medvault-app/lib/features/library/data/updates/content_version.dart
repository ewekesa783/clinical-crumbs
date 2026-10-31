/// A major.minor version for published Clinical Crumbs content.
///
/// Legacy integer versions (for example, 7) are interpreted as 7.0.
/// New minor releases should be represented as strings (for example, "7.1").
class ContentVersion implements Comparable<ContentVersion> {
  const ContentVersion(this.major, this.minor);

  final int major;
  final int minor;

  static final _pattern = RegExp(r'^([1-9][0-9]*)(?:\.([0-9]+))?$');

  static ContentVersion? tryParse(Object? value) {
    if (value is int && value >= 1) {
      return ContentVersion(value, 0);
    }

    if (value is! String) return null;

    final match = _pattern.firstMatch(value);
    if (match == null) return null;

    final major = int.tryParse(match.group(1)!);
    final minor = int.tryParse(match.group(2) ?? '0');

    if (major == null || minor == null) return null;
    return ContentVersion(major, minor);
  }

  @override
  int compareTo(ContentVersion other) {
    final majorComparison = major.compareTo(other.major);
    if (majorComparison != 0) return majorComparison;
    return minor.compareTo(other.minor);
  }

  bool operator <(ContentVersion other) => compareTo(other) < 0;

  bool operator <=(ContentVersion other) => compareTo(other) <= 0;

  bool operator >(ContentVersion other) => compareTo(other) > 0;

  bool operator >=(ContentVersion other) => compareTo(other) >= 0;

  @override
  bool operator ==(Object other) =>
      other is ContentVersion &&
      major == other.major &&
      minor == other.minor;

  @override
  int get hashCode => Object.hash(major, minor);

  /// Canonical persisted representation.
  String toStorageString() => '$major.$minor';

  @override
  String toString() => minor == 0 ? '$major' : '$major.$minor';
}
