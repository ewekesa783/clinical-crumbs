/// Compile-time configuration for optional remote backend services.
///
/// The application remains fully usable when these values are absent.
class BackendConfig {
  const BackendConfig({
    required this.supabaseUrl,
    required this.supabasePublishableKey,
  });

  factory BackendConfig.fromEnvironment() {
    return const BackendConfig(
      supabaseUrl: String.fromEnvironment('SUPABASE_URL'),
      supabasePublishableKey: String.fromEnvironment('SUPABASE_PUBLISHABLE_KEY'),
    );
  }

  final String supabaseUrl;
  final String supabasePublishableKey;

  bool get isConfigured {
    if (supabaseUrl.trim().isEmpty || supabasePublishableKey.trim().isEmpty) {
      return false;
    }

    final uri = Uri.tryParse(supabaseUrl.trim());

    return uri != null &&
        uri.hasAuthority &&
        uri.host.isNotEmpty &&
        (uri.scheme == 'https' || uri.scheme == 'http');
  }
}
