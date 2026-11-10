import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'package:medvault_app/core/auth/auth_providers.dart';
import 'package:medvault_app/core/devices/device_registration_service.dart';
import 'package:medvault_app/core/storage/device_identity.dart';
import 'package:medvault_app/core/storage/device_identity_repository.dart';

class FakeIdentityRepository implements DeviceIdentityRepository {
  @override
  Future<DeviceIdentity> getOrCreate() async =>
      const DeviceIdentity(deviceId: 'test-installation-uuid');
}

class FakeRegistrationBackend implements DeviceRegistrationBackend {
  FakeRegistrationBackend({this.authenticated = true});

  bool authenticated;
  int calls = 0;
  final Completer<void> registered = Completer<void>();

  @override
  bool get isAuthenticated => authenticated;

  @override
  Future<void> registerUserDevice({
    required String deviceUuid,
    String? deviceName,
    String? platform,
  }) async {
    calls++;
    if (!registered.isCompleted) registered.complete();
  }
}

User testUser() => const User(
      id: 'test-user-id',
      appMetadata: {},
      userMetadata: null,
      aud: 'authenticated',
      createdAt: '2026-01-01T00:00:00Z',
    );

Session testSession() => Session(
      accessToken: 'test-access-token',
      tokenType: 'bearer',
      user: testUser(),
    );

void main() {
  late FakeRegistrationBackend backend;
  late DeviceRegistrationService service;

  setUp(() {
    backend = FakeRegistrationBackend();
    service = DeviceRegistrationService(
      identityRepository: FakeIdentityRepository(),
      backend: backend,
      platformProvider: () => 'test',
    );
  });

  test('registers device for an already-restored session', () async {
    final container = ProviderContainer(
      overrides: [
        deviceRegistrationServiceProvider.overrideWith(
          (ref) async => service,
        ),
        authStateProvider.overrideWith(
          (ref) => Stream.value(
            AuthState(AuthChangeEvent.initialSession, testSession()),
          ),
        ),
      ],
    );
    addTearDown(container.dispose);

    // Resolve the initial auth event before attaching the lifecycle listener.
    await container.read(authStateProvider.future);

    final subscription = container.listen(
      authDeviceRegistrationProvider,
      (_, __) {},
      fireImmediately: true,
    );
    addTearDown(subscription.close);

    await backend.registered.future.timeout(
      const Duration(seconds: 2),
    );

    expect(backend.calls, 1);
  });

  test('does not register device for a signed-out session', () async {
    backend.authenticated = false;

    final container = ProviderContainer(
      overrides: [
        deviceRegistrationServiceProvider.overrideWith(
          (ref) async => service,
        ),
        authStateProvider.overrideWith(
          (ref) => Stream.value(
            const AuthState(AuthChangeEvent.signedOut, null),
          ),
        ),
      ],
    );
    addTearDown(container.dispose);

    await container.read(authStateProvider.future);

    final subscription = container.listen(
      authDeviceRegistrationProvider,
      (_, __) {},
      fireImmediately: true,
    );
    addTearDown(subscription.close);

    await Future<void>.delayed(const Duration(milliseconds: 50));

    expect(backend.calls, 0);
  });
}
