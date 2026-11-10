import 'package:flutter/foundation.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../storage/device_identity_repository.dart';

/// Narrow interface for testing device registration independently of Supabase.
abstract interface class DeviceRegistrationBackend {
  bool get isAuthenticated;

  Future<void> registerUserDevice({
    required String deviceUuid,
    String? deviceName,
    String? platform,
  });
}

/// Supabase implementation of the device-registration backend.
class SupabaseDeviceRegistrationBackend implements DeviceRegistrationBackend {
  SupabaseDeviceRegistrationBackend(this._client);

  final SupabaseClient _client;

  @override
  bool get isAuthenticated => _client.auth.currentSession != null;

  @override
  Future<void> registerUserDevice({
    required String deviceUuid,
    String? deviceName,
    String? platform,
  }) async {
    await _client.rpc(
      'register_user_device',
      params: {
        'p_device_uuid': deviceUuid,
        'p_device_name': deviceName,
        'p_platform': platform,
      },
    );
  }
}

/// Registers this installation against the currently authenticated account.
///
/// The persistent local device identity is reused across account sessions.
/// No identity is created or registered while signed out.
class DeviceRegistrationService {
  DeviceRegistrationService({
    required DeviceIdentityRepository identityRepository,
    required DeviceRegistrationBackend backend,
    String Function()? platformProvider,
  })  : _identityRepository = identityRepository,
        _backend = backend,
        _platformProvider = platformProvider ??
            (() => kIsWeb ? 'web' : defaultTargetPlatform.name);

  final DeviceIdentityRepository _identityRepository;
  final DeviceRegistrationBackend _backend;
  final String Function() _platformProvider;

  /// Returns the registered installation identity, or null when signed out.
  Future<String?> registerCurrentDevice() async {
    if (!_backend.isAuthenticated) {
      return null;
    }

    final identity = await _identityRepository.getOrCreate();

    await _backend.registerUserDevice(
      deviceUuid: identity.deviceId,
      platform: _platformProvider(),
    );

    return identity.deviceId;
  }
}
