import 'package:shared_preferences/shared_preferences.dart';

import 'device_identity.dart';
import 'device_identity_repository.dart';

/// Stores a stable device identity in browser/local preferences.
///
/// This implementation is intended for the web dependency graph. Native
/// platforms continue to use [IsarDeviceIdentityRepository].
class SharedPreferencesDeviceIdentityRepository
    implements DeviceIdentityRepository {
  SharedPreferencesDeviceIdentityRepository({
    required String Function() generateUuid,
  }) : _generateUuid = generateUuid;

  static const _deviceUuidKey = 'clinical_crumbs.device_identity.uuid';

  final String Function() _generateUuid;

  Future<DeviceIdentity>? _identityFuture;

  @override
  Future<DeviceIdentity> getOrCreate() async {
    final pending = _identityFuture ??= _loadOrCreate();

    try {
      return await pending;
    } catch (_) {
      if (identical(_identityFuture, pending)) {
        _identityFuture = null;
      }
      rethrow;
    }
  }

  Future<DeviceIdentity> _loadOrCreate() async {
    final preferences = await SharedPreferences.getInstance();
    final storedUuid = preferences.getString(_deviceUuidKey)?.trim();

    if (storedUuid != null && storedUuid.isNotEmpty) {
      return DeviceIdentity(deviceId: storedUuid);
    }

    final generatedUuid = _generateUuid().trim();
    if (generatedUuid.isEmpty) {
      throw StateError('The device UUID generator returned an empty value.');
    }

    final saved = await preferences.setString(
      _deviceUuidKey,
      generatedUuid,
    );

    if (!saved) {
      throw StateError('Could not persist the browser device identity.');
    }

    return DeviceIdentity(deviceId: generatedUuid);
  }
}
