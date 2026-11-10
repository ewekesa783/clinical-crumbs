import '../../domain/entities/taxonomy_node.dart';
import 'library_import_export_contracts.dart';

class SingleTopicJsonImporter {
  SingleTopicJsonImporter({
    required dynamic isar,
    required String Function() generateUuid,
    required Function createSyncMetadata,
    required DateTime Function() now,
  });

  Future<SingleTopicJsonImportResult> importDocument({
    required TaxonomyNode destination,
    required Map<String, dynamic> document,
  }) async {
    throw const SingleTopicJsonImportException(
      'Structured JSON import is not available in the browser yet.',
    );
  }
}
