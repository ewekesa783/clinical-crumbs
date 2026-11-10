import 'package:flutter_test/flutter_test.dart';

import 'package:medvault_app/core/devices/device_registration_service.dart';
import 'package:medvault_app/core/storage/device_identity.dart';
import 'package:medvault_app/core/storage/device_identity_repository.dart';

class FakeDeviceIdentityRepository implements DeviceIdentityRepository {
  FakeDeviceIdentityRepository(this.identity);

  final DeviceIdentity identity;
  int calls = 0;

  @override
  Future<DeviceIdentity> getOrCreate() async {
    calls++;
    return identity;
  }
}

class FakeDeviceRegistrationBackend implements DeviceRegistrationBackend {
  bool authenticated;
  int calls = 0;
  String? receivedUuid;
  String? receivedName;
  String? receivedPlatform;

  FakeDeviceRegistrationBackend({this.authenticated = true});

  @override
  bool get isAuthenticated => authenticated;

  @override
  Future<void> registerUserDevice({
    required String deviceUuid,
    String? deviceName,
    String? platform,
  }) async {
    calls++;
    receivedUuid = deviceUuid;
    receivedName = deviceName;
    receivedPlatform = platform;
  }
}

void main() {
  const identity = DeviceIdentity(deviceId: 'installation-uuid-123');

  late FakeDeviceIdentityRepository identityRepository;
  late FakeDeviceRegistrationBackend backend;
  late DeviceRegistrationService service;

  setUp(() {
    identityRepository = FakeDeviceIdentityRepository(identity);
    backend = FakeDeviceRegistrationBackend();

    service = DeviceRegistrationService(
      identityRepository: identityRepository,
      backend: backend,
      platformProvider: () => 'linux',
    );
  });

  test('registers the existing installation identity when authenticated',
      () async {
    final registeredId = await service.registerCurrentDevice();

    expect(registeredId, identity.deviceId);
    expect(identityRepository.calls, 1);
    expect(backend.calls, 1);
    expect(backend.receivedUuid, identity.deviceId);
    expect(backend.receivedPlatform, 'linux');
    expect(backend.receivedName, isNull);
  });

  test('does not access or register device identity when signed out',
      () async {
    backend.authenticated = false;

    final registeredId = await service.registerCurrentDevice();

    expect(registeredId, isNull);
    expect(identityRepository.calls, 0);
    expect(backend.calls, 0);
  });

  test('reuses the same persistent identity on subsequent registrations',
      () async {
    final first = await service.registerCurrentDevice();
    final second = await service.registerCurrentDevice();

    expect(first, identity.deviceId);
    expect(second, identity.deviceId);
    expect(identityRepository.calls, 2);
    expect(backend.calls, 2);
    expect(backend.receivedUuid, identity.deviceId);
  });
}
