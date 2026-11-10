import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:medvault_app/core/storage/shared_preferences_device_identity_repository.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('SharedPreferencesDeviceIdentityRepository', () {
    setUp(() {
      SharedPreferences.setMockInitialValues({});
    });

    test('creates and persists a device identity when none exists', () async {
      var generationCount = 0;
      final repository = SharedPreferencesDeviceIdentityRepository(
        generateUuid: () {
          generationCount++;
          return 'browser-device-uuid';
        },
      );

      final identity = await repository.getOrCreate();
      final preferences = await SharedPreferences.getInstance();

      expect(identity.deviceId, 'browser-device-uuid');
      expect(
        preferences.getString('clinical_crumbs.device_identity.uuid'),
        'browser-device-uuid',
      );
      expect(generationCount, 1);
    });

    test('reuses a previously persisted device identity', () async {
      SharedPreferences.setMockInitialValues({
        'clinical_crumbs.device_identity.uuid': 'existing-browser-device',
      });

      var generationCount = 0;
      final repository = SharedPreferencesDeviceIdentityRepository(
        generateUuid: () {
          generationCount++;
          return 'unexpected-new-uuid';
        },
      );

      final identity = await repository.getOrCreate();

      expect(identity.deviceId, 'existing-browser-device');
      expect(generationCount, 0);
    });

    test('reuses the same identity for concurrent requests', () async {
      var generationCount = 0;
      final repository = SharedPreferencesDeviceIdentityRepository(
        generateUuid: () {
          generationCount++;
          return 'shared-browser-device';
        },
      );

      final identities = await Future.wait([
        repository.getOrCreate(),
        repository.getOrCreate(),
        repository.getOrCreate(),
      ]);

      expect(identities.map((identity) => identity.deviceId).toSet(),
          {'shared-browser-device'});
      expect(generationCount, 1);
    });

    test('rejects an empty generated UUID', () async {
      final repository = SharedPreferencesDeviceIdentityRepository(
        generateUuid: () => '   ',
      );

      await expectLater(
        repository.getOrCreate(),
        throwsA(isA<StateError>()),
      );
    });
  });
}
