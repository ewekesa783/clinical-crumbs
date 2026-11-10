import '../../features/library/domain/entities/taxonomy_node.dart';

/// Determines whether a live taxonomy node belongs in personal-record sync.
///
/// Published curriculum nodes are shared content, not account-owned records.
/// Deletions are synchronized separately through durable tombstones.
class SyncPayloadEligibility {
  const SyncPayloadEligibility._();

  static bool shouldUploadTaxonomyNode(TaxonomyNode node) {
    return node.isUserCreated && node.sync.isDirty && !node.sync.isDeleted;
  }
}
