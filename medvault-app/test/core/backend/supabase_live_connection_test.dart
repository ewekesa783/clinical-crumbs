import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'package:medvault_app/core/backend/backend_config.dart';
import 'package:medvault_app/core/backend/supabase_client_provider.dart';

void main() {
  final config = BackendConfig.fromEnvironment();

  test(
    'initializes the Supabase client using the configured project',
    () async {
      SharedPreferences.setMockInitialValues({});

      final container = ProviderContainer(
        overrides: [
          backendConfigProvider.overrideWithValue(config),
        ],
      );

      addTearDown(container.dispose);

      final client = await container.read(supabaseClientProvider.future);

      expect(client, isNotNull);
      expect(client, isA<SupabaseClient>());
    },
    skip: !config.isConfigured,
  );
}
