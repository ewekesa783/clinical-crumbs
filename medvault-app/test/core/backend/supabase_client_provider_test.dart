import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medvault_app/core/backend/backend_config.dart';
import 'package:medvault_app/core/backend/supabase_client_provider.dart';

void main() {
  group('supabaseClientProvider', () {
    test('returns null when backend credentials are absent', () async {
      final container = ProviderContainer(
        overrides: [
          backendConfigProvider.overrideWithValue(
            const BackendConfig(
              supabaseUrl: '',
              supabasePublishableKey: '',
            ),
          ),
        ],
      );
      addTearDown(container.dispose);

      final client = await container.read(supabaseClientProvider.future);

      expect(client, isNull);
    });

    test('returns null when backend configuration is incomplete', () async {
      final container = ProviderContainer(
        overrides: [
          backendConfigProvider.overrideWithValue(
            const BackendConfig(
              supabaseUrl: 'https://example.supabase.co',
              supabasePublishableKey: '',
            ),
          ),
        ],
      );
      addTearDown(container.dispose);

      final client = await container.read(supabaseClientProvider.future);

      expect(client, isNull);
    });
  });
}
