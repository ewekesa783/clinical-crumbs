import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../backend/supabase_client_provider.dart';
import '../di/providers.dart';
import '../devices/device_registration_service.dart';
import 'supabase_auth_repository.dart';

final supabaseAuthRepositoryProvider =
    FutureProvider<SupabaseAuthRepository?>((ref) async {
  final client = await ref.watch(supabaseClientProvider.future);
  if (client == null) return null;
  return SupabaseAuthRepository(SupabaseAuthClientAdapter(client));
});

final authStateProvider = StreamProvider<AuthState?>((ref) async* {
  final repository = await ref.watch(supabaseAuthRepositoryProvider.future);
  if (repository == null) {
    yield null;
    return;
  }
  yield* repository.authStateChanges;
});

final deviceRegistrationServiceProvider =
    FutureProvider<DeviceRegistrationService?>((ref) async {
  final client = await ref.watch(supabaseClientProvider.future);
  if (client == null) return null;

  final identityRepository =
      await ref.watch(deviceIdentityRepositoryProvider.future);

  return DeviceRegistrationService(
    identityRepository: identityRepository,
    backend: SupabaseDeviceRegistrationBackend(client),
  );
});

final authDeviceRegistrationProvider = Provider<void>((ref) {
  ref.listen(authStateProvider, (previous, next) {
    final authState = next.valueOrNull;
    if (authState?.session == null) return;

    final shouldRegister = authState!.event == AuthChangeEvent.initialSession ||
        authState.event == AuthChangeEvent.signedIn;

    if (shouldRegister) {
      unawaited(_registerCurrentDevice(ref));
    }
  }, fireImmediately: true);
});

Future<void> _registerCurrentDevice(Ref ref) async {
  try {
    final service = await ref.read(deviceRegistrationServiceProvider.future);
    await service?.registerCurrentDevice();
  } catch (error, stackTrace) {
    debugPrint('Clinical Crumbs device registration failed: $error');
    debugPrintStack(stackTrace: stackTrace);
  }
}
