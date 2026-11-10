import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'backend_config.dart';

/// Provides the compile-time backend configuration.
final backendConfigProvider = Provider<BackendConfig>(
  (ref) => BackendConfig.fromEnvironment(),
);

/// Caches initialization so multiple providers cannot initialize Supabase
/// more than once.
Future<SupabaseClient>? _supabaseInitialization;

Future<SupabaseClient> _initializeSupabase(BackendConfig config) {
  final existingInitialization = _supabaseInitialization;

  if (existingInitialization != null) {
    return existingInitialization;
  }

  final initialization = Supabase.initialize(
    url: config.supabaseUrl.trim(),
    publishableKey: config.supabasePublishableKey.trim(),
  ).then((supabase) => supabase.client);

  _supabaseInitialization = initialization;

  return initialization.catchError(
    (Object error, StackTrace stackTrace) {
      _supabaseInitialization = null;
      Error.throwWithStackTrace(error, stackTrace);
    },
  );
}

/// Provides the optional Supabase client.
///
/// Returns null when backend credentials are not configured. Initialization
/// is lazy, so local startup and offline functionality remain independent.
final supabaseClientProvider = FutureProvider<SupabaseClient?>((ref) async {
  final config = ref.watch(backendConfigProvider);

  if (!config.isConfigured) {
    return null;
  }

  return _initializeSupabase(config);
});
