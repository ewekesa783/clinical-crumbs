import 'package:flutter_test/flutter_test.dart';
import 'package:medvault_app/core/backend/backend_config.dart';

void main() {
  group('BackendConfig', () {
    test('is not configured when credentials are absent', () {
      const config = BackendConfig(
        supabaseUrl: '',
        supabasePublishableKey: '',
      );

      expect(config.isConfigured, isFalse);
    });

    test('is not configured when only the URL is supplied', () {
      const config = BackendConfig(
        supabaseUrl: 'https://example.supabase.co',
        supabasePublishableKey: '',
      );

      expect(config.isConfigured, isFalse);
    });

    test('is not configured when only the key is supplied', () {
      const config = BackendConfig(
        supabaseUrl: '',
        supabasePublishableKey: 'public-anon-key',
      );

      expect(config.isConfigured, isFalse);
    });

    test('accepts a valid HTTPS configuration', () {
      const config = BackendConfig(
        supabaseUrl: 'https://example.supabase.co',
        supabasePublishableKey: 'public-anon-key',
      );

      expect(config.isConfigured, isTrue);
    });

    test('accepts an HTTP local development endpoint', () {
      const config = BackendConfig(
        supabaseUrl: 'http://localhost:54321',
        supabasePublishableKey: 'local-anon-key',
      );

      expect(config.isConfigured, isTrue);
    });

    test('rejects malformed URLs', () {
      const config = BackendConfig(
        supabaseUrl: 'not-a-url',
        supabasePublishableKey: 'public-anon-key',
      );

      expect(config.isConfigured, isFalse);
    });

    test('rejects unsupported URL schemes', () {
      const config = BackendConfig(
        supabaseUrl: 'ftp://example.supabase.co',
        supabasePublishableKey: 'public-anon-key',
      );

      expect(config.isConfigured, isFalse);
    });
  });
}
