import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:medvault_app/features/library/data/updates/content_version.dart';
import 'package:medvault_app/features/library/data/updates/remote_content_manifest_checker.dart';

void main() {
  final manifestUrl = Platform.environment['CLINICAL_CRUMBS_MANIFEST_URL'];

  test(
    'fetches and validates the real laptop-hosted manifest',
    () async {
      final checker = RemoteContentManifestChecker();
      try {
        final result = await checker.check(
          manifestUri: Uri.parse(manifestUrl!),
          installedContentVersion: null,
        );

        expect(result.remoteContentVersion, const ContentVersion(5, 0));
        expect(result.updateAvailable, isTrue);
        expect(result.taxonomyCount, 399);
        expect(result.resourceCount, 47);
        expect(
          result.sourcePackUuid,
          'e7d690d2-2bbf-46da-84fa-fb368f24552d',
        );
      } finally {
        checker.close();
      }
    },
    skip: manifestUrl == null || manifestUrl.trim().isEmpty
        ? 'Set CLINICAL_CRUMBS_MANIFEST_URL to run the local-server integration test.'
        : false,
  );
}
